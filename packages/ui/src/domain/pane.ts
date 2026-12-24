// An agent's or a bot's page is one pane: the agent on one side and, when
// anything is open beside it, one side area of tabs on the other. A tab is a
// terminal the agent or the person started under it (a shell, a canvas, a page)
// or its Files (the folder's tree, or what changed in it); a page the agent opened
// (open_page); or its Asks, while it has any open. Files is always a tab and
// never closes; Asks is there exactly while asks are open; closing a page's tab
// ends nothing; closing a terminal's ends that terminal.
import { Schema } from "effect"
import { botOf, type Fleetish, idOf, splitHostById, terminalOfBot } from "./fleet.ts"
import type { Terminal } from "@throne/protocol"

/**
 * A view's tab: the agent's Files, which show its folder's tree or what
 * changed in it, or its Asks, the ones it has open.
 */
export type View = "files" | "asks"

/** What the Files tab shows: the folder's tree, or what changed in it (where it is a repository). */
export const FilesView = Schema.Literals(["tree", "changes"])
export type FilesView = typeof FilesView.Type

export const Orientation = Schema.Literals(["beside", "below"])
export type Orientation = typeof Orientation.Type

/** The file a pane's Files show; `seq` tells a new ask from the last. */
export const PaneFile = Schema.Struct({
  seq: Schema.Number,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
})
export type PaneFile = typeof PaneFile.Type

/** A page an agent opened (open_page): an HTML file on a machine, or an https address; and its tab's title. */
export const PanePage = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  title: Schema.String,
  /** When an agent last opened it (ms), for the Library's order. */
  openedAt: Schema.optionalKey(Schema.Number),
})
export type PanePage = typeof PanePage.Type

