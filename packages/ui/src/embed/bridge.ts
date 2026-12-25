// The way from throne's page inside Claude to throne: calls of one tool of the
// connector's, `throne_app` (packages/server/src/app-bridge.ts). A request is a
// call of its own; everything live shares one channel, a poll that waits for
// what arrived and sends for what the page says, each in order.
import { ask, type ToolAnswer } from "./host.ts"

/** Most of a request's body one call carries. */
const partBytes = 256 * 1024

export const toBase64 = (bytes: Uint8Array): string => {
  let text = ""
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}
export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** What came for one stream or socket. */
export interface Arrived {
  readonly type: "open" | "text" | "bytes" | "close"
  readonly data?: string
  readonly code?: number
}
type Said =
  | { readonly open: string }
  | { readonly text: string }
  | { readonly bytes: string }
  | { readonly close: true }

interface Answer {
  readonly status: number
  readonly headers: ReadonlyArray<[string, string]>
  readonly size: number
  readonly text?: string
  readonly bytes?: string
  /** The rest of a long body is asked for by this. */
  readonly id?: string
}

/** The ticket is no longer good: only `open_throne` makes another. */
export class Expired extends Error {}

/** One listener's own mistake is told as the browser tells it, and is nobody else's. */
const deliver = (hear: (event: Arrived) => void, event: Arrived) => {
  try {
    hear(event)
  } catch (error) {
    reportError(error)
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export class Bridge {
  private page = crypto.randomUUID()
  private readonly live = new Map<string, (event: Arrived) => void>()
  private ack = 0
  private batch = 0
  private known = false
  private polling = false
  /** Heard once the page's first batch is taken, or lost. */
  private begun = Promise.withResolvers<void>()
  private sending = false
  private outbox: Array<Said & { readonly id: string }> = []
  private ended = false

  constructor(
    private readonly ticket: string,
    private readonly expired: () => void,
    private readonly tool: (args: Record<string, unknown>) => Promise<ToolAnswer> = (args) =>
      ask<ToolAnswer>("tools/call", { name: "throne_app", arguments: args }),
  ) {}

  private async call<T>(args: Record<string, unknown>): Promise<T> {
    if (this.ended) throw new Expired("throne's page has ended")
    const answer = await this.tool({ ...args, ticket: this.ticket })
    const text = answer.content?.[0]?.text ?? ""
    if (answer.isError) {
      if (!text.startsWith("ticket:")) throw new Error(text || "throne refused")
      this.ended = true
      this.expired()
      throw new Expired(text)
    }
    return JSON.parse(text) as T
  }

  /** Tries again through a lost connection or a restart of throne, for calls that may be made twice. */
  private async insist<T>(args: Record<string, unknown>, tries = Infinity): Promise<T> {
    for (let tried = 1; ; tried++) {
      try {
        return await this.call<T>(args)
      } catch (error) {
        if (error instanceof Expired || tried >= tries) throw error
        await pause(Math.min(500 * 2 ** (tried - 1), 10_000))
      }
    }
  }

  async request(request: Request): Promise<Response> {
    const { pathname, search } = new URL(request.url)
    const reads = request.method === "GET" || request.method === "HEAD"
    const body = reads ? new Uint8Array() : new Uint8Array(await request.arrayBuffer())
    const args: Record<string, unknown> = {
      op: "request",
      method: request.method,
      path: pathname + search,
      headers: Object.fromEntries(request.headers),
    }
    if (body.length > 0) {
      let id: string | undefined
      for (let offset = 0; offset < body.length; offset += partBytes) {
        const bytes = toBase64(body.subarray(offset, offset + partBytes))
        const part: { id: string } = await this.insist(
          { op: "part", bytes, offset, ...(id === undefined ? {} : { id }) },
          3,
        )
        id = part.id
      }
      args.upload = id
    }
    // What changes something is asked once: a lost answer is told, not repeated.
    const answer = reads ? await this.insist<Answer>(args, 3) : await this.call<Answer>(args)
    let content: string | Uint8Array<ArrayBuffer> | null =
      answer.text ?? (answer.bytes === undefined ? null : fromBase64(answer.bytes))
    if (answer.id !== undefined && content instanceof Uint8Array) {
      const whole = new Uint8Array(answer.size)
      whole.set(content)
      for (let at = content.length; at < answer.size;) {
        const more = fromBase64(
          (await this.insist<{ bytes: string }>({ op: "more", id: answer.id, offset: at }, 3))
            .bytes,
        )
        if (more.length === 0) throw new Error("the answer was cut short")
        whole.set(more, at)
        at += more.length
      }
      content = whole
    }
    const bare = request.method === "HEAD" || [101, 204, 205, 304].includes(answer.status)
    return new Response(bare ? null : content, {
      status: answer.status,
      // The body arrives plain, whatever it was packed in on the way.
      headers: answer.headers.filter(
        ([name]) => !["content-encoding", "transfer-encoding"].includes(name),
      ),
    })
  }

  /** Opens a stream or a socket; what comes of it is heard until its close. */
  open(path: string, hear: (event: Arrived) => void) {
    const id = crypto.randomUUID()
    this.live.set(id, hear)
    this.say(id, { open: path })
    void this.poll()
    return {
      send: (data: string | Uint8Array) =>
        this.live.has(id) &&
        this.say(id, typeof data === "string" ? { text: data } : { bytes: toBase64(data) }),
      close: () => {
        if (this.live.delete(id)) this.say(id, { close: true })
      },
    }
  }

  private say(id: string, said: Said) {
    this.outbox.push({ id, ...said })
    void this.flush()
  }

  /** One batch at a time, so keys arrive in the order they were typed. */
  private async flush() {
    if (this.sending) return
    this.sending = true
    try {
      while (this.outbox.length > 0) {
        const { page } = this
        const items: typeof this.outbox = []
        let size = 0
        while (this.outbox[0]) {
          const [one] = this.outbox as [(typeof this.outbox)[number]]
          const own = "bytes" in one ? one.bytes.length : "text" in one ? one.text.length : 100
          if (items.length > 0 && size + own > 2 * partBytes) break
          size += own
          items.push(one)
          this.outbox.shift()
        }
        const told = await this.insist<{ gone?: true }>({
          op: "send",
          page,
          batch: ++this.batch,
          items,
          fresh: !this.known,
        })
        if (page !== this.page) continue
        if (told.gone) this.lost()
        else {
          this.known = true
          this.begun.resolve()
        }
      }
    } catch {
      this.lost()
    } finally {
      this.sending = false
    }
  }

  private async poll() {
    if (this.polling) return
    this.polling = true
    try {
      while (this.live.size > 0) {
        // The first batch begins the page at throne; there is nothing to ask for before.
        if (!this.known) {
          await this.begun.promise
          continue
        }
        const { page } = this
        const told = await this.insist<{
          gone?: true
          events?: ReadonlyArray<Arrived & { seq: number; id: string }>
        }>({ op: "poll", page, ack: this.ack })
        if (page !== this.page) continue
        if (told.gone) {
          this.lost()
          continue
        }
        for (const event of told.events ?? []) {
          if (event.seq <= this.ack) continue
          this.ack = event.seq
          const hear = this.live.get(event.id)
          if (event.type === "close") this.live.delete(event.id)
          if (hear) deliver(hear, event)
        }
      }
    } catch {
      this.lost()
    } finally {
      this.polling = false
      if (this.live.size > 0 && !this.ended) void this.poll()
    }
  }

  /** Throne let this page go (a restart): all of it closes, and whoever wants it opens it anew. */
  private lost() {
    const all = [...this.live.values()]
    this.live.clear()
    this.outbox = []
    this.page = crypto.randomUUID()
    this.ack = 0
    this.batch = 0
    this.known = false
    this.begun.resolve()
    this.begun = Promise.withResolvers()
    for (const hear of all) deliver(hear, { type: "close", code: 1006 })
  }
}
