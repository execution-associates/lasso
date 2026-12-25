// Throne's page inside Claude: `open_throne` shows the UI beside a conversation
// as an MCP App (packages/ui/src/embed), and everything that page asks of throne
// comes back over the same connector, as calls of one tool, `throne_app`. The
// page's sandbox has no Cloudflare Access login and nothing new is opened to the
// internet for it: a call arrives verified like any other on the Access
// listener, and is served by that listener's own routes.
//
// The page's requests are answered one by one (`request`). What is live, its event
// streams and its sockets, shares one channel a page: `poll` waits for what
// arrived, `send` carries what the page opens, says and closes.
import { randomUUID } from "node:crypto"
import type { AccessIdentity } from "./access.ts"
import type { AppTickets } from "./app-tickets.ts"
import type { Tool, ToolAnswer, View } from "./mcp.ts"

/** The page's side of a socket, whichever way it is carried. */
export interface Peer {
  readonly open: boolean
  /** `delivered` is called once the page has taken it: how a sender knows to go on. */
  send(data: string | Uint8Array, delivered?: () => void): void
  buffered(): number
  close(code?: number, reason?: string): void
}
/** Throne's side of a socket. */
export interface Connection {
  message(data: string | Buffer): void
  /** The page has taken everything it was sent. */
  drained?(): void
  closed(): void
}

export interface AppBridgeDeps {
  readonly tickets: AppTickets
  /** The Access listener's own routes. */
  readonly serve: (entry: {
    readonly request: Request
    readonly url: URL
    readonly caller: AccessIdentity
  }) => Promise<Response>
  /** Opens one of the UI's sockets, or undefined for an address that is none. */
  readonly connect: (url: URL, email: string, peer: Peer) => Connection | undefined
  /** Where throne's own page is, for links out of Claude; "" when it has no public address. */
  readonly origin: () => string
  readonly now?: () => number
}

/** The most of an answer's bytes in one call; the page asks for the rest. */
export const chunkBytes = 512 * 1024
const bodyLimit = 64 * 1024 * 1024
/** What a page may leave untaken before its stream or socket is closed, for it to open anew. */
const behindLimit = 8 * 1024 * 1024
const pollMs = 20_000
/** Bursts (a terminal drawing) go out together. */
const gatherMs = 20
/** A page that has not asked for this long is gone. */
export const goneMs = 90_000
const keepMs = 60_000
const viewsLimit = 32
const channelsLimit = 64

class BridgeError extends Error {}

const sliceBytes = 256 * 1024
const windowBytes = 1024 * 1024

/**
 * A peer for a stream of bytes, a terminal's: whatever its sender hands over goes on
 * in slices, as fast as the page takes them. A terminal's kept pictures come as one
 * frame of up to 32 MB, more than a page may leave untaken or one answer should hold.
 */
export const paced = (peer: Peer): Pick<Peer, "open" | "send" | "close"> => {
  const waiting: Array<{ data: string | Uint8Array; delivered?: (() => void) | undefined }> = []
  let untaken = 0
  let ending: { code?: number; reason?: string } | undefined
  const pump = () => {
    while (peer.open && untaken < windowBytes) {
      const one = waiting.shift()
      if (!one) {
        if (ending) peer.close(ending.code, ending.reason)
        return
      }
      const { length } = one.data
      untaken += length
      peer.send(one.data, () => {
        untaken -= length
        one.delivered?.()
        pump()
      })
    }
  }
  return {
    get open() {
      return peer.open && !ending
    },
    send: (data, delivered) => {
      if (!peer.open || ending) return
      if (typeof data === "string" || data.byteLength <= sliceBytes)
        waiting.push({ data, delivered })
      else
        for (let at = 0; at < data.byteLength; at += sliceBytes)
          waiting.push({
            data: data.subarray(at, at + sliceBytes),
            delivered: at + sliceBytes >= data.byteLength ? delivered : undefined,
          })
      pump()
    },
    close: (code, reason) => {
      ending ??= {
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      }
      pump()
    },
  }
}

const served = (path: string) => path.startsWith("/api/") || path.startsWith("/fonts/")
/** The request headers the UI sets itself. */
const passed = ["accept", "content-type", "range", "if-none-match"]

interface Item {
  readonly seq: number
  readonly id: string
  readonly type: "open" | "text" | "bytes" | "close"
  readonly data?: string
  readonly code?: number
  readonly size: number
  delivered?: (() => void) | undefined
}

interface Channel {
  message(data: string | Buffer): void
  drained?(): void
  close(): void
  behind: number
}

/** One open page: what is live in it, and what it has not taken yet. */
class Page {
  readonly channels = new Map<string, Channel>()
  private queue: Item[] = []
  private seq = 0
  private sent = 0
  private wake: (() => void) | undefined
  asked: number
  polling = 0

