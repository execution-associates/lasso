// One agent's asks, for its page: the open ones (answerable there, the same
// cards Now shows) and those settled lately. An address is reused once its
// terminal goes, so an ask is the agent's only when it was asked after the
// terminal started.
import type { Terminal } from "@lasso/protocol"
import { type Ask, closedMs, doneAsk } from "./chat.ts"

/** Clock skew between the terminal's machine and lasso's that an ask's time may show. */
const slackMs = 60_000

export interface AgentAsks {
  /** Open, oldest first: the order the Inbox shows them in. */
  readonly open: ReadonlyArray<Ask>
  /** Settled, newest first. */
  readonly closed: ReadonlyArray<Ask>
}

export const agentAsks = (
  world: { readonly asks: ReadonlyArray<Ask>; readonly closedAsks: ReadonlyArray<Ask> },
  terminal: Pick<Terminal, "address" | "createdMs">,
): AgentAsks => {
  const mine = (ask: Ask) =>
    ask.agent?.address === terminal.address &&
    (Date.parse(ask.created_at) || 0) >= terminal.createdMs - slackMs
  const open = world.asks
    .filter((ask) => ask.state === "open" && mine(ask))
    .toSorted((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  // A dismissal still inside its undo is held open by lasso: its copy there wins.
  const held = new Map(world.asks.map((ask) => [ask.id, ask]))
  const closed = [
    ...world.closedAsks.map((ask) => held.get(ask.id) ?? ask),
    ...world.asks.filter((ask) => !world.closedAsks.some((one) => one.id === ask.id)),
  ]
    .filter((ask) => mine(ask) && doneAsk(ask))
    .toSorted((a, b) => closedMs(b) - closedMs(a))
  return { open, closed }
}
