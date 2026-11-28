// The live list of terminals, kept from herdr-core's event stream and handed
// to every watcher whole on each change.
import type { Fleet, Terminal } from "@lasso/protocol"
import { HcClient } from "./hc.ts"

type Raw = Record<string, unknown>

export class FleetWatch {
  private hc: HcClient | undefined
  private readonly records = new Map<string, Raw>()
  private readonly watchers = new Set<(fleet: Fleet) => void>()
  private core = ""
  private seq = 0
  private line = ""
  private flush: ReturnType<typeof setTimeout> | undefined
  private retryMs = 500

  constructor(private readonly socketPath?: string) {}

  /** The current connection, for calls and attaches. */
  client(): HcClient | undefined {
    return this.hc
  }

  snapshot(): Fleet {
    const terminals = [...this.records.values()]
      .map(toTerminal)
      .sort((a, b) => a.createdMs - b.createdMs)
    return { core: this.core, connected: this.hc !== undefined, terminals }
  }

  watch(listener: (fleet: Fleet) => void): () => void {
    this.watchers.add(listener)
    listener(this.snapshot())
    return () => this.watchers.delete(listener)
  }

  async start(): Promise<void> {
    try {
      const hc = await HcClient.connect(this.socketPath)
      this.core = hc.hello.core.name
      hc.onDisconnect = () => {
        this.hc = undefined
        this.changed()
        this.retry()
      }
      const sub = await hc.call<{
        seq: number
        channel: number
        terminals: Array<Raw>
      }>("events.subscribe", {})
      this.replace(sub.seq, sub.terminals)
      this.line = ""
      hc.open(sub.channel, {
        onData: (bytes) => {
          hc.credit(sub.channel, bytes.byteLength)
          this.feed(Buffer.from(bytes).toString("utf8"))
        },
        onClose: () => {},
      })
      this.hc = hc
      this.retryMs = 500
      this.changed()
    } catch {
      this.retry()
    }
  }

  private retry(): void {
    const wait = this.retryMs
    this.retryMs = Math.min(this.retryMs * 2, 10_000)
    setTimeout(() => void this.start(), wait)
  }

  /** Takes event-stream text: JSON lines, split anywhere. */
  feed(text: string): void {
    this.line += text
    for (;;) {
      const newline = this.line.indexOf("\n")
      if (newline < 0) return
      const one = this.line.slice(0, newline)
      this.line = this.line.slice(newline + 1)
      if (one.trim() === "") continue
      try {
        this.apply(JSON.parse(one))
      } catch {
        // A line that is not JSON carries nothing to apply.
      }
    }
  }

  /** Starts over from a snapshot. */
  replace(seq: number, terminals: Array<Raw>): void {
    this.seq = seq
    this.records.clear()
    for (const record of terminals) {
      this.records.set(String(record.address), record)
    }
  }

  private apply(message: {
    method?: string
    params?: { seq?: number; type?: string; terminal?: string; data?: Raw; terminals?: Array<Raw> }
  }): void {
    const params = message.params
    if (!params) return
    if (message.method === "missed") {
      this.replace(params.seq ?? 0, params.terminals ?? [])
      this.changed()
      return
    }
    if (message.method !== "event" || !params.terminal) return
    if ((params.seq ?? 0) <= this.seq) return
    this.seq = params.seq ?? this.seq
    const address = params.terminal
    const data = params.data ?? {}
    const current = this.records.get(address)
    switch (params.type) {
      case "created":
      case "restarted":
        this.records.set(address, { ...data, address })
        break
      case "removed":
        this.records.delete(address)
        break
      case "finished":
        if (current)
          this.records.set(address, { ...current, ...data, state: "finished", foreground: null })
        break
      case "lost":
        if (current) this.records.set(address, { ...current, ...data, pid: null, foreground: null })
        break
      case "labels":
        if (data.record) this.records.set(address, { ...(data.record as Raw), address })
        else if (current) this.records.set(address, { ...current, labels: data.labels })
        break
      case "foreground":
        if (current) this.records.set(address, { ...current, foreground: params.data ?? null })
        break
      case "status":
        if (current) this.records.set(address, { ...current, ...data, status_ms: Date.now() })
        break
      case "turn":
        // Its `state` is the word the turn ended on, not the terminal's state.
        if (current) this.records.set(address, { ...current, turn: data.turn })
        break
      default:
        // title, size, keep: the data's fields replace the record's.
        if (current) this.records.set(address, { ...current, ...data })
    }
    this.changed()
  }

  private changed(): void {
    if (this.flush) return
    this.flush = setTimeout(() => {
      this.flush = undefined
      const fleet = this.snapshot()
      for (const watcher of this.watchers) watcher(fleet)
    }, 50)
  }
}

function toTerminal(raw: Raw): Terminal {
  const status = raw.status as { state?: string; kind?: string | null; msg?: string } | null
  const foreground = raw.foreground as { name?: string; cwd?: string } | null
  return {
    address: String(raw.address),
    name: typeof raw.name === "string" ? raw.name : null,
    title: typeof raw.title === "string" ? raw.title : "",
    cwd: foreground?.cwd ?? (typeof raw.cwd === "string" ? raw.cwd : null),
    program: foreground?.name ?? null,
    live: raw.state === "live",
    status: status?.state
      ? { state: status.state, kind: status.kind ?? null, msg: status.msg ?? null }
      : null,
    statusMs: typeof raw.status_ms === "number" ? raw.status_ms : null,
    turn: Number(raw.turn ?? 0),
    labels: (raw.labels as Record<string, string> | undefined) ?? {},
    cols: Number(raw.cols ?? 0),
    rows: Number(raw.rows ?? 0),
    createdMs: Number(raw.created_ms ?? 0),
  }
}
