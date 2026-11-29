// Pushing an Inbox answer into the agent that asked. When an ask an agent
// filed with ask_user is settled (answered, dismissed, expired), lasso types
// one line into the terminal running the session that asked, through
// herdr-core's `terminal.send`, and records it delivered (agent-asks.ts). The
// agent needs no Monitor to hear its answer; `lasso-ask-wait` still works and
// whichever hands the line over first is the one delivery.
//
// What is still owed lives in lasso's database, so a pass after a restart
// goes on where the last one stopped. The rules:
//
// - The target is the live terminal whose Claude Code session is the one that
//   asked (transcript.ts reads which session a terminal runs), never just the
//   address the ask was filed from: a resumed agent has a new terminal, and a
//   terminal whose claude exited is a shell that would run the line. The
//   filed address is tried first; otherwise the terminals running claude are
//   read, on every machine herdr-core reaches.
// - Only a session lasso can name: Claude Code's or omp's (transcript.ts reads
//   both). Each takes input typed while it works: Claude Code queues it and
//   reads it at its next step, omp takes it as a steering message after the
//   tool it is running. A program lasso reads no session of (Codex, a shell)
//   is never typed into.
// - An ask with no session (an MCP caller such as claude.ai, an older mod) or
//   whose session runs in no terminal is not pushed: it stays for a pull.
// - Never while the terminal is blocked on a dialog (the line would answer
//   it): held until the fleet changes. `terminal.send` is never forced, and
//   herdr-core refuses a blocked program itself.
// - A person typing there is herdr-core's to handle: `terminal.send` waits
//   until they send or clear their draft (at most a minute), else for three
//   seconds of quiet, and holds their keys while the line goes in.
// - A hook's mirror of a dialog and a prompt answered in the terminal are
//   never pushed (agent-asks.ts `pushable`).
//
// A send that fails is tried again; one whose outcome lasso cannot know (it
// died mid-send) is typed again after its hold runs out, so in that one case
// the agent may read the same line twice. The line names its ask, which is
// how an agent tells a repeat.
import type { Terminal } from "@lasso/protocol"
import { type AgentAsks, type PushableAsk, pushLine } from "./agent-asks.ts"

export interface AskDeliveryDeps {
  readonly asks: AgentAsks
  readonly terminals: () => ReadonlyArray<Terminal>
  /** The session a terminal runs now, Claude Code's or omp's (transcript.ts), or undefined when it runs none. */
  readonly session: (address: string) => Promise<{ readonly id: string } | undefined>
  /** herdr-core's `terminal.send`, unforced: paste and Enter. Throws with `kind: "blocked"` on a dialog. */
  readonly send: (address: string, text: string) => Promise<unknown>
  /** Whether this process is the one that pushes (the runner lease's holder). */
  readonly active?: () => boolean
  readonly now?: () => number
  readonly log?: (line: string) => void
  /** How long after a settlement the push waits, so a pull already waiting takes it instead. */
  readonly delayMs?: number
  /** How long a send may take before another deliverer may have the ask. */
  readonly sendMs?: number
  /** How long after its settlement an ask is still pushed. */
  readonly maxAgeMs?: number
  /** How long another session read in a terminal is believed, when looking for the one that asked. */
  readonly sessionMs?: number
}

/** Why an ask was not pushed this pass, and so when to try again. */
type Outcome = "sent" | "held" | "blocked" | "no-terminal" | "failed"

const retryAfter: Record<Exclude<Outcome, "sent" | "held">, number> = {
  // A dialog clears with a fleet change, which starts a pass; this is the backstop.
  blocked: 30_000,
  // A resumed agent's terminal is a fleet change too, which starts over. Between
  // those it is looked for less and less often: a new claude names its session a
  // moment after its terminal appears, and an agent closed for days costs little.
  "no-terminal": 20_000,
  failed: 15_000,
}
/** The longest an ask whose session runs nowhere waits before it is looked for again. */
const lookMax = 600_000
/** How long "no session there" is believed: a claude that just started has not named its yet. */
const startingMs = 15_000

/**
 * Whether a terminal may be running an agent's session, so it is worth
 * reading: claude or omp in front, or an agent lasso started on omp (which
 * runs under the shell lasso starts it in).
 */
const runsAgent = (terminal: Terminal): boolean =>
  terminal.program === "claude" ||
  terminal.program === "omp" ||
  terminal.labels["lasso.harness"] === "omp"

/** One terminal's life at an address: a later terminal there is another. */
const place = (terminal: Terminal): string => `${terminal.address}@${terminal.createdMs}`

/** The live terminals and which are blocked: when this changes, held asks are tried again. */
export const fleetMark = (terminals: ReadonlyArray<Terminal>): string =>
  terminals
    .filter((one) => one.live)
    .map((one) => `${place(one)}${one.status?.state === "blocked" ? "!" : ""}`)
    .sort()
    .join(" ")