  constructor(
    private readonly deps: AppBridgeDeps,
    private readonly email: string,
    private readonly now: () => number,
  ) {
    this.asked = now()
  }

  private push(item: Omit<Item, "seq">) {
    this.queue.push({ ...item, seq: ++this.seq })
    this.wake?.()
  }

  /** What arrived after `ack`, waiting for something when there is nothing. */
  async poll(ack: number, waitMs: number) {
    this.asked = this.now()
    this.queue = this.queue.filter((one) => one.seq > ack)
    // A page has one poll at a time: a newer one means the last was lost on the way.
    this.wake?.()
    this.polling++
    try {
      if (this.queue.length === 0 && waitMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        let mine: (() => void) | undefined
        await new Promise<void>((resolve) => {
          mine = this.wake = resolve
          timer = setTimeout(resolve, waitMs)
        })
        clearTimeout(timer)
        // A newer poll may already be the one to wake.
        if (this.wake === mine) this.wake = undefined
        if (this.queue.length > 0) await Bun.sleep(gatherMs)
      }
    } finally {
      this.polling--
      this.asked = this.now()
    }
    const taken: Item[] = []
    let size = 0
    for (const item of this.queue) {
      if (taken.length > 0 && size + item.size > chunkBytes) break
      size += item.size
      taken.push(item)
    }
    for (const item of taken) {
      const { delivered } = item
      if (!delivered) continue
      item.delivered = undefined
      delivered()
    }
    return taken.map(({ seq, id, type, data, code }) => ({ seq, id, type, data, code }))
  }

  /** What the page opens, says and closes, in order. A batch sent again is taken once. */
  take(batch: number, items: ReadonlyArray<Record<string, unknown>>) {
    this.asked = this.now()
    if (batch <= this.sent) return
    this.sent = batch
    for (const item of items) {
      const id = String(item.id)
      if (typeof item.open === "string") this.open(id, item.open)
      else if (item.close === true) this.drop(id)
      else if (typeof item.text === "string") this.channels.get(id)?.message(item.text)
      else if (typeof item.bytes === "string")
        this.channels.get(id)?.message(Buffer.from(item.bytes, "base64"))
    }
  }

  private drop(id: string) {
    const channel = this.channels.get(id)
    this.channels.delete(id)
    this.queue = this.queue.filter((one) => one.id !== id)
    channel?.close()
  }

  private open(id: string, address: string) {
    const url = new URL(address, "https://throne")
    if (this.channels.has(id)) return
    if (url.host !== "throne" || this.channels.size >= channelsLimit)
      return this.push({ id, type: "close", code: 1008, size: 0 })
    if (url.pathname.startsWith("/ws/")) this.socket(id, url)
    else if (served(url.pathname)) this.stream(id, url)
    else this.push({ id, type: "close", code: 1008, size: 0 })
  }

  private data(id: string, channel: Channel, data: string | Uint8Array, delivered?: () => void) {
    const text = typeof data === "string"
    const size = text ? Buffer.byteLength(data) : data.byteLength
    channel.behind += size
    this.push({
      id,
      type: text ? "text" : "bytes",
      data: text ? data : Buffer.from(data).toString("base64"),
      size,
      delivered: () => {
        channel.behind -= size
        delivered?.()
        if (channel.behind === 0) channel.drained?.()
      },
    })
  }

  private socket(id: string, url: URL) {
    let open = true
    let connection: Connection | undefined
    const end = () => {
      if (!open) return false
      open = false
      // As a socket does: the close is heard after whoever asked for it has returned.
      queueMicrotask(() => connection?.closed())
      return true
    }
    const channel: Channel = {
      behind: 0,
      message: (data) => open && connection?.message(data),
      drained: () => open && connection?.drained?.(),
      close: end,
    }
    const peer: Peer = {
      get open() {
        return open
      },
      buffered: () => channel.behind,
      send: (data, delivered) => {
        if (!open) return
        this.data(id, channel, data, delivered)
        if (channel.behind > behindLimit) peer.close(1013)
      },
      close: (code = 1000) => {
        if (!end()) return
        this.channels.delete(id)
        this.push({ id, type: "close", code, size: 0 })
      },
    }
    this.channels.set(id, channel)
    this.push({ id, type: "open", size: 0 })
    connection = this.deps.connect(url, this.email, peer)
    if (!connection) peer.close(1008)
  }

