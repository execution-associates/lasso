import { Html } from "@effect/ui/html"
import { ariaKeys, withKeyInBrackets } from "../domain/shortcuts.ts"
import type { View } from "@effect/ui"
import type { Terminal } from "@throne/protocol"
import {
  addressOf,
  botPage,
  hostOf,
  horizontalOf,
  isView,
  pageIdOf,
  pageOf,
  paneShare,
  shownTab,
  sideOpen,
  tabsOf,
} from "../domain/pane.ts"
import { askOrder, openAsksOf } from "../domain/agentAsks.ts"
import type { Ask } from "../domain/chat.ts"
import { agentById, childrenOf, machineOf, starterOf, titleOf } from "../domain/fleet.ts"
import { FilesFace } from "../files/FilesFace.ts"
import { Icon, type IconName } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, shownWorld } from "../model.ts"
import { AskCard } from "../now/Cards.ts"
import { Badge } from "../ui/Badge.ts"
import { cx } from "../ui/cx.ts"
import { ShareDialog, ShareHost } from "../share/ShareDialog.ts"
import { PageView } from "./PageView.ts"
import { Screen } from "./Screen.ts"
import { Segmented } from "../ui/Segmented.ts"

// An agent's or a bot's page is one pane. herdr-core has no layout: a terminal
// started from inside another is its child, and the page draws the agent's
// children as tabs of one side area beside it or below it, with its Files (its
// folder's tree, or what changed in it), the pages it opened and, while it has
// any open, its Asks among them. Beside from a laptop's width up, below under it,
// until the person turns it; one view at a time on a phone. The divider drags
// and takes the arrow keys, and the tabs drag along their bar to reorder. The
// header's pane button puts the side area away and shows it again. What the
// person arranges is kept by throne, per page.

const boxes = new Map<string, ReturnType<typeof makeBox>>()
const makeBox = (page: string) => Html.ref(`Pane.box.${page}`, "div")

/** The box a divider divides, measured when a drag starts. */
export const splitBox = (page: string) => {
  const held = boxes.get(page)
  if (held) return held
  const made = makeBox(page)
  boxes.set(page, made)
  return made
}

export interface PaneOptions<R = never> {
  /** The page's key: an agent's id, or `bot:<name>`. */
  readonly page: string
  /** The terminal its children hang from; none while a bot is stopped. */
  readonly host: Terminal | undefined
  /** What the agent's side is called on a phone's switch. */
  readonly mainLabel: string
  /** The agent's side: its chat or its terminal. */
  readonly main: View.Input<AppMessage, R>
  /** Where its Files are rooted, on which machine; null while throne does not know the folder. */
  readonly files: { readonly host: string | null; readonly root: string } | null
  /** What changed in its folder, a view of its Files, where the folder is a repository. */
  readonly changes?: () => View.Input<AppMessage, never>
  /** How many files changed, for its Files' Changes switch. */
  readonly changed?: number
}

/** Whether a page's Files can show what changed: an agent's, where its folder is a repository. */
export const paneHasChanges = (
  model: AppModel,
  page: string,
  host: Terminal | undefined,
): boolean =>
  !page.startsWith("bot:") &&
  !(host !== undefined && model.world.changes[host.address]?.repository === false)

/**
 * The asks a page's agent or bot has open, a plan first, then oldest first, as the screen shows
 * them (one answered here is gone at once): what its Asks tab holds and what
 * the Inbox's door counts as this one's.
 */
export const paneAsks = (model: AppModel, page: string): ReadonlyArray<Ask> => {
  const shown = shownWorld(model)
  if (page.startsWith("bot:")) {
    // Its chat's asks, and those its session asked from its terminal (ask_user, a hook's dialog).
    const name = page.slice(4)
    const terminal = hostOf(model.world, page)
    return [
      ...shown.asks.filter(
        (ask) => ask.state === "open" && ask.agent === undefined && ask.bot === name,
      ),
      ...(terminal ? openAsksOf(shown.asks, terminal) : []),
    ].toSorted(askOrder)
  }
  const terminal = agentById(model.world, page)
  return terminal ? openAsksOf(shown.asks, terminal) : []
}

