// Takes back the asks of agents that are gone. Throne's own close and archive
// withdraw a terminal's asks (api.ts), but a terminal can leave by other roads:
// removed in herdr, `hc rm`, another throne on the same herdr-core. Its ask
// would then sit in the Inbox with nobody left to read the answer.
//
// The rules:
//
// - An ask is an orphan when the terminal that filed it has been out of the
//   fleet for `graceMs`, so a terminal that is replaced (resume_agent starts
//   the new one before it removes the old) is not judged mid-swap.
// - Unless its session runs in a live terminal: a resumed agent still owns its
//   asks, and delivery finds it by session (ask-delivery.ts).
// - Another machine's ask is judged only while that machine has terminals in
//   the fleet: an unreachable machine's terminals are not gone.
// - An ask with no terminal (claude.ai and other MCP callers) is never one.
import type { Terminal } from "@throne/protocol"
import type { AgentAsks } from "./agent-asks.ts"
import { type AskSession, inherited } from "./ask-delivery.ts"

export interface AskOrphansDeps {
  readonly asks: Pick<AgentAsks, "openFiled" | "withdraw">
  /** The fleet now, or undefined while herdr-core is not connected. */
  readonly terminals: () => ReadonlyArray<Terminal> | undefined
  /** The session a terminal runs now (transcript.ts), or undefined when it runs none. */
  readonly session: (address: string) => Promise<AskSession | undefined>
  /** Whether this process is the one that acts (the runner lease's holder). */
  readonly active?: () => boolean
  readonly now?: () => number
  readonly graceMs?: number
  readonly log?: (line: string) => void
}

const machineOf = (address: string): string | null => {
  const slash = address.indexOf("/")
  return slash < 0 ? null : address.slice(0, slash)
}

export class AskOrphans {
  /** When each missing terminal was first seen missing. */
  private readonly missing = new Map<string, number>()
  private running = false

  constructor(private readonly deps: AskOrphansDeps) {}

  /** One pass; returns the ids it withdrew. */
  async pass(): Promise<string[]> {
    if (this.running || this.deps.active?.() === false) return []
    const terminals = this.deps.terminals()
    if (!terminals) return []
    this.running = true
    try {
      return await this.judge(terminals)
    } finally {
      this.running = false
    }
  }

  private async judge(terminals: ReadonlyArray<Terminal>): Promise<string[]> {
    const now = this.deps.now?.() ?? Date.now()
    const grace = this.deps.graceMs ?? 30_000
    const present = new Set(terminals.map((one) => one.address))
    const machines = new Set(terminals.map((one) => machineOf(one.address)))
    const open = await this.deps.asks.openFiled()

    const due = open.filter((ask) => {
      if (ask.terminal === "" || present.has(ask.terminal)) return false
      const machine = machineOf(ask.terminal)
      if (machine !== null && !machines.has(machine)) return false
      const since = this.missing.get(ask.terminal) ?? now
      this.missing.set(ask.terminal, since)
      return now - since >= grace
    })
    for (const address of this.missing.keys()) {
      if (present.has(address) || !open.some((ask) => ask.terminal === address)) {
        this.missing.delete(address)
      }
    }
    if (due.length === 0) return []

    // The sessions running now, read only when there is an ask to judge.
    const running: AskSession[] = []
    if (due.some((ask) => ask.session)) {
      const live = terminals.filter((one) => one.live)
      const sessions = await Promise.all(
        live.map((one) => this.deps.session(one.address).catch(() => undefined)),
      )
      for (const session of sessions) if (session) running.push(session)
    }

    const withdrawn: string[] = []
    for (const ask of due) {
      const source = ask.session
      if (source && running.some((one) => one.id === source || inherited(one, source, ask.id))) {
        continue
      }
      try {
        await this.deps.asks.withdraw(
          { address: ask.terminal, title: ask.title },
          ask.id,
          "agent_gone",
        )
        withdrawn.push(ask.id)
        this.deps.log?.(`asks: withdrew ${ask.id}: its agent ${ask.terminal} is gone`)
      } catch {
        // Settled meanwhile: nothing to take back.
      }
    }
    return withdrawn
  }
}