  private stream(id: string, url: URL) {
    const stop = new AbortController()
    const channel: Channel = { behind: 0, message: () => undefined, close: () => stop.abort() }
    this.channels.set(id, channel)
    const run = async () => {
      const request = new Request(url, {
        headers: { accept: "text/event-stream" },
        signal: stop.signal,
      })
      const response = await this.deps.serve({
        request,
        url,
        caller: { email: this.email, commonName: "" },
      })
      const kind = response.headers.get("content-type") ?? ""
      if (!response.ok || !response.body || !kind.startsWith("text/event-stream")) {
        void response.body?.cancel()
        // An EventSource gives up on an answer that is no stream.
        return this.push({ id, type: "close", code: 1008, size: 0 })
      }
      if (stop.signal.aborted) return void response.body.cancel()
      this.push({ id, type: "open", size: 0 })
      const reader = response.body.getReader()
      stop.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined))
      const decoder = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done || stop.signal.aborted) break
        const text = decoder.decode(value, { stream: true })
        if (text) this.data(id, channel, text)
        if (channel.behind > behindLimit) {
          stop.abort()
          break
        }
      }
      if (this.channels.get(id) === channel) this.push({ id, type: "close", code: 1000, size: 0 })
    }
    void run()
      .catch(() => {
        if (this.channels.get(id) === channel) this.push({ id, type: "close", code: 1011, size: 0 })
      })
      .finally(() => {
        if (this.channels.get(id) === channel) this.channels.delete(id)
      })
  }

  end() {
    for (const id of this.channels.keys()) this.drop(id)
    this.queue = []
    this.wake?.()
  }
}

interface Kept {
  readonly owner: string
  readonly bytes: Uint8Array
  until: number
}

export class AppBridge {
  private readonly pages = new Map<string, Page>()
  /** Answers being read and requests being sent, a part at a time. */
  private readonly kept = new Map<string, Kept>()
  private readonly now: () => number

  constructor(private readonly deps: AppBridgeDeps) {
    this.now = deps.now ?? Date.now
    setInterval(() => this.sweep(), 15_000).unref()
  }

  /** Lets go of pages that stopped asking, and of what nobody came back for. */
  sweep() {
    const now = this.now()
    for (const [id, page] of this.pages) {
      if (page.polling > 0 || now - page.asked < goneMs) continue
      this.pages.delete(id)
      page.end()
    }
    for (const [id, one] of this.kept) if (one.until <= now) this.kept.delete(id)
  }

  /** open_throne's answer: words for the model, and for the page its ticket. */
  async opened(email: string, path: string): Promise<ToolAnswer> {
    return {
      content: [{ type: "text", text: "Throne is open beside the conversation." }],
      _meta: {
        "throne/view": {
          ticket: await this.deps.tickets.mint(email),
          path,
          origin: this.deps.origin(),
        },
      },
    }
  }

  async call(args: Record<string, unknown>, email: string): Promise<unknown> {
    const owner = await this.deps.tickets.use(args.ticket, email)
    if (!owner) throw new BridgeError("ticket: ask Claude to open throne again")
    switch (args.op) {
      case "request":
        return this.request(args, owner, email)
      case "more":
        return this.more(String(args.id), Number(args.offset), owner)
      case "part":
        return this.part(args, owner)
      case "poll":
      case "send": {
        const name = `${owner}/${String(args.page)}`
        let page = this.pages.get(name)
        if (!page) {
          // Throne restarted, or let the page go: it starts its streams and sockets again.
          // Only its first batch begins a page: a poll that did, asked again across a
          // restart, would wait for streams this throne never opened.
          if (args.op !== "send" || args.fresh !== true) return { gone: true }
          if (this.pages.size >= viewsLimit) throw new BridgeError("too many open pages")
          page = new Page(this.deps, email, this.now)
          this.pages.set(name, page)
        }
        if (args.op === "poll")
          return {
            events: await page.poll(Number(args.ack ?? 0), args.wait === false ? 0 : pollMs),
          }
        page.take(Number(args.batch), args.items as ReadonlyArray<Record<string, unknown>>)
        return {}
      }
      default:
        throw new BridgeError("unknown op")
    }
  }

  private part(args: Record<string, unknown>, owner: string) {
    const bytes = Buffer.from(String(args.bytes), "base64")
    const id = typeof args.id === "string" ? args.id : randomUUID()
    const before = this.kept.get(id)
    if (args.id !== undefined && before?.owner !== owner) throw new BridgeError("no such upload")
    const whole = before ? Buffer.concat([before.bytes, bytes]) : bytes
    if (whole.byteLength > bodyLimit) throw new BridgeError("the upload is too large")
    // A part sent again after a lost answer must not be added twice.
    if (before && Number(args.offset) !== before.bytes.byteLength) return { id }
    this.kept.set(id, { owner, bytes: whole, until: this.now() + keepMs })
    return { id }
  }