/** The page whose Asks tab holds an ask: its asker's own, an agent's or a bot's. */
export const askPage = (model: AppModel, ask: Ask): string | undefined => {
  if (ask.agent === undefined) return botPage(ask.bot)
  const terminal = model.world.terminals.find(
    (one) => one.live && one.address === ask.agent?.address,
  )
  if (terminal === undefined) return undefined
  const page = pageOf(terminal)
  return paneAsks(model, page).some((one) => one.id === ask.id) ? page : undefined
}

/** Whether a page's side area is on screen: shown (a phone: picked). */
export const paneShown = (model: AppModel, page: string): boolean => {
  const pane = model.panes[page]
  return model.narrow ? pane?.phone === "side" : sideOpen(pane, paneTabs(model, page))
}

/** Whether a page's side area is on screen with its Asks tab shown: its chat then leaves them out. */
export const paneShowsAsks = (model: AppModel, page: string): boolean =>
  paneShown(model, page) && shownTab(paneTabs(model, page), model.panes[page]) === "asks"

/**
 * The terminal whose asks the page on screen shows in its Asks tab, for its
 * session to know (asksViewed.ts): an agent's, or the one a bot runs in.
 */
export const asksOnScreen = (model: AppModel, page: string | undefined): string | undefined =>
  page !== undefined && model.visible && paneShowsAsks(model, page)
    ? (page.startsWith("bot:") ? hostOf(model.world, page) : agentById(model.world, page))?.address
    : undefined

/** A page's views: its Files, and its Asks while it has any open. */
const viewsOf = (model: AppModel, page: string) =>
  paneAsks(model, page).length > 0 ? (["files", "asks"] as const) : (["files"] as const)

/** A page's side-area tabs as drawn. */
export const paneTabs = (model: AppModel, page: string): ReadonlyArray<string> => {
  const host = hostOf(model.world, page)
  const kids = host === undefined ? [] : childrenOf(model.world, host.address)
  const pane = model.panes[page]
  return tabsOf(
    kids.map((kid) => kid.address),
    pane?.tabs,
    viewsOf(model, page),
    Object.keys(pane?.pages ?? {}),
  )
}

/** A view tab's name; neither closes from its tab. */
const viewLabel = (tab: string) => (tab === "asks" ? "Asks" : "Files")

/** A tab bar's buttons: 24px squares. */
const barButtonClass =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-control border border-transparent text-muted hover:border-faint hover:text-accent"

/** A tab: rounded as the theme's controls are, the one showing tinted like a segmented control's. */
const tabClass = (on: boolean) =>
  cx(
    "pane-tab group flex h-6 max-w-trunc flex-none items-center gap-1 rounded-control pl-2 pr-1 text-12",
    on ? "pane-tab-on bg-here text-strong" : "text-muted hover:bg-hover hover:text-strong",
  )

/** A phone's switch item: the shown one tinted like a segmented control's. */
const switchClass = (on: boolean) =>
  cx(
    "pane-switch-item flex min-h-switch flex-none items-stretch border-r border-line text-13",
    on ? "pane-switch-on rounded-control bg-here text-strong" : "text-muted hover:text-strong",
  )

/**
 * One item of a phone's switch: the agent's side or a tab. The tab shown
 * carries its ×, where it has one (its Files and Asks never close), as the
 * side area's tab bar gives each tab.
 */
