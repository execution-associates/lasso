// The live list of terminals, kept from herdr-core's event stream and handed
// to every watcher whole on each change.
import type {
  DialogQuestion,
  Fleet,
  PermissionDialog,
  QueuedMessage,
  Terminal,
} from "@throne/protocol"
import { presentRecords } from "@throne/protocol"
import { HcClient } from "./hc.ts"
import { GitProjects, projectFromPath } from "./project-of.ts"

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
  /**
   * A permission dialog read off its screen, with the status it belongs to:
   * its message and when it was reported, as two dialogs can share a message.
   */
  private readonly permissions = new Map<
    string,
    { msg: string; since: number | null; dialog: PermissionDialog }
  >()
  /** A dialog's questions, read from its transcript, with the status message they belong to. */
  private readonly questions = new Map<
    string,
    { msg: string; questions: ReadonlyArray<DialogQuestion> }
  >()

  /** This machine's folders' repositories; another machine's are read from their paths alone. */
  private readonly git = new GitProjects(() => this.changed())

  constructor(private readonly socketPath?: string) {}

  /** What each terminal's chat has queued (chat-queue.ts), set once the store is open. */
  queued: () => Record<string, ReadonlyArray<QueuedMessage>> = () => ({})

  /** Something the fleet carries besides herdr-core's records changed: send it again. */
  refresh(): void {
    this.changed()
  }

  /** The current connection, for calls and attaches. */
  client(): HcClient | undefined {
    return this.hc
  }

  snapshot(): Fleet {
    const queued = this.queued()
    const terminals = [...this.records.values()]
      .map((raw) => {
        const address = String(raw.address)
        const terminal = toTerminal(
          raw,
          this.questions.get(address),
          this.git,
          this.permissions.get(address),
        )
        const waiting = queued[terminal.address]
        return waiting && waiting.length > 0 ? { ...terminal, queued: waiting } : terminal
      })
      .sort((a, b) => a.createdMs - b.createdMs)
    return { core: this.core, connected: this.hc !== undefined, terminals }
  }

  /**
   * Records the questions of the dialog a terminal is blocked on, for as long
   * as its status message is still `msg`: a later dialog is not this one.
   */
  annotate(address: string, msg: string, questions: ReadonlyArray<DialogQuestion>): void {
    const known = this.questions.get(address)
    if (known?.msg === msg && JSON.stringify(known.questions) === JSON.stringify(questions)) return
    this.questions.set(address, { msg, questions })
    this.changed()
  }

  /**
   * Records the permission dialog a terminal is blocked on, as its screen
   * showed it, for as long as its status is still the one reported at `since`
   * with message `msg`.
   */
  describe(address: string, msg: string, since: number | null, dialog: PermissionDialog): void {
    // A read that comes back after the status moved on is not about this dialog.
    const raw = this.records.get(address)
    const status = raw?.status as { msg?: string } | null | undefined
    const statusMs = typeof raw?.status_ms === "number" ? raw.status_ms : null
    if (status?.msg !== msg || statusMs !== since) return
    const known = this.permissions.get(address)
    if (
      known?.msg === msg &&
      known.since === since &&
      JSON.stringify(known.dialog) === JSON.stringify(dialog)
    )
      return
    this.permissions.set(address, { msg, since, dialog })
    this.changed()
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
        this.apply(presentRecords(JSON.parse(one)))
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
        this.questions.delete(address)
        this.permissions.delete(address)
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
        if (current)
          this.records.set(address, { ...current, ...data, status_ms: statusSince(current, data) })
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

/**
 * When a terminal's status word last changed, after a status event: herdr-core's
 * own `status_ms` (its records carry it; an event does once herdr-core sends it),
 * else kept while the word is the same and now when it changes, which is the
 * rule herdr-core stamps by. A new message under the same word is no change.
 */
export function statusSince(current: Raw, data: Raw): number | null {
  if (typeof data.status_ms === "number") return data.status_ms
  const was = (current.status as { state?: string } | null | undefined)?.state ?? null
  const now = (data.status as { state?: string } | null | undefined)?.state ?? null
  if (now === null) return null
  return was === now && typeof current.status_ms === "number" ? current.status_ms : Date.now()
}

/**
 * A terminal's parent as an address here. herdr-core names it on the
 * parent's own core (`t3`), so a terminal on another machine gets that
 * machine's prefix; one already qualified is kept.
 */
export function parentAddress(address: string, parent: unknown): string | null {
  if (typeof parent !== "string" || parent === "") return null
  if (parent.includes("/")) return parent
  const slash = address.indexOf("/")
  return slash < 0 ? parent : `${address.slice(0, slash)}/${parent}`
}

export function toTerminal(
  raw: Raw,
  dialog?: { msg: string; questions: ReadonlyArray<DialogQuestion> },
  git?: GitProjects,
  permission?: { msg: string; since: number | null; dialog: PermissionDialog },
): Terminal {
  const status = raw.status as { state?: string; kind?: string | null; msg?: string } | null
  const foreground = raw.foreground as { name?: string; cwd?: string } | null
  const labels = (raw.labels as Record<string, string> | undefined) ?? {}
  const address = String(raw.address)
  const asked =
    dialog !== undefined &&
    status?.state === "blocked" &&
    status.kind === "question" &&
    status.msg === dialog.msg
  const statusMs = typeof raw.status_ms === "number" ? raw.status_ms : null
  const shown =
    permission !== undefined &&
    status?.state === "blocked" &&
    status.kind === "permission" &&
    status.msg === permission.msg &&
    statusMs === permission.since
  const cwd = foreground?.cwd ?? (typeof raw.cwd === "string" ? raw.cwd : null)
  const local = !address.includes("/")
  const project =
    labels["throne.project"] ||
    (cwd === null ? null : (projectFromPath(cwd) ?? (local ? (git?.get(cwd) ?? null) : null)))
  return {
    address,
    project,
    name: typeof raw.name === "string" ? raw.name : null,
    // The title throne gave it wins over whatever the program sets.
    title: labels["throne.title"] || (typeof raw.title === "string" ? raw.title : ""),
    cwd,
    program: foreground?.name ?? null,
    live: raw.state === "live",
    status: status?.state
      ? {
          state: status.state,
          kind: status.kind ?? null,
          msg: status.msg ?? null,
          ...(asked ? { questions: dialog.questions } : {}),
          ...(shown ? { permission: permission.dialog } : {}),
        }
      : null,
    statusMs,
    turn: Number(raw.turn ?? 0),
    labels,
    cols: Number(raw.cols ?? 0),
    rows: Number(raw.rows ?? 0),
    createdMs: Number(raw.created_ms ?? 0),
    parent: parentAddress(address, raw.parent),
  }
}
