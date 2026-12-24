import { DocRoom } from "./doc-room.ts"
import { docShareProtocol } from "@throne/docs"
import { docShell } from "./doc-shell.ts"
import { tooDeep } from "../depth.ts"
import { DurableObject } from "cloudflare:workers"
import { Signer } from "./auth.ts"
import { Guests, address, escapeHtml } from "./guests.ts"
import { Store, type Input } from "./store.ts"
import { Files, fail } from "./files.ts"
declare const SHELL_HTML: string, SHELL_JS: string
interface Env {
  SHARES: DurableObjectNamespace<Share>
  FILES: R2Bucket
  ACCOUNT_KEY: string
  MAIL: SendEmail
  INSTALL_ID: string
  HOSTS: Record<string, { slug: string | null; from: string | null }>
}
function route(url: URL, env: Env) {
  const admin = /^\/_lasso\/(link|api)\/([a-z0-9-]{1,63})(?:\/(.+))?$/.exec(url.pathname)
  if (admin) return { slug: admin[2]!, path: admin[3] ?? "", kind: admin[1]! }
  const host = Object.hasOwn(env.HOSTS, url.host) ? env.HOSTS[url.host]?.slug : undefined
  const slug = host ?? url.pathname.split("/")[1] ?? ""
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) return
  const prefix = host ? "/" : `/${slug}/`
  if (!url.pathname.startsWith(prefix)) return
  return { slug, path: url.pathname.slice(prefix.length), kind: "guest", base: url.origin + prefix }
}
function internal(error: unknown) {
  const id = crypto.randomUUID().slice(0, 12)
  // Runtime messages can embed URLs or headers. Only allow constant diagnostics.
  const name =
    error instanceof Error &&
    ["Error", "TypeError", "RangeError", "SyntaxError"].includes(error.name)
      ? error.name
      : "Error"
  const message =
    error instanceof Error && ["Invalid key binding", "Mail unavailable"].includes(error.message)
      ? error.message
      : "Share operation failed"
  console.error({ id, name, message })
  return Response.json({ error: id }, { status: 500 })
}
export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url),
        target = route(url, env)
      if (url.protocol !== "https:") return fail()
      // Canonicalize before looking up a share so existence stays private.
      if (
        Object.hasOwn(env.HOSTS, url.host) &&
        env.HOSTS[url.host]?.slug === null &&
        /^\/[a-z0-9-]{1,63}$/.test(url.pathname)
      ) {
        url.pathname += "/"
        return Response.redirect(url.href, 308)
      }
      if (!target) return fail()
      return await env.SHARES.getByName(target.slug).fetch(req)
    } catch (error) {
      return internal(error)
    }
  },
} satisfies ExportedHandler<Env>
const ctxConnected = (ctx: DurableObjectState) =>
  ctx.getWebSockets("link").some((ws) => ws.readyState === 1)
