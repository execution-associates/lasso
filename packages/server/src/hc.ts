// A client for herdr-core's socket API in framed mode: JSON-RPC on channel 0,
// attach and event streams on the channels the core hands out.
// Frame: [channel u32 LE][kind u8][len u32 LE][payload].
import { connect, type Socket } from "node:net"
import { bothLabels, bothVariables, presentRecords } from "@throne/protocol"

export const Kind = {
  Data: 0,
  Credit: 1,
  Close: 2,
  Resize: 3,
  Focus: 4,
  Facts: 5,
} as const

/**
 * A viewer's focus report (ESC [ I or ESC [ O), as xterm.js sends it on its own
 * once the program turns focus reporting on (Claude Code does). The focus
 * frame already has the core write that report to the program, and the core
 * takes these bytes for a key a person pressed: each one starts the quiet
 * pause `terminal.send` waits out, so a click to answer an ask in the Inbox
 * gave the person's next keys room to hold the answer's line behind their draft.
 */
export const isFocusReport = (bytes: Uint8Array): boolean =>
  bytes.length === 3 &&
  bytes[0] === 0x1b &&
  bytes[1] === 0x5b &&
  (bytes[2] === 0x49 || bytes[2] === 0x4f)

export interface StreamHandler {
  readonly onData: (bytes: Uint8Array) => void
  readonly onClose: (reason: unknown) => void
}

export class HcError extends Error {
  constructor(
    message: string,
    readonly kind: string | undefined,
    readonly hint: string | undefined,
  ) {
    super(message)
  }
}

