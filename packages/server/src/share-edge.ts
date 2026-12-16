import { createHash, createHmac, hkdfSync } from "node:crypto"
import type { Db } from "@lasso/chat-server/pg"
import { eventName } from "./page-event-types.ts"
import type { PageEvents } from "./page-events.ts"
import type { PageState } from "./page-state.ts"
import type { PageMessages } from "./page-messages.ts"

export const digest = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex")
export const emailPattern = /^[^\s@\p{Cc}]{1,64}@[^\s@\p{Cc}]{1,190}\.[a-z]{2,63}$/iu
export class Edge {
  private key: ArrayBuffer
  private time = 0
  constructor(
    readonly slug: string,
    readonly host: string,
    hex: string,
    private origin = `https://${host}`,
    private transport: (url: string, init: RequestInit) => Promise<Response> = fetch,
    private socketOptions: object = {},
  ) {
    this.key = hkdfSync("sha256", Buffer.from(hex, "hex"), "lasso-share-v1", "admin", 32)
  }
  headers(method: string, path: string, body: Uint8Array | string = "") {
    const time = String((this.time = Math.max(this.time + 1, Date.now()))),
      hash = digest(body)
    return {
      "X-Lasso-Time": time,
      "X-Lasso-SHA256": hash,
      "X-Lasso-Signature": createHmac("sha256", this.key)
        .update([method, this.host, path, time, hash].join("\n"))
        .digest("hex"),
    }
  }
  async post<T = unknown>(action: string, input: object = {}) {
    const path = `/_lasso/api/${this.slug}/${action}`,
      body = input instanceof Uint8Array ? Buffer.from(input) : JSON.stringify(input)
    const response = await this.transport(this.origin + path, {
      method: "POST",
      body,
      headers: {
        ...this.headers("POST", path, body),
        "Content-Type": typeof body === "string" ? "application/json" : "application/octet-stream",
      },
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok && !(action === "delete" && response.status === 404))
      throw Error(`The share Worker refused ${action.split("/")[0]} (${response.status}).`)
    return (
      response.headers.get("content-type")?.includes("json") ? await response.json() : null
    ) as T
  }
  socket() {
    const path = `/_lasso/link/${this.slug}`
    return new WebSocket(this.origin.replace(/^http/, "ws") + path, {
      ...this.socketOptions,
      headers: this.headers("GET", path),
    } as unknown as string[])
  }
}
export type ShareTarget = { slug: string; page: string; id: string; pushAnonymous: boolean }
type Frame = {
  type: string
  seq: number
  name: string
  data: unknown
  anonymous: boolean
  who: string
  viewers: string[]
  scope: string
  key: string
  rev: number
  by: string
  source: string
  value?: unknown
  current?: Frame
  count?: number
}
export class ShareLink {
  viewers: string[] = []
  private ws: WebSocket | undefined
  private timer?: ReturnType<typeof setTimeout>
  private failures = 0
  constructor(
    readonly target: ShareTarget,
    private edge: Edge,
    private db: Db,
    private events: PageEvents,
    private state: PageState,
    private messages: PageMessages,
  ) {}
  close() {
    clearTimeout(this.timer)
    const ws = this.ws
    this.ws = undefined
    ws?.close()
    this.viewers = []
  }
  connect() {
    this.close()
    const ws = (this.ws = this.edge.socket())
    let queue = Promise.resolve()
    ws.onopen = () => {
      queue = this.replay().catch(() => ws.close())
    }
    ws.onmessage = (e) => {
      queue = queue
        .then(async () => {
          if (this.ws === ws) {
            await this.receive(JSON.parse(String(e.data)))
            this.failures = 0
          }
        })
        .catch(() => {
          if (this.ws === ws) {
            this.close()
            this.timer = setTimeout(() => this.connect(), 1000)
          }
        })
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.viewers = []
      if (e.code !== 4000)
        this.timer = setTimeout(
          () => this.connect(),
          Math.min(30000, 500 * 2 ** this.failures++) * (0.5 + Math.random()),
        )
    }
  }
  send(frame: object) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(frame))
  }
  write(key: string, value: unknown, rev: number) {
    this.send({
      type: "state",
      id: crypto.randomUUID(),
      scope: "shared",
      op: value === undefined ? "delete" : "set",
      key,
      value,
      rev,
    })
  }
  private async replay() {
    const { page, id } = this.target
    for (const r of await this.db.all<{ key: string; value: string | null; rev: number }>(
      `SELECT key,value,rev FROM page_state WHERE page=? AND page_id=? AND scope='shared' AND source='lasso' UNION ALL SELECT key,NULL,rev FROM page_deletes WHERE page=? AND page_id=? AND source='lasso'`,
      page,
      id,
      page,
      id,
    ))
      this.write(r.key, r.value === null ? undefined : JSON.parse(r.value), r.rev)
  }
  async receive(m: Frame): Promise<void> {
    const { page, id, slug, pushAnonymous } = this.target
    if (m.type === "presence") {
      this.viewers = m.viewers
        .filter((v) => v === "anonymous" || emailPattern.test(v))
        .slice(0, 256)
      for (const who of new Set(this.viewers))
        if (who !== "anonymous")
          await this.db.run("UPDATE share_people SET opened=1 WHERE slug=? AND email=?", slug, who)
    }
    if (m.type === "event" && Number.isSafeInteger(m.seq) && m.seq > 0) {
      await this.db.tx(async () => {
        const held = m.anonymous === true && !pushAnonymous
        const updated = await this.db.run(
          "UPDATE shares SET cursor_seq=? WHERE slug=? AND cursor_seq<?",
          m.seq,
          slug,
          m.seq,
        )
        if (
          !updated.changes ||
          typeof m.name !== "string" ||
          !eventName.test(m.name) ||
          typeof m.who !== "string" ||
          typeof m.anonymous !== "boolean" ||
          (!m.anonymous && !emailPattern.test(m.who))
        )
          return
        const accepted = await this.events.accept(
          {
            page,
            id,
            name: m.name,
            data: m.data,
            who: m.anonymous ? "anonymous" : `${m.who} (guest)`,
          },
          held,
          m.count,
        )
        if (held && accepted.accepted)
          await this.db.run("UPDATE shares SET held=held+1 WHERE slug=?", slug)
      })
      this.send({ type: "ack", seq: m.seq })
    }
    if (m.type === "state.result" && m.current) return this.receive(m.current)
    if (m.type === "state.change" && m.scope === "shared" && m.source === "edge") {
      const at = { page, id, scope: "shared" as const, viewer: "owner" }
      const applied = await this.state.merge(at, m.key, m.value, m.rev, m.by)
      if (applied) this.messages.change(at, m.key, m.value, m.rev, m.by, "edge")
      if (m.value === undefined) this.send({ type: "state.ack", key: m.key, rev: m.rev })
    }
  }
}