const SwitchItem = (
  h: Html.H<AppMessage>,
  o: {
    readonly key: string
    readonly label: string
    readonly on: boolean
    readonly pick: AppMessage
    /** A count beside its label (its Asks'). */
    readonly count?: number
    /** What its × sends and says; absent, it has none. */
    readonly close?: { readonly message: AppMessage; readonly title: string }
  },
) => {
  const closes = o.on && o.close !== undefined
  return h.div
    .key(o.key)
    .class(switchClass(o.on))
    .children(
      h.button
        .class("flex max-w-trunc cursor-pointer items-center gap-1 pl-4", closes ? "pr-1" : "pr-4")
        .attr("type", "button")
        .attr("aria-pressed", o.on ? "true" : "false")
        .on("click", o.pick)
        .children(
          h.span.class("truncate-1").children(o.label),
          o.count !== undefined && Badge(h, String(o.count), "accent", "pane-asks-count"),
        ),
      closes &&
        h.button
          .class(
            "pane-switch-close grid flex-none cursor-pointer place-items-center px-3 text-muted hover:text-accent",
          )
          .attr("type", "button")
          .attr("aria-label", `Close ${o.label}`)
          .attr("title", o.close!.title)
          .on("click", o.close!.message)
          .children(Icon(h, "close")),
    )
}

/**
 * The page's pane: the agent, and its side area when anything is open there.
 * The agent's side is always drawn in the same place, so opening the first tab
 * or closing the last never draws it again (a chat's scroll, a terminal's screen).
 */
