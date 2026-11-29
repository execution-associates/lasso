// Done: what the person finished with, both kinds in one place, newest
// first. An agent marked done (lasso keeps its session: "parked" in the code
// and the API) comes back with Resume; a settled ask with Undo while its
// dismissal can be taken back, else through its thread or its agent.
import type { Parked } from "@lasso/protocol"
import { type Ask, closedMs, doneAsk } from "./chat.ts"

export type DoneItem =
  | { readonly kind: "agent"; readonly parked: Parked; readonly ms: number }
  | { readonly kind: "ask"; readonly ask: Ask; readonly ms: number }

/** How far back Done reaches before the person asks for more. */
export const recentMs = 7 * 24 * 60 * 60_000

/** How many recent things a list shows before "Show more". */
export const doneShown = 8

export interface Doneish {
  readonly parked: ReadonlyArray<Parked>
  readonly closedAsks: ReadonlyArray<Ask>
  /** What lasso holds open, a dismissal still inside its undo among them: these win over a closed copy. */
  readonly asks: ReadonlyArray<Ask>
}

/** Everything done, newest first: the agents marked done and the settled asks. */
export const doneItems = (world: Doneish): ReadonlyArray<DoneItem> => {
  const held = new Map(world.asks.map((ask) => [ask.id, ask]))
  const asks = [
    ...world.closedAsks.map((ask) => held.get(ask.id) ?? ask),
    ...world.asks.filter((ask) => !world.closedAsks.some((one) => one.id === ask.id)),
  ].filter(doneAsk)
  return [
    ...world.parked.map((parked): DoneItem => ({ kind: "agent", parked, ms: parked.parkedMs })),
    ...asks.map((ask): DoneItem => ({ kind: "ask", ask, ms: closedMs(ask) })),
  ].toSorted((a, b) => b.ms - a.ms)
}

/**
 * What a Done list shows: the last week's, at most `limit`, or all of it once
 * the person asked; `more` counts what is left out.
 */
export const shownDone = (
  items: ReadonlyArray<DoneItem>,
  now: number,
  all: boolean,
  limit = doneShown,
): { readonly shown: ReadonlyArray<DoneItem>; readonly more: number } => {
  const shown = all ? items : items.filter((one) => now - one.ms <= recentMs).slice(0, limit)
  return { shown, more: items.length - shown.length }
}

/** The key a Done item goes by in lists and menus. */
export const doneKey = (item: DoneItem): string =>
  item.kind === "agent" ? `parked:${item.parked.id}` : `ask:${item.ask.id}`