export const Pane = Schema.Struct({
  /** Where the side area sits, as the person chose. Absent: by the window's width. */
  orientation: Schema.optionalKey(Orientation),
  /** The agent's share of the pane, `paneShare.min` to `.max`. Absent: `paneShare.initial`. */
  size: Schema.optionalKey(Schema.Number),
  /** The side area's tabs in order: `files`, `asks`, `t:<address>` or `p:<id>`. */
  tabs: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The tab shown. Absent or gone: the last. */
  selected: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The file its Files show; absent or null, the tree. */
  file: Schema.optionalKey(Schema.NullOr(PaneFile)),
  /** What its Files show; absent: the tree. */
  filesView: Schema.optionalKey(FilesView),
  /**
   * The side area put away (true) or shown (false), as the person or an agent
   * last chose. Absent: shown while it holds more than its Files.
   */
  hidden: Schema.optionalKey(Schema.Boolean),
  /** The pages the agent opened, by id, each a `p:<id>` tab. */
  pages: Schema.optionalKey(Schema.Record(Schema.String, PanePage)),
  /** This page's only: the side area filling the pane. */
  expanded: Schema.optionalKey(Schema.Literals(["side"])),
  /** This page's only: what a phone shows, the agent or the side area. */
  phone: Schema.optionalKey(Schema.Literals(["agent", "side"])),
  /**
   * This page's only: the tab shown before a new ask brought its Asks forward,
   * shown again once none are open.
   */
  back: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type Pane = typeof Pane.Type

/** A page's pane as throne keeps it (`/api/ui-state`'s panes). */
export const PaneKept = Schema.Struct({
  orientation: Schema.optionalKey(Orientation),
  size: Schema.optionalKey(Schema.Number),
  tabs: Schema.optionalKey(Schema.Array(Schema.String)),
  selected: Schema.optionalKey(Schema.String),
  hidden: Schema.optionalKey(Schema.Boolean),
  pages: Schema.optionalKey(Schema.Record(Schema.String, PanePage)),
  filesView: Schema.optionalKey(FilesView),
  file: Schema.optionalKey(
    Schema.Struct({ path: Schema.String, line: Schema.optionalKey(Schema.Number) }),
  ),
})
export type PaneKept = typeof PaneKept.Type

export const paneShare = { initial: 0.5, min: 0.3, max: 0.8 } as const

export const clampShare = (share: number): number =>
  Math.min(paneShare.max, Math.max(paneShare.min, share))

/** A terminal's tab. */
export const terminalTab = (address: string): string => `t:${address}`

/** The terminal a tab shows, or null for a view's or a page's tab. */
export const addressOf = (tab: string): string | null =>
  tab.startsWith("t:") ? tab.slice(2) : null

/** A page's tab. */
export const pageTab = (id: string): string => `p:${id}`

/** The page a tab shows, by its id, or null. */
export const pageIdOf = (tab: string): string | null => (tab.startsWith("p:") ? tab.slice(2) : null)

export const isView = (tab: string): tab is View => tab === "files" || tab === "asks"

/** A page's key: an agent's id, or `bot:<name>` for a bot (the same across its restarts). */
export const botPage = (name: string): string => `bot:${name}`

export const pageOf = (terminal: Terminal): string => {
  const bot = botOf(terminal)
  return bot === null ? idOf(terminal) : botPage(bot)
}

/** The terminal a page's pane hangs from: the agent, or the bot's while it runs. */
export const hostOf = (world: Fleetish, page: string): Terminal | undefined =>
  page.startsWith("bot:")
    ? terminalOfBot(world.terminals, page.slice(4))
    : splitHostById(world, page)

/** Whether the side area sits beside the agent: as chosen, else from a laptop's width up. */
export const horizontalOf = (pane: Pane | undefined, atLeast1024: boolean): boolean =>
  pane?.orientation === undefined ? atLeast1024 : pane.orientation === "beside"

/**
 * The side area's tabs as drawn: the kept ones whose terminal is still there,
 * whose view this page has and whose page it keeps, then any view or child not
 * yet placed (Asks, one the agent started), in the order they came. Its Files
 * are always among them: first, until the person moves them.
 */
export const tabsOf = (
  kids: ReadonlyArray<string>,
  kept: ReadonlyArray<string> | undefined,
  views: ReadonlyArray<View>,
  pages: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const there = new Set(kids)
  const allowed = new Set<string>([...views, ...pages.map(pageTab)])
  const known = (kept ?? []).filter((tab) => {
    const address = addressOf(tab)
    return address === null ? allowed.has(tab) : there.has(address)
  })
  const placed = new Set(known)
  const all = [
    ...known,
    ...views.filter((view) => view !== "files" && !placed.has(view)),
    ...kids.map(terminalTab).filter((tab) => !placed.has(tab)),
  ]
  return all.includes("files") ? all : ["files", ...all]
}

/** Whether the side area shows (not on a phone): as last chosen, else while it holds more than its Files. */
export const sideOpen = (pane: Pane | undefined, tabs: ReadonlyArray<string>): boolean =>
  pane?.hidden === undefined ? tabs.some((tab) => tab !== "files") : !pane.hidden

/** The children not among the kept tabs: newcomers since the tabs were last set. */
export const newcomersOf = (
  kids: ReadonlyArray<string>,
  kept: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> => {
  const placed = new Set(kept ?? [])
  return kids.map(terminalTab).filter((tab) => !placed.has(tab))
}

/** The tab shown: the selected one while it is a tab, else the last, else none. */
export const selectedOf = (
  tabs: ReadonlyArray<string>,
  selected: string | null | undefined,
): string | null =>
  selected !== null && selected !== undefined && tabs.includes(selected)
    ? selected
    : (tabs.at(-1) ?? null)

/**
 * The tab a pane shows: as `selectedOf`, except that while its Asks were
 * brought forward by an ask and none are open now, the one shown before.
 */
export const shownTab = (
  tabs: ReadonlyArray<string>,
  pane: Pick<Pane, "selected" | "back"> | undefined,
): string | null =>
  selectedOf(tabs, pane?.selected === "asks" && !tabs.includes("asks") ? pane.back : pane?.selected)

/** The tabs with `tab` among them, at the end when it is new. */
export const withTab = (tabs: ReadonlyArray<string>, tab: string): ReadonlyArray<string> =>
  tabs.includes(tab) ? tabs : [...tabs, tab]

/**
 * The tabs without `tab`, and the one shown after: the same when another was
 * shown, else its neighbour (the one after it, or before it at the end).
 */
export const withoutTab = (
  tabs: ReadonlyArray<string>,
  tab: string,
  selected: string | null,
): { readonly tabs: ReadonlyArray<string>; readonly selected: string | null } => {
  const at = tabs.indexOf(tab)
  const rest = tabs.filter((one) => one !== tab)
  if (selected !== tab) return { tabs: rest, selected: selectedOf(rest, selected) }
  return { tabs: rest, selected: rest[Math.min(at, rest.length - 1)] ?? null }
}

/**
 * The tabs with `tab` moved next to `onto`: before it, or after it when
 * `after`. Unchanged when either is not a tab or they are the same.
 */
export const movedTab = (
  tabs: ReadonlyArray<string>,
  tab: string,
  onto: string,
  after: boolean,
): ReadonlyArray<string> => {
  if (tab === onto || !tabs.includes(tab) || !tabs.includes(onto)) return tabs
  const rest = tabs.filter((one) => one !== tab)
  const at = rest.indexOf(onto) + (after ? 1 : 0)
  return [...rest.slice(0, at), tab, ...rest.slice(at)]
}
