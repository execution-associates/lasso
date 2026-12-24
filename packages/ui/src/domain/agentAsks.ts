// One agent's asks, for its page: the open ones (answerable there, the same
// cards Now shows) and those settled lately. An address is reused once its
// terminal goes, so an ask is the agent's only when it was asked after the
// terminal started.
import { groupLeads, type Terminal } from "@throne/protocol"
import { type Ask, closedMs, doneAsk } from "./chat.ts"

/** Clock skew between the terminal's machine and throne's that an ask's time may show. */
const slackMs = 60_000

export interface AgentAsks {
  /** Open, a plan first, then oldest first. */
  readonly open: ReadonlyArray<Ask>
  /** Settled, newest first. */
  readonly closed: ReadonlyArray<Ask>
}

/** Whether an ask is this terminal's: asked from its address since it started. */
const askedBy = (ask: Ask, terminal: Pick<Terminal, "address" | "createdMs">) =>
  ask.agent?.address === terminal.address &&
  (Date.parse(ask.created_at) || 0) >= terminal.createdMs - slackMs

/** Both harnesses mirror native plan reviews as document-width hook asks. */
export const isPlanAsk = (ask: Pick<Ask, "question" | "agent">): boolean =>
  ask.agent?.source === "hook" &&
  (ask.question === "Approve Claude's plan?" || ask.question === "Approve omp's plan?")

/**
 * A plan ask with the whole plan, when the mod had to cut it (it keeps 7600
 * characters and marks the cut with a line of "…") and the chat holds it whole.
 */
export const withWholePlan = (ask: Ask, plan: string | undefined): Ask => {
  const cut = ask.why?.indexOf("\n…\n\n") ?? -1
  return plan === undefined || ask.why === undefined || cut < 0
    ? ask
    : { ...ask, why: `${plan.trim()}${ask.why.slice(cut + 2)}` }
}

/**
 * The order an agent's open asks show in: a plan first, since the agent can do
 * nothing until it is answered, then oldest first.
 */
export const askOrder = (a: Ask, b: Ask): number =>
  Number(isPlanAsk(b)) - Number(isPlanAsk(a)) || Date.parse(a.created_at) - Date.parse(b.created_at)

/**
 * A terminal's open asks, a plan first, then oldest first: `agentAsks(...).open`
 * without the settled ones. A dialog of several questions is one of them, its
 * first question standing for the rest (its card draws them all).
 */
export const openAsksOf = (
  asks: ReadonlyArray<Ask>,
  terminal: Pick<Terminal, "address" | "createdMs">,
): ReadonlyArray<Ask> =>
  groupLeads(asks.filter((ask) => ask.state === "open" && askedBy(ask, terminal))).toSorted(
    askOrder,
  )

export const agentAsks = (
  world: { readonly asks: ReadonlyArray<Ask>; readonly closedAsks: ReadonlyArray<Ask> },
  terminal: Pick<Terminal, "address" | "createdMs">,
): AgentAsks => {
  const mine = (ask: Ask) => askedBy(ask, terminal)
  const open = openAsksOf(world.asks, terminal)
  // A dismissal still inside its undo is held open by throne: its copy there wins.
  const held = new Map(world.asks.map((ask) => [ask.id, ask]))
  const closed = [
    ...world.closedAsks.map((ask) => held.get(ask.id) ?? ask),
    ...world.asks.filter((ask) => !world.closedAsks.some((one) => one.id === ask.id)),
  ]
    .filter((ask) => mine(ask) && doneAsk(ask))
    .toSorted((a, b) => closedMs(b) - closedMs(a))
  return { open, closed }
}

/**
 * One line throne typed into an agent's terminal when its ask was settled
 * (agent-asks.ts `pushLine`): `[throne inbox] <id> answered <choice> <text>`,
 * `choice` `-` for the person's own words, or `<id> dismissed` / `expired`.
 */
export interface InboxLine {
  readonly id: string
  readonly state: "answered" | "dismissed" | "expired"
  /** The option picked; absent for the person's own words. */
  readonly choice: string | undefined
  /** The option's label, or the person's own words. */
  readonly text: string
}

const inboxPattern =
  /^\[(?:throne|lasso) inbox\]\s+(\S+)\s+(?:(dismissed|expired)|answered\s+(\S+)(?:\s+(.*))?)$/ // former-name

/**
 * A prompt that is only throne's Inbox lines, as those lines: queued while the
 * agent worked, several arrive as one message. Anything else in it, and it is
 * the person's own prompt: undefined.
 */
export const inboxLines = (text: string): ReadonlyArray<InboxLine> | undefined => {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
  if (lines.length === 0) return undefined
  const parsed: Array<InboxLine> = []
  for (const line of lines) {
    const match = inboxPattern.exec(line)
    if (!match) return undefined
    const [, id = "", settled, choice, words = ""] = match
    parsed.push(
      settled === "dismissed" || settled === "expired"
        ? { id, state: settled, choice: undefined, text: "" }
        : {
            id,
            state: "answered",
            choice: choice === "-" ? undefined : choice,
            text: words.trim(),
          },
    )
  }
  return parsed
}

/** An Inbox line as the chat says it: "Answered: Ship it", "Replied: merge it", "Dismissed". */
export const inboxSummary = (line: InboxLine): string =>
  line.state === "dismissed"
    ? "Dismissed"
    : line.state === "expired"
      ? "Expired unanswered"
      : `${line.choice === undefined ? "Replied" : "Answered"}: ${line.text || line.choice}`