export const PaneWork = <R = never>(h: Html.H<AppMessage>, model: AppModel, o: PaneOptions<R>) => {
  const { page } = o
  const pane = model.panes[page]
  const kids = o.host === undefined ? [] : childrenOf(model.world, o.host.address)
  const pages = pane?.pages ?? {}
  const asks = paneAsks(model, page)
  const tabs = tabsOf(
    kids.map((kid) => kid.address),
    pane?.tabs,
    viewsOf(model, page),
    Object.keys(pages),
  )
  const filesView = o.changes !== undefined ? (pane?.filesView ?? "tree") : "tree"
  const selected = shownTab(tabs, pane)
  const selectedPage = selected && pageIdOf(selected)
  const opened = selectedPage ? pages[selectedPage] : undefined
  const share = () =>
    selectedPage && opened
      ? ShareDialog(h, {
          key: JSON.stringify([page, selectedPage]),
          onEmit: { Closed: () => undefined },
          props: {
            mode: "trigger",
            phone: model.narrow,
            page,
            id: selectedPage,
            title: opened.title,
            address: opened.url !== undefined,
          },
        })
      : false
  const phone = model.narrow
  const horizontal = !phone && horizontalOf(pane, model.atLeast1024)
  // On a phone one side shows: the agent until a tab is picked. Put away, the agent alone.
  const sideShown = phone ? pane?.phone === "side" : sideOpen(pane, tabs)
  const expanded = sideShown && !phone ? (pane?.expanded ?? null) : null
  const mainShown = !sideShown || (phone ? pane?.phone !== "side" : expanded !== "side")
  const both = sideShown && mainShown
  const size = Math.round((pane?.size ?? paneShare.initial) * 1000) / 10
  const dragging = model.drag?.id === page
  const kidOf = (tab: string) => kids.find((kid) => kid.address === addressOf(tab))
  const labelOf = (tab: string) => {
    const kid = kidOf(tab)
    const id = pageIdOf(tab)
    return kid ? titleOf(kid) : id !== null ? (pages[id]?.title ?? "Page") : viewLabel(tab)
  }
  return h.div
    .key(`pane-${page}`)
    .class("work relative flex min-h-0 min-w-0 flex-1 flex-col")
    .children(
      ShareHost(h, { key: page, props: { page } }),
      phone &&
        h.nav
          .class("pane-switch flex flex-none border-b border-line bg-surface-deep")
          .attr("aria-label", "Agent and its tabs")
          .children(
            // The tabs scroll on their own; + stays put at the right.
            h.div
              .class("pane-switch-tabs flex min-w-0 flex-1 overflow-x-auto scrollbar-none")
              .children(
                SwitchItem(h, {
                  key: "main",
                  label: o.mainLabel,
                  on: !sideShown,
                  pick: AppMessage.PickedPaneTab({ page, tab: null }),
                }),
                ...tabs.map((tab) => {
                  const label = labelOf(tab)
                  return SwitchItem(h, {
                    key: tab,
                    label,
                    on: sideShown && tab === selected,
                    pick: AppMessage.PickedPaneTab({ page, tab }),
                    ...(tab === "asks" ? { count: asks.length } : {}),
                    ...(!isView(tab)
                      ? {
                          close: {
                            message: AppMessage.ClosedPaneTab({ page, tab }),
                            title: kidOf(tab)
                              ? `Close ${label}: ends its terminal`
                              : `Close ${label}`,
                          },
                        }
                      : {}),
                  })
                }),
              ),
            sideShown && share(),
            // Another shell under the agent, as the side area's + starts one.
            o.host !== undefined &&
              h.button
                .key("add")
                .class(
                  "pane-switch-add grid min-h-switch flex-none px-4 cursor-pointer place-items-center border-l border-line text-muted hover:text-accent",
                )
                .attr("type", "button")
                .attr("aria-label", "New terminal")
                .attr("title", "New terminal")
                .on("click", AppMessage.ClickedNewTerminal({ page }))
                .children(Icon(h, "plus")),
          ),
      h.div
        .ref(splitBox(page))
        .class(
          "split flex min-h-0 min-w-0 flex-1",
          horizontal ? "split-row flex-row" : "split-column flex-col",
          dragging && "split-dragging select-none",
          expanded !== null && "split-expanded",
        )
        .children(
          h.div
            .key("main")
            .class(
              "split-main relative flex min-h-0 min-w-0 flex-1 flex-col",
              both && "grow-0",
              !mainShown && "hidden",
            )
            .style({ flexBasis: both ? `${size}%` : "auto" })
            .on("focusin", () =>
              o.host ? AppMessage.FocusedPane({ address: o.host.address }) : undefined,
            )
            .children(o.main),
          both && Divider(h, page, horizontal, size, dragging),
          h.section
            .key("side")
            .class(
              "pane-side flex min-h-0 min-w-0 flex-col bg-stage",
              "flex-1 basis-0",
              both && (horizontal ? "min-w-side" : "min-h-side"),
              !sideShown && "hidden",
            )
            .attr("aria-label", "Tabs")
            .children(
              !phone &&
                sideShown &&
                TabBar(h, {
                  share,
                  page,
                  tabs,
                  selected,
                  labelOf,
                  kidOf,
                  asks: asks.length,
                  horizontal,
                  expanded,
                  canAdd: o.host !== undefined,
                  drop: model.tabDrop?.page === page ? model.tabDrop : null,
                }),
              h.div
                .class("pane-body relative flex min-h-0 min-w-0 flex-1 flex-col")
                .attr("role", "tabpanel")
                .children(
                  // Each terminal stays drawn while another tab shows, hidden, so its screen is kept.
                  ...kids.map((kid) =>
                    h.section
                      .key(kid.address)
                      // data-pane: where a child's rail row puts the keys (FocusLanding).
                      .attr("data-pane", kid.address)
                      .class(
                        "pane flex min-h-0 min-w-0 flex-1 flex-col",
                        selected !== `t:${kid.address}` && "hidden",
                      )
                      .attr("aria-label", titleOf(kid))
                      .on("focusin", () => AppMessage.FocusedPane({ address: kid.address }))
                      .children(Screen(h, model, kid)),
                  ),
                  // Each page stays drawn while another tab shows, so it is not loaded again.
                  ...tabs.flatMap((tab) => {
                    const id = pageIdOf(tab)
                    return id === null || pages[id] === undefined
                      ? []
                      : [
                          h.section
                            .key(tab)
                            .class(
                              "pane-page flex min-h-0 min-w-0 flex-1 flex-col",
                              selected !== tab && "hidden",
                            )
                            .attr("aria-label", pages[id]!.title)
                            .children(PageView(h, page, id, pages[id]!)),
                        ]
                  }),
                  // Its Asks, answerable here as in the Inbox; the tab goes once none are open.
                  tabs.includes("asks") &&
                    h.div
                      .key("asks")
                      .class(
                        "pane-asks flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2",
                        selected !== "asks" && "hidden",
                      )
                      .attr("aria-label", "Asks")
                      .children(
                        ...asks.map((ask) =>
                          h.div
                            .key(`ask-${ask.id}`)
                            .class("pane-ask")
                            .attr("data-pane-ask", ask.id)
                            .children(AskCard(h, model, ask, false)),
                        ),
                      ),
                  // Files stay drawn while their tab is open, so what they hold is kept;
                  // where the folder is a repository, a switch shows what changed instead.
                  tabs.includes("files") &&
                    h.div
                      .key("files")
                      .class(
                        "pane-files flex min-h-0 min-w-0 flex-1 flex-col",
                        selected !== "files" && "hidden",
                      )
                      .children(
                        o.changes !== undefined &&
                          h.div
                            .class(
                              "pane-files-switch flex flex-none items-center border-b border-line px-1 py-1",
                            )
                            .children(
                              Segmented(h, {
                                label: "Show",
                                hook: "files-view",
                                items: [
                                  {
                                    label: "Files",
                                    on: filesView === "tree",
                                    message: AppMessage.PickedFilesView({ page, view: "tree" }),
                                  },
                                  {
                                    label: "Changes",
                                    on: filesView === "changes",
                                    message: AppMessage.PickedFilesView({
                                      page,
                                      view: "changes",
                                    }),
                                    ...(o.changed !== undefined ? { count: o.changed } : {}),
                                  },
                                ],
                              }),
                            ),
                        filesView === "changes" &&
                          o.changes !== undefined &&
                          h.div
                            .key("changes")
                            .class(
                              "pane-changes flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto",
                            )
                            .children(o.changes()),
                        o.files === null
                          ? filesView === "tree" &&
                              h.p
                                .class("px-3 py-2 text-13 text-muted")
                                .children("Throne does not know its folder yet.")
                          : h.div
                              .key("tree")
                              .class(
                                "pane-tree flex min-h-0 min-w-0 flex-1 flex-col",
                                filesView === "changes" && "hidden",
                              )
                              .children(
                                FilesFace(h, {
                                  key: `files-${page}`,
                                  props: {
                                    host: o.files.host,
                                    root: o.files.root,
                                    request: pane?.file ?? null,
                                  },
                                  onEmit: {
                                    OpenedImage: ({ src }) => AppMessage.OpenedChatImage({ src }),
                                    Showed: ({ path }) => AppMessage.ShowedPaneFile({ page, path }),
                                  },
                                }),
                              ),
                      ),
                ),
            ),
        ),
    )
}

