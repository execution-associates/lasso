// An agent whose Claude Code the person closed (ctrl+c twice, /exit) is done:
// lasso marks it done, as "Mark done" would, with the session it ran so Resume
// brings back that conversation. This reads herdr-core's records for the
// moment Claude Code leaves: the shell lasso started it from is in front again,
// or the terminal finished on its own. A terminal that was killed (Close, Mark
// done) is not an exit, and neither is a start that failed at once.
import type { Session } from "./transcript.ts"

type Raw = Record<string, unknown>

export interface AgentExit {
  readonly address: string
  /** The session it ran, when lasso read it while it ran. */
  readonly session: Session | undefined
}

/** Younger than this, a Claude Code that is gone never started: its error stays on screen. */
export const startedMs = 10_000

interface Running {
  /** The terminal's own process: another one is another life (a restart). */
  readonly root: unknown
  /** The turn and status word the session was last read at. */
  stamp: string
  session: Session | undefined
}

export class AgentExits {
  private readonly running = new Map<string, Running>()

  constructor(
    private readonly session: (address: string) => Promise<Session | undefined>,
    private readonly now: () => number = Date.now,
  ) {}

  /** The agents whose Claude Code exited since the last look, each told once. */
  observe(records: ReadonlyArray<Raw>): ReadonlyArray<AgentExit> {
    const exits: Array<AgentExit> = []
    const here = new Set<string>()
    for (const record of records) {
      const address = String(record.address)
      here.add(address)
      const labels = (record.labels as Record<string, string> | undefined) ?? {}
      if (labels["lasso.kind"] !== "agent") continue
      const foreground = record.foreground as { name?: string; pid?: number } | null | undefined
      const live = record.state === "live"
      if (live && foreground?.name === "claude") {
        this.follow(address, record)
        continue
      }
      const known = this.running.get(address)
      if (!known) continue
      if (live && record.pid !== known.root) {
        this.running.delete(address)
        continue
      }
      // The shell it was started from is in front again, or it ended by itself.
      const shell =
        live &&
        typeof foreground?.name === "string" &&
        (typeof foreground.pid !== "number" || foreground.pid === record.pid)
      const ended =
        record.state === "finished" && record.reason !== "killed" && record.signal == null
      if (!shell && !ended) {
        // Killed: Close or Mark done took it, not the person's ctrl+c.
        if (record.state === "finished") this.running.delete(address)
        continue
      }
      this.running.delete(address)
      if (this.now() - Number(record.created_ms ?? 0) < startedMs) continue
      exits.push({ address, session: known.session })
    }
    for (const address of this.running.keys()) {
      if (!here.has(address)) this.running.delete(address)
    }
    return exits
  }

  /** Keeps the session of a running one, read again when its turn or status word moves. */
  private follow(address: string, record: Raw): void {
    const status = record.status as { state?: string } | null | undefined
    const stamp = `${String(record.turn ?? 0)}|${status?.state ?? ""}`
    let known = this.running.get(address)
    if (!known || known.root !== record.pid) {
      known = { root: record.pid, stamp: "", session: undefined }
      this.running.set(address, known)
    }
    if (known.stamp === stamp) return
    known.stamp = stamp
    const mine = known
    void this.session(address).then(
      (session) => {
        if (session) mine.session = session
      },
      () => undefined,
    )
  }
}