interface Pending {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

export interface HcHello {
  readonly version: string
  readonly core: { readonly id: string; readonly name: string }
  readonly features: ReadonlyArray<string>
}

export function defaultSocketPath(): string {
  const explicit = process.env.THRONE_HC_SOCKET
  if (explicit) return explicit
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`
  return `${runtime}/herdr-core/default.sock`
}

export class HcClient {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly streams = new Map<number, StreamHandler>()
  // Frames for a channel can arrive before the caller has seen the reply that
  // names it, so they wait here until a handler is registered.
  private readonly early = new Map<number, Array<[number, Uint8Array]>>()
  private buffer: Buffer = Buffer.alloc(0)
  private closed = false
  onDisconnect: (() => void) | undefined

  private constructor(
    private readonly socket: Socket,
    readonly hello: HcHello,
  ) {}

  static connect(path = defaultSocketPath()): Promise<HcClient> {
    return new Promise((resolve, reject) => {
      const socket = connect(path)
      let head: Buffer = Buffer.alloc(0)
      const fail = (error: Error) => reject(error)
      socket.once("error", fail)
      socket.once("connect", () => {
        socket.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 0,
            method: "hello",
            params: { framed: true, generation: 1 },
          })}\n`,
        )
      })
      const onHead = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk])
        const newline = head.indexOf(0x0a)
        if (newline < 0) return
        socket.off("data", onHead)
        socket.off("error", fail)
        const reply = JSON.parse(head.subarray(0, newline).toString("utf8"))
        if (reply.error) {
          socket.destroy()
          reject(new HcError(reply.error.message, reply.error.data?.kind, undefined))
          return
        }
        const client = new HcClient(socket, reply.result as HcHello)
        client.buffer = head.subarray(newline + 1)
        socket.on("data", (more: Buffer) => client.feed(more))
        socket.on("close", () => client.shutdown())
        socket.on("error", () => client.shutdown())
        client.drain()
        resolve(client)
      }
      socket.on("data", onHead)
    })
  }

  call<T = unknown>(method: string, params: object = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("herdr-core is not connected"))
    const id = this.nextId++
    const message = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", id, method, params: sent(params) }),
    )
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.send(0, Kind.Data, message)
    })
  }

  /** Register the handler for a stream channel a reply named. */
  open(channel: number, handler: StreamHandler): void {
    this.streams.set(channel, handler)
    const waiting = this.early.get(channel)
    if (!waiting) return
    this.early.delete(channel)
    for (const [kind, payload] of waiting) this.dispatch(channel, kind, payload)
  }

  send(channel: number, kind: number, payload: Uint8Array): void {
    if (this.closed) return
    const header = Buffer.alloc(9)
    header.writeUInt32LE(channel, 0)
    header.writeUInt8(kind, 4)
    header.writeUInt32LE(payload.byteLength, 5)
    this.socket.write(header)
    if (payload.byteLength > 0) this.socket.write(payload)
  }

  credit(channel: number, bytes: number): void {
    const payload = Buffer.alloc(4)
    payload.writeUInt32LE(bytes, 0)
    this.send(channel, Kind.Credit, payload)
  }

  resize(channel: number, cols: number, rows: number): void {
    const payload = Buffer.alloc(4)
    payload.writeUInt16LE(cols, 0)
    payload.writeUInt16LE(rows, 2)
    this.send(channel, Kind.Resize, payload)
  }

  focus(channel: number, focused: boolean): void {
    this.send(channel, Kind.Focus, Buffer.from([focused ? 1 : 0]))
  }

  /** Detach from a stream. The core answers with its own CLOSE. */
  close(channel: number): void {
    this.streams.delete(channel)
    this.send(channel, Kind.Close, Buffer.alloc(0))
  }

  end(): void {
    this.socket.destroy()
    this.shutdown()
  }

  private feed(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    this.drain()
  }

  private drain(): void {
    while (this.buffer.length >= 9) {
      const length = this.buffer.readUInt32LE(5)
      if (this.buffer.length < 9 + length) return
      const channel = this.buffer.readUInt32LE(0)
      const kind = this.buffer.readUInt8(4)
      const payload = this.buffer.subarray(9, 9 + length)
      this.buffer = this.buffer.subarray(9 + length)
      this.dispatch(channel, kind, payload)
    }
  }

  private dispatch(channel: number, kind: number, payload: Uint8Array): void {
    if (channel === 0) {
      if (kind === Kind.Data) this.onMessage(payload)
      return
    }
    const handler = this.streams.get(channel)
    if (!handler) {
      const waiting = this.early.get(channel) ?? []
      // Copy: the payload is a view into a buffer that moves on.
      waiting.push([kind, Uint8Array.from(payload)])
      this.early.set(channel, waiting)
      return
    }
    if (kind === Kind.Data) {
      handler.onData(payload)
    } else if (kind === Kind.Close) {
      this.streams.delete(channel)
      handler.onClose(parseJson(payload))
    }
  }

  private onMessage(payload: Uint8Array): void {
    const message = parseJson(payload) as
      | {
          id?: number
          result?: unknown
          error?: { message: string; data?: { kind?: string; hint?: string } }
        }
      | undefined
    if (!message || typeof message.id !== "number") return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    if (message.error) {
      pending.reject(
        new HcError(message.error.message, message.error.data?.kind, message.error.data?.hint),
      )
    } else {
      pending.resolve(presentRecords(message.result))
    }
  }

  private shutdown(): void {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      pending.reject(new Error("herdr-core connection closed"))
    }
    this.pending.clear()
    for (const handler of this.streams.values()) {
      handler.onClose({ reason: "disconnected" })
    }
    this.streams.clear()
    this.onDisconnect?.()
  }
}

/** What a call sends: its labels and environment under the former names too (former-name.ts). */
function sent(params: object): object {
  const { labels, env } = params as {
    labels?: Record<string, string>
    env?: Record<string, string>
  }
  return {
    ...params,
    ...(labels ? { labels: bothLabels(labels) } : {}),
    ...(env ? { env: bothVariables(env) } : {}),
  }
}

function parseJson(payload: Uint8Array): unknown {
  if (payload.byteLength === 0) return undefined
  try {
    return JSON.parse(Buffer.from(payload).toString("utf8"))
  } catch {
    return undefined
  }
}