/** The divider between the agent and its side area: a 1px hairline, its ::before a 9px grip. */
const Divider = (
  h: Html.H<AppMessage>,
  page: string,
  horizontal: boolean,
  size: number,
  dragging: boolean,
) =>
  h.div
    .key("divider")
    .class(
      "split-divider relative z-1 flex-none touch-none before:absolute",
      horizontal
        ? "w-px cursor-col-resize before:inset-y-0 before:-inset-x-1"
        : "h-px cursor-row-resize before:inset-x-0 before:-inset-y-1",
      dragging ? "bg-accent" : "bg-line hover:bg-accent focus-visible:bg-accent",
      "focus-visible:outline-none",
    )
    .attr("role", "separator")
    .attr("tabindex", "0")
    .attr("aria-label", "Resize the pane")
    .attr("aria-orientation", horizontal ? "vertical" : "horizontal")
    .attr("aria-valuemin", String(paneShare.min * 100))
    .attr("aria-valuemax", String(paneShare.max * 100))
    .attr("aria-valuenow", String(Math.round(size)))
    .attr("title", "Drag to resize · double-click to reset")
    .on("pointerdown", () => AppMessage.StartedDrag({ id: page, horizontal }), {
      capturePointer: true,
    })
    .on("pointermove", ({ x, y }) => (dragging ? AppMessage.DraggedSplit({ x, y }) : undefined))
    .on("pointerup", AppMessage.EndedDrag())
    .on("pointercancel", AppMessage.EndedDrag())
    .on("dblclick", AppMessage.ResetPaneSize({ page }))
    .on(
      "keydown",
      ({ key }) =>
        key === "ArrowLeft" || key === "ArrowUp"
          ? AppMessage.NudgedSplit({ id: page, by: -0.05 })
          : key === "ArrowRight" || key === "ArrowDown"
            ? AppMessage.NudgedSplit({ id: page, by: 0.05 })
            : key === "Home"
              ? AppMessage.NudgedSplit({ id: page, by: -1 })
              : key === "End"
                ? AppMessage.NudgedSplit({ id: page, by: 1 })
                : undefined,
      { preventDefault: true },
    )

