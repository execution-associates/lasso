// The browser's own ways to reach a server, for a page that has none: `fetch`,
// `EventSource` and `WebSocket` to the page's own origin go over the bridge, so
// the rest of the UI asks as it does everywhere. Any other address is the browser's.
import type { Bridge } from "./bridge.ts"

const ours = (url: URL) => url.host === window.location.host

/** `on<event>` beside addEventListener, as the browser's classes have both. */
abstract class Target extends EventTarget {
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null

  protected tell(event: Event) {
    const own = this[`on${event.type}` as "onopen"]
    own?.call(this, event)
    this.dispatchEvent(event)
  }
}

export const bridgedFetch =
  (bridge: Pick<Bridge, "request">, native: typeof fetch) =>
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.href)
    if (!ours(url)) return native(input, init)
    const { keepalive: _, signal, ...rest } = init ?? {}
    signal?.throwIfAborted()
    const request = new Request(input instanceof Request ? input : url, rest)
    const answer = bridge.request(request)
    if (!signal) return answer
    return Promise.race([
      answer,
      new Promise<never>((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }),
      ),
    ])
  }

/** What is whole in a stream's text so far, and the rest. */
export const readEvents = (text: string) => {
  const parts = text.replace(/\r\n?/g, "\n").split("\n\n")
  const rest = parts.pop() ?? ""
  const events = parts.flatMap((part) => {
    let type = "message"
    let id = ""
    const data: string[] = []
    for (const line of part.split("\n")) {
      const at = line.indexOf(":")
      const field = at === -1 ? line : line.slice(0, at)
      const value = at === -1 ? "" : line.slice(at + 1).replace(/^ /, "")
      if (field === "data") data.push(value)
      if (field === "event") type = value
      if (field === "id") id = value
    }
    return data.length > 0 ? [{ type, id, data: data.join("\n") }] : []
  })
  return { events, rest }
}

const reopenMs = 2000

export const bridgedEventSource = (bridge: Pick<Bridge, "open">) =>
  class BridgedEventSource extends Target {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSED = 2
    readonly url: string
    readonly withCredentials = false
    readyState = 0
    private channel: ReturnType<Bridge["open"]> | undefined
    private timer: ReturnType<typeof setTimeout> | undefined

    constructor(address: string | URL) {
      super()
      const url = new URL(address, window.location.href)
      this.url = url.href
      this.connect(url.pathname + url.search)
    }

    private connect(path: string) {
      let text = ""
      this.channel = bridge.open(path, (event) => {
        if (this.readyState === 2) return
        if (event.type === "open") {
          this.readyState = 1
          this.tell(new Event("open"))
        } else if (event.type === "text") {
          const { events, rest } = readEvents(text + (event.data ?? ""))
          text = rest
          for (const one of events)
            this.tell(new MessageEvent(one.type, { data: one.data, lastEventId: one.id }))
        } else if (event.type === "close") {
          // As the browser does: another try after a lost stream, none after a refusal.
          const refused = event.code === 1008
          this.readyState = refused ? 2 : 0
          if (!refused) this.timer = setTimeout(() => this.connect(path), reopenMs)
          this.tell(new Event("error"))
        }
      })
    }

    close() {
      this.readyState = 2
      clearTimeout(this.timer)
      this.channel?.close()
    }
  }

export const bridgedWebSocket = (bridge: Pick<Bridge, "open">, Native: typeof WebSocket) => {
  class BridgedWebSocket extends Target {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readonly url: string
    readonly protocol = ""
    readonly extensions = ""
    readonly bufferedAmount = 0
    binaryType: BinaryType = "blob"
    readyState = 0
    private readonly channel: ReturnType<Bridge["open"]>

    constructor(address: string | URL) {
      super()
      const url = new URL(address, window.location.href)
      this.url = url.href
      this.channel = bridge.open(url.pathname + url.search, (event) => {
        if (this.readyState >= 2) return
        if (event.type === "open") {
          this.readyState = 1
          this.tell(new Event("open"))
        } else if (event.type === "close") this.end(event.code ?? 1006)
        else {
          const text = event.data ?? ""
          const bytes = () => Uint8Array.from(atob(text), (char) => char.charCodeAt(0)).buffer
          const data =
            event.type === "text"
              ? text
              : this.binaryType === "arraybuffer"
                ? bytes()
                : new Blob([bytes()])
          this.tell(new MessageEvent("message", { data }))
        }
      })
    }

    private end(code: number) {
      this.readyState = 3
      this.tell(new CloseEvent("close", { code, wasClean: code === 1000 }))
    }

    send(data: string | ArrayBuffer | ArrayBufferView) {
      if (this.readyState === 0) throw new DOMException("Still connecting", "InvalidStateError")
      if (this.readyState !== 1) return
      if (typeof data === "string") this.channel.send(data)
      else if (data instanceof ArrayBuffer) this.channel.send(new Uint8Array(data))
      else this.channel.send(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    }

    close() {
      if (this.readyState >= 2) return
      this.readyState = 2
      this.channel.close()
      queueMicrotask(() => this.end(1000))
    }
  }
  return new Proxy(Native, {
    construct: (_target, [address, protocols]: [string | URL, string[] | undefined]) =>
      ours(new URL(address, window.location.href))
        ? new BridgedWebSocket(address)
        : new Native(address, protocols),
  })
}