const send = (ws: WebSocket, message: unknown) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(message))
}
export class Share extends DurableObject<Env> {
  private room: DocRoom | undefined
  private guests!: Guests
  private store!: Store
  private files!: Files
  private signer: Signer
  private viewerKey: Signer
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.viewerKey = new Signer(env.ACCOUNT_KEY, "viewer")
    this.signer = new Signer(env.ACCOUNT_KEY, "admin")
    const slug = ctx.storage.kv.get<string>("slug")
    if (slug) this.init(slug)
  }
  protected now() {
    return Date.now()
  }
  private active = false
  private deleting: string | undefined
  private uploads = new Set<Promise<Response>>()
  private init(slug: string) {
    const sql = this.ctx.storage.sql,
      env = this.env
    sql.exec("CREATE TABLE IF NOT EXISTS replay(signature TEXT PRIMARY KEY,expires INTEGER)")
    this.guests = new Guests(
      sql,
      new Signer(env.ACCOUNT_KEY, "link"),
      new Signer(env.ACCOUNT_KEY, "session"),
      new Signer(env.ACCOUNT_KEY, "device"),
      new Signer(env.ACCOUNT_KEY, "returning"),
      env.MAIL,
      (base) => env.HOSTS[new URL(base).host]?.from ?? null,
    )
    this.store = new Store(sql, () => this.now())
    this.files = new Files(sql, env.FILES, new Signer(env.ACCOUNT_KEY, "asset"), slug + "/")
    this.room =
      this.guests.config()?.kind === "doc" ? new DocRoom(this.ctx, this.guests) : undefined
    this.active = true
    this.connected = ctxConnected(this.ctx)
  }
  private async remove(signature: string) {
    this.deleting = signature
    try {
      for (const socket of this.ctx.getWebSockets()) socket.close(this.room ? 4403 : 4001)
      await Promise.allSettled(this.uploads)
      await this.files.remove()
      const storage = this.ctx.storage
      // A captured access request must not recreate the share during the skew window.
      const replay = storage.sql.exec("SELECT * FROM replay WHERE expires>=?", Date.now()).toArray()
      await storage.deleteAlarm()
      await storage.deleteAll()
      this.active = false
      if (replay.length) {
        storage.kv.put("replay", replay)
        await storage.setAlarm(Date.now() + 180001)
      }
    } finally {
      this.deleting = undefined
    }
  }
  async fetch(req: Request) {
    try {
      return await this.handle(req)
    } catch (error) {
      return error instanceof Response ? error : internal(error)
    }
  }
  private async handle(req: Request): Promise<Response> {
    const url = new URL(req.url),
      { slug, path, kind, base } = route(url, this.env)!
    const ws = req.method === "GET" && req.headers.get("upgrade")?.toLowerCase() === "websocket"
    if (kind !== "guest") {
      if (kind === "api" ? req.method !== "POST" : !ws || path) return fail(405)
      const storage = this.ctx.storage
      const saved = () => storage.kv.get<{ signature: string; expires: number }[]>("replay") ?? []
      const signed = await this.signer.admin(req, (signature, expires) => {
        if (this.deleting) return false
        if (!this.active) {
          const rows = saved().filter((r) => r.expires >= Date.now())
          if (rows.some((r) => r.signature === signature)) return false
          storage.kv.put("replay", [...rows, { signature, expires }])
          this.ctx.waitUntil(storage.setAlarm(Date.now() + 180001))
          return true
        }
        storage.sql.exec("DELETE FROM replay WHERE expires < ?", Date.now())
        return !!storage.sql.exec("INSERT OR IGNORE INTO replay VALUES(?,?)", signature, expires)
          .rowsWritten
      })
      if (!signed) return fail(401)
      if (this.deleting) return fail(409)
      let input
      if (kind === "api" && !path.startsWith("blob/")) {
        try {
          const text = new TextDecoder().decode(signed.body) || "{}"
          if (tooDeep(text)) return fail(400)
          input = JSON.parse(text)
        } catch {
          return fail(400)
        }
        if (!input || typeof input !== "object" || Array.isArray(input)) return fail(400)
        if (path === "access") {
          if (typeof input.base !== "string" || !URL.canParse(input.base)) return fail(400)
          const target = route(new URL(input.base), this.env)
          if (
            !target ||
            target.slug !== slug ||
            target.base !== input.base ||
            !input.base.startsWith("https://")
          )
            return fail(400)
          Guests.validate(input)
        }
      }
      if (!this.active) {
        if (kind !== "api" || path !== "access") return fail()
        this.init(slug)
        storage.kv.put("slug", slug)
        for (const r of saved())
          storage.sql.exec("INSERT OR IGNORE INTO replay VALUES(?,?)", r.signature, r.expires)
        storage.kv.delete("replay")
      }
      if (kind === "link") return this.socket("link")
      if (this.room && !["access", "invite", "delete", "signout"].includes(path)) return fail()
      if (path.startsWith("blob/")) {
        if (path !== "blob/" + signed.sha) return fail(400)
        const upload = this.files.upload(signed.sha, signed.body)
        this.uploads.add(upload)
        try {
          return await upload
        } finally {
          this.uploads.delete(upload)
        }
      }
      switch (path) {
        case "access": {
          const previous = this.guests.config()
          if (previous && (previous.kind ?? "page") !== (input.kind ?? "page")) return fail(409)
          this.guests.configure(input)
          if (input.kind === "doc") this.room ??= new DocRoom(this.ctx, this.guests)
          for (const email of Object.keys(previous?.people ?? {}))
            if (!Object.hasOwn(input.people, email)) this.store.forget(email)
          if (this.room) this.room.access()
          else this.each(() => {})
          this.presence()
          // Throne shares a Doc only once its Worker confirms it speaks Docs.
          if (this.room) return Response.json({ protocol: docShareProtocol })
          break
        }
        case "invite":
          return this.guests.invite(this.guests.config()!, input.email, input.resend)
        case "signout":
          this.guests.signout()
          if (this.room) this.room.access()
          else this.each(() => {})
          this.presence()
          break
        case "delete":
          await this.remove(signed.signature)
          break
        case "manifest":
          return this.files.stage(input)
        case "publish":
          if (typeof input.version !== "string") return fail(400)
          await this.files.publish(input.version, () =>
            Promise.all(this.ctx.getWebSockets("guest").map((s) => this.hello(s))),
          )
          break
        default:
          return fail()
      }
      return fail(204)
    }
    if (!this.active || this.deleting) return fail()
    const c = this.guests.config()
    if (!c || c.base !== base) return fail()
    if (path === "_auth/request" && req.method === "POST") return this.guests.request(req, this.ctx)
    if (req.method === "HEAD" && (path === "" || path.startsWith("_p/") || path === "_shell.js")) {
      const response = await this.handle(new Request(req, { method: "GET" }))
      await response.body?.cancel()
      return new Response(null, { status: response.status, headers: response.headers })
    }
    if (req.method !== "GET" && !(req.method === "POST" && path === "_auth")) return fail(405)
    if (path === (this.room ? "doc" : "_ws") && ws && req.headers.get("origin") === url.origin)
      return this.socket(
        "guest",
        await this.guests.socketId(req, c),
        address(req),
        url.searchParams.get("origin"),
      )
    if (!this.room && path.startsWith("_p/"))
      return this.files.serve(req, path, c, this.guests, this.store)
    if (path === "_shell.js")
      return new Response(SHELL_JS, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      })
    if (path && path !== "_auth") return fail()
    const headers = new Headers({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "cross-origin-opener-policy": "same-origin",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src ${base}_shell.js; style-src 'unsafe-inline'; frame-src ${base}_p/; connect-src ${base}_auth ${base}_auth/request ${base.replace("https:", "wss:")}_ws; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    })
    const shell = this.room
      ? SHELL_HTML.replaceAll("shared page", "shared Doc").replaceAll("Shared Page", "Shared Doc")
      : SHELL_HTML
    if (path === "_auth") {
      if (req.method === "POST" && req.headers.get("origin") !== url.origin) return fail(403)
      const link = await this.guests.link(url, c)
      if (link && req.method === "GET")
        return new Response(
          shell.replace(
            /<main>[\s\S]*?<\/main>/,
            () =>
              `<main><form data-confirm><h1>Open this ${this.room ? "Doc" : "page"}?</h1><p>Continue as ${escapeHtml(link.email)}</p><button>Continue</button></form></main>`,
          ),
          { headers },
        )
      if (link) {
        const response = await this.guests.exchange(link, c)
        if (response) return response
      }
      return new Response(
        shell
          .replace("<form hidden>", "<form>")
          .replace("Connecting…", "This link is no longer good. Request a new one."),
        { headers, status: 403 },
      )
    }
    if (this.room) {
      const session = await this.guests.socketId(req, c)
      if (!this.active || this.deleting || !this.room || this.guests.config()?.base !== base)
        return fail()
      if (session && this.guests.viewer(session)) return docShell()
      return new Response(
        shell
          .replace("<form hidden>", "<form>")
          .replace("Connecting…", "Use the address that received the invitation."),
        { headers },
      )
    }
    const cookie = await this.guests.device(req, c)
    if (cookie) headers.set("set-cookie", cookie)
    return new Response(SHELL_HTML, { headers })
  }
  private async socket(kind: "guest" | "link", session = "", ip = "", tab: string | null = null) {
    const viewer = kind === "guest" ? this.guests.viewer(session) : undefined
    const by = viewer
      ? await this.viewerKey.sign(JSON.stringify([this.ctx.id.toString(), viewer.id]))
      : "throne"
    if (!this.active || this.deleting) return fail()
    const { 0: client, 1: server } = new WebSocketPair()
    const upgrade = new Response(null, { status: 101, webSocket: client })
    if (kind === "guest") {
      let code =
        !viewer || !this.guests.viewer(session)
          ? this.guests.config()?.visibility === "public"
            ? 4004
            : 4001
          : !this.room && !this.files.live()
            ? 4002
            : 0
      if (!code) {
        const open = this.ctx.getWebSockets("guest").filter((s) => s.readyState === 1)
        const anonymous = open.filter((s) => s.deserializeAttachment().session.startsWith("d."))
        const same = anonymous.filter((s) => s.deserializeAttachment().ip === ip)
        const anon = viewer?.role === "anonymous"
        if (this.ctx.getWebSockets(by).filter((s) => s.readyState === 1).length >= 8) code = 4003
        else if (open.length >= 256 || (anon && (same.length >= 16 || anonymous.length >= 192))) {
          const victims = anon && same.length >= 16 ? same : anonymous
          const idle = victims.sort(
            (a, b) => a.deserializeAttachment().seen - b.deserializeAttachment().seen,
          )[0]
          if (idle) idle.close(4003)
          else code = 4003
        }
      }
      if (code) {
        server.accept()
        server.close(this.room && code !== 4003 ? 4403 : code)
        return upgrade
      }
    }
    if (kind === "link") for (const old of this.ctx.getWebSockets("link")) old.close(4000)
    this.ctx.acceptWebSocket(server, [kind, by])
    // A Doc editor tab names itself so that a refusal reaches only that tab.
    const origin = tab && /^[A-Za-z0-9-]{8,64}$/.test(tab) ? tab : crypto.randomUUID()
    server.serializeAttachment({ kind, session, ip, by, seen: Date.now(), origin })
    if (this.room) {
      this.room.open(server)
      this.presence()
      return upgrade
    }
    if (kind === "guest") this.store.touch(viewer!.id)
    if (kind === "guest") {
      send(server, { type: "presence", connected: this.connected })
      this.ctx.waitUntil(this.hello(server))
    } else {
      for (const row of this.store.snapshot()) send(server, row)
      for (const row of this.store.pending()) send(server, row)
    }
    this.presence()
    return upgrade
  }
  private async hello(ws: WebSocket) {
    const { session } = ws.deserializeAttachment(),
      live = this.files.live(),
      c = this.guests.config()
    if (!live || !c || !this.guests.viewer(session)) {
      ws.close(this.guests.config()?.visibility === "public" ? 4004 : 4001)
      return
    }
    const pub = c.visibility === "public"
    const cap = await this.files.token(c.base, live.version, session),
      token = pub ? await this.files.token(c.base, live.version, "") : cap
    const secret = await this.files.bridgeSecret(token, pub ? "" : session)
    const v = this.guests.viewer(session)
    if (!v || ws.readyState !== 1 || live.version !== this.files.live()?.version) return
    if (v.role !== "anonymous") this.files.remember(cap, session)
    send(ws, {
      type: "hello",
      secret,
      token,
      device: pub ? (v.role === "anonymous" ? session + "." + cap : cap) : undefined,
      viewer: { role: v.role, ...(v.role === "guest" ? { name: v.who.trim().slice(0, 120) } : {}) },
      page: {
        title: c.title,
        id: new URL(c.base).pathname.split("/")[1] || new URL(c.base).hostname,
      },
    })
  }
  private link(message: unknown) {
    for (const ws of this.ctx.getWebSockets("link")) send(ws, message)
  }
  private each(fn: (ws: WebSocket, id: string, who: string) => void, tag = "guest") {
    const config = this.guests.config()
    for (const ws of this.ctx.getWebSockets(tag)) {
      if (ws.readyState !== 1) continue
      const viewer = this.guests.viewer(ws.deserializeAttachment().session, config)
      if (!viewer) ws.close(config?.visibility === "public" ? 4004 : 4001)
      else fn(ws, viewer.id, viewer.who)
    }
  }
  private connected = false
  private pendingPresence = false
  private presence() {
    if (!this.active || this.deleting) return
    const connected = ctxConnected(this.ctx)
    if (connected !== this.connected) {
      this.connected = connected
      if (!this.room) this.each((ws) => send(ws, { type: "presence", connected }))
    }
    if (!connected || this.pendingPresence) return
    this.pendingPresence = true
    this.ctx.waitUntil(
      new Promise<void>((resolve) => setTimeout(resolve, 100)).then(() => {
        this.pendingPresence = false
        if (!this.active || this.deleting || !this.connected) return
        const viewers: string[] = []
        this.each((_, id, who) => viewers.push(who))
        this.link({ type: "presence", viewers, dropped: this.store.dropped() })
      }),
    )
  }
  // The 2026-07-30 compatibility date enables automatic close replies.
  webSocketClose(ws: WebSocket) {
    if (this.active && !this.deleting) this.room?.close(ws)
    this.presence()
  }
  webSocketError(ws: WebSocket) {
    ws.close(1011)
    this.webSocketClose(ws)
  }
  alarm() {
    if (!this.active) return this.ctx.storage.deleteAll()
    this.store.prune()
    for (const event of this.store.flush()) this.link(event)
    const next = this.store.next()
    if (next) return this.ctx.storage.setAlarm(next)
  }
  private inbound = new WeakMap<WebSocket, { at: number; count: number }>()
  private eventBucket = new WeakMap<WebSocket, string>()
  private cooldown = new WeakMap<WebSocket, Record<string, number>>()
  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (!this.active || this.deleting || ws.readyState !== 1) return
    const attachment = ws.deserializeAttachment()
    const { kind, session, by } = attachment,
      link = kind === "link"
    let limited = false
    if (!link) {
      const now = Date.now()
      let bucket = this.inbound.get(ws)
      if (!bucket || now - bucket.at >= 10000) {
        bucket = { at: now, count: 0 }
        this.inbound.set(ws, bucket)
      }
      limited = ++bucket.count > 600
      // Leave room for a high-refresh display while throttling state calls.
      if (bucket.count > 1800) {
        ws.close(1008, "Message rate exceeded")
        return
      }
    }
    if (this.room) {
      if (link) return this.room.owner(ws, raw)
      return this.room.guest(ws, raw)
    }
    if (
      typeof raw !== "string" ||
      raw.length > 300 * 1024 ||
      new TextEncoder().encode(raw).length > 300 * 1024 ||
      tooDeep(raw)
    )
      return
    let m: Input
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    if (!m || typeof m !== "object") return
    const eventReply = (reason?: string) => {
      if (
        !link &&
        m.throne === 1 &&
        m.type === "event" &&
        typeof m.id === "string" &&
        m.id.length <= 128
      )
        send(ws, {
          type: "event.result",
          id: m.id,
          accepted: !reason,
          ...(reason ? { reason } : {}),
        })
    }
    if (limited) {
      eventReply("rate-limited")
      if (m.type === "state" && (typeof m.id === "string" || typeof m.id === "number"))
        send(ws, { type: "state.result", id: m.id, ok: false, error: "State rate exceeded" })
      return
    }
    const channel =
      m.type === "event" ? "event" : m.op === "get" || m.op === "keys" ? "read" : "write"
    if (!link && (this.cooldown.get(ws)?.[channel] ?? 0) > Date.now()) {
      eventReply("rate-limited")
      const key = this.eventBucket.get(ws)
      if (key && m.type === "event" && m.throne === 1) this.store.countBlocked(key)
      if (m.type === "state")
        send(ws, { type: "state.result", id: m.id, ok: false, error: "State rate exceeded" })
      return
    }
    const v = link ? { id: "", who: "throne" } : this.guests.viewer(session)
    if (!v) {
      ws.close(this.guests.config()?.visibility === "public" ? 4004 : 4001)
      return
    }
    if (!link && m.throne !== 1) return
    if (!link && Date.now() - attachment.seen >= 1000)
      ws.serializeAttachment({ ...attachment, seen: Date.now() })
    if (link && m.type === "state.reject" && m.key && m.rev) return this.store.reject(m.key, m.rev)
    if (link && m.type === "state.ack" && m.key && m.rev) {
      this.store.acknowledge(m.key, m.rev)
      return this.schedule()
    }
    if (link && m.type === "ack" && m.seq) this.store.ack(m.seq)
    if (link && m.type === "send_page") {
      const wire = JSON.stringify({ type: "message", data: m.data })
      this.each((s) => s.send(wire))
    }
    if (!link && m.type === "event") {
      if (new TextEncoder().encode(JSON.stringify({ name: m.name, data: m.data })).length > 9216)
        return eventReply("too-large")
      const live = this.files.live()
      if (!live) return eventReply("no-page")
      const result = this.store.event(m, v.id, v.who, live.events, attachment.ip, (key, until) => {
        this.cooldown.set(ws, { ...this.cooldown.get(ws), event: until })
        this.eventBucket.set(ws, key)
      })
      eventReply(result.accepted ? undefined : result.reason)
      if (result.accepted) this.link(result.event)
      return this.schedule()
    }
    if (m.type !== "state" || (!link && typeof m.id !== "number" && typeof m.id !== "string"))
      return
    const c = this.guests.config()
    const result = this.store.state(
      m,
      v.id,
      v.who,
      link,
      link ||
        (c?.visibility === "public" && c.anonymousWrite === true) ||
        c?.people[v.who] === "edit",
      attachment.ip,
    )
    const { change, until, ...reply } = { change: undefined, until: undefined, ...result }
    if (until) this.cooldown.set(ws, { ...this.cooldown.get(ws), [channel]: until })
    send(ws, { ...reply, type: "state.result", id: m.id })
    if (change) {
      if (!link && change.scope === "shared") this.link(change)
      const payload = JSON.stringify({ ...change, by })
      const wire =
        payload.length > 16384
          ? JSON.stringify({ ...change, by, value: undefined, load: true })
          : payload
      this.each(
        (s, id) => {
          if (s !== ws && (change.scope === "shared" || id === v.id)) s.send(wire)
        },
        change.scope === "mine" ? by : "guest",
      )
      if (v.who === "anonymous" || link) return this.schedule()
    }
  }
  private async schedule() {
    const next = this.store.next()
    if (!next) return
    const current = await this.ctx.storage.getAlarm()
    if (!current || next < current) await this.ctx.storage.setAlarm(next)
  }
}