/** What a dragged tab carries: its page and itself, so a drop on another page's bar is refused. */
const tabType = "application/x-throne-pane-tab"

/**
 * The side area's 28px bar: its tabs (each with its ×, dragged along the bar
 * to reorder), then + for another terminal or a view, the turn (beside or
 * below), and the tabs expanded. Esc restores.
 */
const TabBar = (
  h: Html.H<AppMessage>,
  o: {
    readonly page: string
    readonly share: () => View.Input<AppMessage, never>
    readonly tabs: ReadonlyArray<string>
    readonly selected: string | null
    readonly labelOf: (tab: string) => string
    readonly kidOf: (tab: string) => Terminal | undefined
    /** How many asks its Asks tab holds. */
    readonly asks: number
    readonly horizontal: boolean
    readonly expanded: "side" | null
    /** Whether a new terminal can start here (a stopped bot has none to hang from). */
    readonly canAdd: boolean
    /** Where a dragged tab would land on this bar. */
    readonly drop: { readonly onto: string; readonly after: boolean } | null
  },
) => {
  const { page, tabs, selected, labelOf, kidOf, asks, horizontal, expanded, canAdd, drop } = o
  return h.div
    .class(
      "pane-tabs flex h-control flex-none items-center gap-1 border-b border-line bg-surface-deep px-1",
    )
    .on("keydown", ({ key }) =>
      key === "Escape" && expanded !== null ? AppMessage.RestoredPane({ page }) : undefined,
    )
    .on("dblclick", AppMessage.ToggledPaneExpand({ page }))
    .children(
      // The tabs scroll on their own; the bar's buttons stay put at the right.
      h.div
        .class("pane-tablist flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none")
        .attr("role", "tablist")
        .attr("aria-label", "Tabs")
        .children(
          tabs.map((tab) => {
            const on = tab === selected
            const kid = kidOf(tab)
            const label = labelOf(tab)
            const opened = pageIdOf(tab) !== null
            const isAsks = tab === "asks"
            const icon: IconName = kid
              ? "prompt"
              : opened
                ? "artifact"
                : isAsks
                  ? "inbox"
                  : "folder"
            const title = kid
              ? `${label} · ${starterOf(kid) === "agent" ? "started by the agent" : "started by you"} · drag to move · right-click to rename or close`
              : opened
                ? `${label} · a page the agent opened · drag to move`
                : isAsks
                  ? `${asks} open ${asks === 1 ? "ask" : "asks"} · drag to move`
                  : `${label} · drag to move`
            const marked = drop?.onto === tab ? (drop.after ? "after" : "before") : null
            return h.div
              .key(tab)
              .class(
                tabClass(on),
                "relative",
                // Where the dragged tab would land: a 2px accent bar on that edge.
                marked !== null &&
                  "before:absolute before:inset-y-1 before:border-l-2 before:border-accent",
                marked === "before" && "before:-left-1",
                marked === "after" && "before:-right-1",
              )
              .attr("data-tab", tab)
              .draggable({ [tabType]: `${page}\n${tab}` }, { effectAllowed: "move" })
              .on("dragend", AppMessage.EndedPaneTabDrag())
              .dropTarget({ accepts: [tabType], dropEffect: "move" })
              .on("dragover", ({ x, width }) =>
                AppMessage.DraggedPaneTab({ page, onto: tab, after: x > width / 2 }),
              )
              .on("dragleave", AppMessage.LeftPaneTab({ page, onto: tab }))
              .on("drop", ({ data, x, width }) => {
                const [from, moved] = (data[tabType] ?? "").split("\n")
                return from === page && moved !== undefined && moved !== ""
                  ? AppMessage.DroppedPaneTab({ page, tab: moved, onto: tab, after: x > width / 2 })
                  : AppMessage.EndedPaneTabDrag()
              })
              .children(
                h.button
                  .class("flex min-w-0 cursor-pointer items-center gap-1")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", on ? "true" : "false")
                  .attr("title", title)
                  .on("click", AppMessage.PickedPaneTab({ page, tab }))
                  .on(
                    "contextmenu",
                    ({ x, y }) =>
                      kid
                        ? AppMessage.OpenedMenu({ target: `pane-tab:${kid.address}`, x, y })
                        : undefined,
                    { preventDefault: kid !== undefined },
                  )
                  .children(
                    Icon(h, icon),
                    h.span.class("truncate-1").children(label),
                    isAsks && Badge(h, String(asks), "accent", "pane-asks-count"),
                  ),
                // Its Files are always there, its Asks while any are open: no ×.
                !isView(tab) &&
                  h.button
                    .class(
                      "pane-tab-close grid size-4 flex-none cursor-pointer place-items-center text-muted hover:text-accent",
                      !on && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    )
                    .attr("type", "button")
                    .attr("aria-label", `Close ${label}`)
                    .attr("title", kid ? `Close ${label}: ends its terminal` : `Close ${label}`)
                    .on("click", AppMessage.ClosedPaneTab({ page, tab }))
                    .children(Icon(h, "close")),
              )
          }),
        ),
      o.share(),
      canAdd &&
        h.button
          .class("pane-add", barButtonClass)
          .attr("type", "button")
          .attr("aria-label", "New terminal")
          .attr("aria-keyshortcuts", ariaKeys("pane-terminal"))
          .attr("title", withKeyInBrackets("New terminal", "pane-terminal"))
          .on("click", AppMessage.ClickedNewTerminal({ page }))
          .children(Icon(h, "plus")),
      h.button
        .class("pane-turn", barButtonClass)
        .attr("type", "button")
        .attr("aria-label", horizontal ? "Put the tabs below" : "Put the tabs beside")
        .attr("aria-keyshortcuts", ariaKeys("turn-tabs"))
        .attr(
          "title",
          withKeyInBrackets(horizontal ? "Put the tabs below" : "Put the tabs beside", "turn-tabs"),
        )
        .on("click", AppMessage.TurnedPane({ page, orientation: horizontal ? "below" : "beside" }))
        .children(Icon(h, horizontal ? "below" : "beside")),
      h.button
        .class("pane-expand", barButtonClass)
        .attr("type", "button")
        .attr("aria-label", expanded === "side" ? "Restore the pane" : "Expand the tabs")
        .attr("aria-pressed", expanded === "side" ? "true" : "false")
        .attr("aria-keyshortcuts", ariaKeys("expand"))
        .attr(
          "title",
          withKeyInBrackets(expanded === "side" ? "Restore the pane" : "Expand the tabs", "expand"),
        )
        .on(
          "click",
          expanded === "side"
            ? AppMessage.RestoredPane({ page })
            : AppMessage.ToggledPaneExpand({ page }),
        )
        .children(Icon(h, expanded === "side" ? "restore" : "expand")),
    )
}

/** Where a page's Files are rooted: the folder of its pane last focused (a child's own), on its machine. */
export const filesRoot = (
  model: AppModel,
  host: Terminal,
): { readonly host: string | null; readonly root: string } | null => {
  const focused = model.focusedPane
  const kid =
    focused !== null && focused !== host.address
      ? childrenOf(model.world, host.address).find((one) => one.address === focused)
      : undefined
  const at = kid ?? host
  return at.cwd === null || at.cwd === undefined || at.cwd === ""
    ? null
    : { host: machineOf(at.address), root: at.cwd }
}
