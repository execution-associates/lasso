// Pushing an Inbox answer into the agent that asked. When an ask an agent
// filed with ask_user is settled (answered, dismissed, expired), throne types
// one line into the terminal running the session that asked, through
// herdr-core's `terminal.send`, and records it delivered (agent-asks.ts). The
// agent needs no Monitor to hear its answer; `throne-ask-wait` still works and
// whichever hands the line over first is the one delivery.
//
// What is still owed lives in throne's database, so a pass after a restart
// goes on where the last one stopped. The rules:
//
// - Target the asking session, never just its address. If it has gone, a
//   unique omp import carrying that session's ask can take the line instead.
//   A shell left behind by an agent would run the line as a command.
// - Only a session throne can name: Claude Code's or omp's (transcript.ts reads
//   both). Each takes input typed while it works: Claude Code queues it and
//   reads it at its next step, omp takes it as a steering message after the
//   tool it is running. A program throne reads no session of (Codex, a shell)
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
// A settlement starts a pass at once. Only when a pull (`throne-ask-wait`,
// get_ask waiting) is waiting for the ask does the push give it a moment to
// take the line first. Each asking session's asks go out on their own, in the
// order they settled, so one held up (a person's draft, a slow machine) holds
// up no other agent's.
//
// A send that fails is tried again; one whose outcome throne cannot know (it
// died mid-send) is typed again after its hold runs out, so in that one case
// the agent may read the same line twice. The line names its ask, which is
// how an agent tells a repeat.
import type { Terminal } from "@throne/protocol"
import { type AgentAsks, type PushableAsk, pushLine } from "./agent-asks.ts"
import { formerSessionLabel } from "@throne/protocol"

export interface AskSession {
  readonly id: string
  readonly imported?: { readonly session: string; readonly asks: ReadonlySet<string> } | undefined
}

export const inherited = (current: AskSession, session: string, id: string): boolean =>
  current.imported?.session === session && current.imported.asks.has(id)

export interface AskDeliveryDeps {
  readonly asks: AgentAsks
  readonly terminals: () => ReadonlyArray<Terminal>
  /** The session a terminal runs now, Claude Code's or omp's (transcript.ts), or undefined when it runs none. */
  readonly session: (address: string) => Promise<AskSession | undefined>
  /** herdr-core's `terminal.send`, unforced: paste and Enter. Throws with `kind: "blocked"` on a dialog. */
  readonly send: (address: string, text: string) => Promise<unknown>
  /** Whether this process is the one that pushes (the runner lease's holder). */
  readonly active?: () => boolean
  readonly now?: () => number
  readonly log?: (line: string) => void
  /** How long the push waits after a settlement while a pull is waiting for that ask, so the pull takes it instead. */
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
 * reading: claude or omp in front, or an agent throne started on omp (which
 * runs under the shell throne starts it in).
 */
const runsAgent = (terminal: Terminal): boolean =>
  terminal.program === "claude" ||
  terminal.program === "omp" ||
  terminal.labels["throne.harness"] === "omp"

/** One terminal's life at an address: a later terminal there is another. */
const place = (terminal: Terminal): string =>
  `${terminal.address}@${terminal.createdMs}:${terminal.program}`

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
  private readonly sessions = new Map<string, { at: number; current: AskSession | undefined }>()
  /** When each owed ask was first seen owed: a waiting pull has `delayMs` from then. */
  private readonly seen = new Map<string, number>()
  /** Sessions whose asks are being pushed now, and those owed another pass when that ends. */
  private readonly busy = new Set<string>()
  private readonly rerun = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private later: { at: number; timer: ReturnType<typeof setTimeout> } | undefined
  private mark = ""

  constructor(private readonly deps: AskDeliveryDeps) {
    this.now = deps.now ?? Date.now
    this.delayMs = deps.delayMs ?? 1500
    this.sendMs = deps.sendMs ?? 120_000
    this.maxAgeMs = deps.maxAgeMs ?? 7 * 86_400_000
    this.sessionMs = deps.sessionMs ?? 300_000
  }