export class AskDelivery {
  private readonly now: () => number
  private readonly delayMs: number
  private readonly sendMs: number
  private readonly maxAgeMs: number
  private readonly sessionMs: number
  /** Asks not pushed last time, and when each is tried again. */
  private readonly waiting = new Map<string, number>()
  /** How many times in a row each ask's session was found in no terminal. */
  private readonly looks = new Map<string, number>()
  private readonly sessions = new Map<string, { at: number; id: string | undefined }>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | undefined
  private again = false
  private mark = ""

  constructor(private readonly deps: AskDeliveryDeps) {
    this.now = deps.now ?? Date.now
    this.delayMs = deps.delayMs ?? 1500
    this.sendMs = deps.sendMs ?? 120_000
    this.maxAgeMs = deps.maxAgeMs ?? 7 * 86_400_000
    this.sessionMs = deps.sessionMs ?? 300_000
  }

  /** Something settled, or may have: a pass soon. */
  kick(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.pass()
    }, this.delayMs)
  }

  /** The fleet changed: when a terminal came, went or (un)blocked, what was held is tried again. */
  fleetChanged(terminals: ReadonlyArray<Terminal>): void {
    const mark = fleetMark(terminals)
    if (mark === this.mark) return
    this.mark = mark
    const live = new Set(terminals.filter((one) => one.live).map(place))
    for (const known of this.sessions.keys()) if (!live.has(known)) this.sessions.delete(known)
    if (this.waiting.size === 0) return
    this.waiting.clear()
    this.looks.clear()
    this.kick()
  }

  /** Pushes every ask that can be pushed now. One pass at a time; a pass asked for meanwhile follows it. */
  pass(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = undefined
      if (this.again) {
        this.again = false
        this.kick()
      }
    })
    return this.running
  }

  private async run(): Promise<void> {
    if (this.deps.active && !this.deps.active()) return
    let owed: PushableAsk[]
    try {
      owed = this.deps.asks.pushable(this.maxAgeMs)
    } catch {
      return
    }
    const ids = new Set(owed.map((one) => one.ask_id))
    for (const id of this.waiting.keys()) if (!ids.has(id)) this.waiting.delete(id)
    for (const id of this.looks.keys()) if (!ids.has(id)) this.looks.delete(id)
    for (const ask of owed) {
      if ((this.waiting.get(ask.ask_id) ?? 0) > this.now()) continue
      const outcome = await this.push(ask).catch((): Outcome => "failed")
      if (outcome !== "no-terminal") this.looks.delete(ask.ask_id)
      if (outcome === "sent" || outcome === "held") {
        this.waiting.delete(ask.ask_id)
        continue
      }
      const looks = outcome === "no-terminal" ? (this.looks.get(ask.ask_id) ?? 0) : 0
      if (outcome === "no-terminal") this.looks.set(ask.ask_id, looks + 1)
      const wait = Math.min(retryAfter[outcome] * 2 ** Math.min(looks, 10), lookMax)
      this.waiting.set(ask.ask_id, this.now() + wait)
    }
  }

  private async push(ask: PushableAsk): Promise<Outcome> {
    const target = await this.find(ask)
    if (!target) return "no-terminal"
    if (target.status?.state === "blocked") return "blocked"
    // From here the ask is this push's alone: a pull does not hand it out too.
    if (!this.deps.asks.hold(ask.ask_id, this.sendMs)) return "held"
    try {
      await this.deps.send(target.address, pushLine(ask.status))
    } catch (error) {
      this.deps.asks.release(ask.ask_id)
      if ((error as { kind?: unknown })?.kind === "blocked") return "blocked"
      this.deps.log?.(
        `ask ${ask.ask_id}: not typed into ${target.address}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return "failed"
    }
    this.deps.asks.delivered(ask.ask_id, "push")
    this.deps.log?.(`ask ${ask.ask_id}: ${ask.status.state}, typed into ${target.address}`)
    return "sent"
  }

  /** The live terminal running the session that asked: where it was filed from, else any running an agent. */
  private async find(ask: PushableAsk): Promise<Terminal | undefined> {
    const live = this.deps.terminals().filter((one) => one.live)
    const filed = live.find((one) => one.address === ask.terminal)
    if (filed && (await this.runs(filed, ask.session, true))) return filed
    for (const one of live) {
      if (one === filed || !runsAgent(one)) continue
      if (await this.runs(one, ask.session, false)) return one
    }
    return undefined
  }

  /** Whether a terminal runs that session now. `fresh`: read it, whatever was read lately. */
  private async runs(terminal: Terminal, session: string, fresh: boolean): Promise<boolean> {
    const key = place(terminal)
    const known = this.sessions.get(key)
    const believed = known?.id === undefined ? startingMs : this.sessionMs
    // A terminal found running the session is read again before it is typed into.
    if (!fresh && known && known.id !== session && this.now() - known.at < believed) return false
    const found = await this.deps.session(terminal.address).catch(() => undefined)
    const id = found?.id
    this.sessions.set(key, { at: this.now(), id })
    return id === session
  }
}