  private async request(args: Record<string, unknown>, owner: string, email: string) {
    const origin = this.deps.origin() || "https://throne"
    const url = new URL(String(args.path), origin)
    // Read after URL has resolved every "..", so nothing else is reached by spelling.
    if (url.origin !== origin || !served(url.pathname)) throw new BridgeError("not served here")
    const method = String(args.method ?? "GET").toUpperCase()
    const given = (args.headers ?? {}) as Record<string, unknown>
    const headers = new Headers()
    for (const name of passed) if (typeof given[name] === "string") headers.set(name, given[name])
    let body: Uint8Array<ArrayBuffer> | string | undefined
    if (typeof args.upload === "string") {
      const upload = this.kept.get(args.upload)
      if (upload?.owner !== owner) throw new BridgeError("no such upload")
      this.kept.delete(args.upload)
      body = new Uint8Array(upload.bytes)
    } else if (typeof args.text === "string") body = args.text
    const request = new Request(url, {
      method,
      headers,
      ...(body === undefined || method === "GET" || method === "HEAD" ? {} : { body }),
    })
    const response = await this.deps.serve({ request, url, caller: { email, commonName: "" } })
    const type = response.headers.get("content-type") ?? ""
    if (type.startsWith("text/event-stream")) {
      void response.body?.cancel()
      throw new BridgeError("a stream is opened, not requested")
    }
    if (Number(response.headers.get("content-length") ?? 0) > bodyLimit) {
      void response.body?.cancel()
      throw new BridgeError("too large to show inside Claude")
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    const answer = {
      status: response.status,
      headers: [...response.headers].filter(([name]) => name !== "set-cookie"),
      size: bytes.byteLength,
    }
    if (bytes.byteLength <= chunkBytes)
      return /^(?:text\/|application\/json)/.test(type)
        ? { ...answer, text: new TextDecoder().decode(bytes) }
        : { ...answer, bytes: Buffer.from(bytes).toString("base64") }
    const id = randomUUID()
    this.kept.set(id, { owner, bytes, until: this.now() + keepMs })
    return { ...answer, id, bytes: Buffer.from(bytes.subarray(0, chunkBytes)).toString("base64") }
  }

  private more(id: string, offset: number, owner: string) {
    const one = this.kept.get(id)
    if (!one || one.owner !== owner) throw new BridgeError("the answer is gone, ask again")
    one.until = this.now() + keepMs
    const end = offset + chunkBytes
    // Read to its end: kept a moment longer, in case the last part was lost on the way.
    if (end >= one.bytes.byteLength) one.until = this.now() + 10_000
    return { bytes: Buffer.from(one.bytes.subarray(offset, end)).toString("base64") }
  }
}

const viewUri = "ui://throne/app.html"

/** The page itself, which any reader may have: without a ticket it does nothing. */
export const appView = (html: () => Promise<string>): View => ({
  uri: viewUri,
  name: "Throne",
  description: "Throne's own page: the Inbox, agents, bots, Plan and jobs.",
  html,
  _meta: {
    ui: {
      // Claude's own: opens the page in the side panel, without a click.
      preferredDisplayMode: "fullscreen",
      prefersBorder: false,
      csp: { resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"] },
    },
  },
})

/** A page of throne's own to open at, or undefined for anything else. */
export const pagePath = (path: unknown): string | undefined => {
  if (path === undefined || path === "") return "/now"
  if (typeof path !== "string" || path.length > 300 || !/^\/(?!\/)[^\s\\]*$/.test(path))
    return undefined
  return path
}

/** The connector's two tools for it, as one verified person's. */
export const appTools = (bridge: AppBridge, email: string): ReadonlyArray<Tool> => [
  {
    name: "open_throne",
    description:
      "Show the person throne itself, its Inbox, agents, bots, Plan and jobs, in a panel beside this conversation. Use it when they ask to open or see throne, or something in it. It shows them the page and answers nothing about what is on it: read that with the other tools.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "The page to open: /now (the default), /agent/<address>, /bot/<name>, /agents, /bots, /plan, /jobs, /library, /log or /settings. A machine's agent has ~ for the slash: /agent/laptop~t7.",
        },
      },
      additionalProperties: false,
    },
    _meta: { ui: { resourceUri: viewUri } },
    run: async () => "",
    answer: async ({ path }) => {
      const at = pagePath(path)
      if (at === undefined) throw new Error("path must be a page of throne's, such as /agent/t7")
      return bridge.opened(email, at)
    },
  },
  {
    name: "throne_app",
    description:
      "Carries what throne's own page asks of throne, for the page open_throne shows. It refuses every other caller: use throne's other tools.",
    inputSchema: {
      type: "object",
      properties: { ticket: { type: "string" }, op: { type: "string" } },
      required: ["ticket", "op"],
    },
    _meta: { ui: { visibility: ["app"] } },
    run: async (args) => JSON.stringify(await bridge.call(args, email)),
  },
]