  /** Something settled, or may have: a pass now (kicks that come together make one). */
  kick(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.pass()
    }, 0)
  }

  /** A pass in `ms`, unless one is already due sooner. */
  private kickIn(ms: number): void {
    const at = this.now() + ms
    if (this.later && this.later.at <= at) return
    if (this.later) clearTimeout(this.later.timer)
    this.later = {
      at,
      timer: setTimeout(() => {
        this.later = undefined
        this.kick()
      }, ms),
    }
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

  /**
   * Pushes every ask that can be pushed now. A session whose asks are going
   * out already is left to that push, which starts another pass when it ends.
   */
  async pass(): Promise<void> {
    if (this.deps.active && !this.deps.active()) return
    let owed: PushableAsk[]
    try {
      owed = await this.deps.asks.pushable(this.maxAgeMs)
    } catch {
      return
    }
    const now = this.now()
    const ids = new Set(owed.map((one) => one.ask_id))
    for (const map of [this.waiting, this.looks, this.seen])
      for (const id of map.keys()) if (!ids.has(id)) map.delete(id)
    // Nothing below waits until each chain has marked its session busy, so two
    // passes never take the same session.
    const chains = new Map<string, PushableAsk[]>()
    const deferred = new Set<string>()
    for (const ask of owed) {
      const first = this.seen.get(ask.ask_id) ?? now
      this.seen.set(ask.ask_id, first)
      if (this.busy.has(ask.session)) {
        this.rerun.add(ask.session)
        continue
      }
      // A later ask of a session waits behind an earlier one, so the lines keep their order.
      if (deferred.has(ask.session)) continue
      if ((this.waiting.get(ask.ask_id) ?? 0) > now) {
        deferred.add(ask.session)
        continue
      }
      if (now - first < this.delayMs && this.deps.asks.pulling(ask)) {
        deferred.add(ask.session)
        this.kickIn(first + this.delayMs - now)
        continue
      }
      const chain = chains.get(ask.session)
      if (chain) chain.push(ask)
      else chains.set(ask.session, [ask])
    }
    await Promise.all([...chains].map(([session, asks]) => this.chain(session, asks)))
  }

  /** One session's asks, in the order they settled. */
  private async chain(session: string, asks: ReadonlyArray<PushableAsk>): Promise<void> {
    this.busy.add(session)
    try {
      for (const ask of asks) {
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
        // What follows it from this session waits too, so its lines keep their order.
        break
      }
    } finally {
      this.busy.delete(session)
      if (this.rerun.delete(session)) this.kick()
    }
  }

  private async push(ask: PushableAsk): Promise<Outcome> {
    const target = await this.find(ask)
    if (!target) return "no-terminal"
    const live = this.deps.terminals().find((one) => one.live && place(one) === place(target))
    if (!live || this.deps.active?.() === false) return "no-terminal"
    if (live.status?.state === "blocked") return "blocked"
    // From here the ask is this push's alone: a pull does not hand it out too.
    if (!(await this.deps.asks.hold(ask.ask_id, this.sendMs))) return "held"
    try {
      await this.deps.send(
        target.address,
        pushLine(ask.status, target.labels[formerSessionLabel] === "1"),
      )
    } catch (error) {
      await this.deps.asks.release(ask.ask_id)
      if ((error as { kind?: unknown })?.kind === "blocked") return "blocked"
      this.deps.log?.(
        `ask ${ask.ask_id}: not typed into ${target.address}: ${error instanceof Error ? error.message : String(error)}`,
      )
      return "failed"
    }
    await this.deps.asks.delivered(ask.ask_id, "push")
    this.deps.log?.(`ask ${ask.ask_id}: ${ask.status.state}, typed into ${target.address}`)
    return "sent"
  }

  /** Prefer the original session. Only a unique, verified import may stand in for it. */
  private async find(ask: PushableAsk): Promise<Terminal | undefined> {
    const live = this.deps.terminals().filter((one) => one.live)
    const filed = live.find((one) => one.address === ask.terminal)
    const candidates = live.filter((one) => one !== filed && runsAgent(one))
    if (filed) candidates.unshift(filed)
    let continuation: Terminal | undefined
    let ambiguous = false
    const skipped: Terminal[] = []
    for (const one of candidates) {
      const known = this.sessions.get(place(one))
      const believed = known?.current ? this.sessionMs : startingMs
      if (
        one !== filed &&
        known &&
        known.current?.id !== ask.session &&
        known.current?.imported?.session !== ask.session &&
        this.now() - known.at < believed
      ) {
        skipped.push(one)
        continue
      }
      const current = await this.read(one)
      if (current?.id === ask.session) return one
      if (current && inherited(current, ask.session, ask.ask_id)) {
        if (continuation) ambiguous = true
        continuation = one
      }
    }
    if (!continuation) return undefined
    // Negative cache entries cannot rule out a competing import or a resumed original.
    for (const one of skipped) {
      const current = await this.read(one)
      if (current?.id === ask.session) return one
      if (current && inherited(current, ask.session, ask.ask_id)) ambiguous = true
    }
    if (ambiguous) return undefined
    const current = await this.read(continuation)
    return current && inherited(current, ask.session, ask.ask_id) ? continuation : undefined
  }

  private async read(terminal: Terminal): Promise<AskSession | undefined> {
    const current = await this.deps.session(terminal.address).catch(() => undefined)
    this.sessions.set(place(terminal), { at: this.now(), current })
    return current
  }
}
