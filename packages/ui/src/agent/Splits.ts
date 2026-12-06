import { Html } from "@effect/ui/html"
import type { View } from "@effect/ui"
import type { Terminal } from "@lasso/protocol"
import { childrenOf, idOf, starterOf, titleOf } from "../domain/fleet.ts"
import { groupsOf } from "../domain/splitGroups.ts"
import { ago } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, viewOf } from "../model.ts"
import { Screen } from "./Screen.ts"
import { ChatOrLoading } from "./ChatLoading.ts"
import { cx } from "../ui/cx.ts"
import { Icon } from "../icons.ts"

// herdr-core has no layout: a terminal started from inside another is its
// child. The agent's page draws its children as splits beside it: to the
// right where the main area is wide, below where it is not, one pane at a
// time on a phone. The divider drags and takes the arrow keys; where the
// split sits is kept per agent.

/** The agent's share of the split, by default (an even half, beside or below) and at its limits. */
export const splitDefault = 0.5
export const splitDefaultBelow = 0.5
export const splitMin = 0.3
export const splitMax = 0.8

export const clampSplit = (share: number): number => Math.min(splitMax, Math.max(splitMin, share))

const boxes = new Map<string, ReturnType<typeof makeBox>>()
const makeBox = (id: string) => Html.ref(`Splits.box.${id}`, "div")

/** The box a divider divides, measured when a drag starts. */
export const splitBox = (id: string) => {
  const held = boxes.get(id)
  if (held) return held
  const made = makeBox(id)
  boxes.set(id, made)
  return made
}

/** Expand a pane over the split, or restore the split: Lucide's maximize and minimize. */
const ExpandGlyph = (h: Html.H<AppMessage>, expanded: boolean) =>
  Icon(h, expanded ? "restore" : "expand")

/** A pane's 28px strip: deep surface, hairline under it, 12px in from the left; its buttons 24px squares. */
const stripClass =
  "pane-strip flex h-control min-w-0 flex-none items-center gap-2 border-b border-line bg-surface-deep pr-1 pl-3"
const stripTitleClass = "pane-title min-w-0 shrink truncate-1 font-mono text-12 text-strong"
const stripMetaClass = "pane-meta flex-meta truncate-1 text-11 text-muted"
const stripButtonClass =
  "grid size-6 flex-none cursor-pointer place-items-center border border-transparent text-muted hover:border-faint hover:text-accent"

/** A pane's tab: rounded as the theme's controls are, the one showing tinted like a segmented control's. */
const paneTabClass = (on: boolean) =>
  cx(
    "pane-tab flex h-6 max-w-trunc flex-none cursor-pointer items-center truncate-1 rounded-control px-3 font-mono text-12",
    on ? "pane-tab-on bg-here text-strong" : "text-muted hover:bg-hover hover:text-strong",
  )

/** A pane's + : another shell, as a tab of that pane. */
const NewTab = (h: Html.H<AppMessage>, id: string, group: number) =>
  h.button
    .class("pane-new-tab", stripButtonClass, "rounded-control max-md:hidden")
    .attr("type", "button")
    .attr("aria-label", "New tab: another terminal here")
    .attr("title", "New tab: another terminal here")
    .on("click", AppMessage.ClickedSplit({ id, group, as: "tab" }))
    .children(Icon(h, "plus"))

/** A phone's switch item: the selected one tinted like a segmented control's. */
const tabClass = (on: boolean) =>
  cx(
    "flex-none truncate-1 border-r border-line cursor-pointer",
    on ? "rounded-control bg-here text-strong" : "text-muted hover:text-strong",
  )

/**
 * A child's 28px strip: what runs, who started it, expand or restore, and
 * its close. A double click toggles; Esc on it restores. Expanded, it also
 * links back to the agent.
 */
const Strip = (
  h: Html.H<AppMessage>,
  model: AppModel,
  parent: Terminal,
  child: Terminal,
  expanded: boolean,
  /** Whether the children sit beside the agent (else below it). */
  horizontal: boolean,
  /** Its pane among the children's, and whether it is that pane's only terminal (no tab row, so its + is here). */
  group: number,
  alone: boolean,
) => {
  const id = idOf(parent)
  const toggle = AppMessage.ToggledPaneExpand({ id, address: child.address })
  return h.div
    .class(stripClass)
    .on("dblclick", toggle)
    .on("keydown", ({ key }) =>
      key === "Escape" && expanded ? AppMessage.RestoredSplit({ id }) : undefined,
    )
    .children(
      expanded
        ? h.button
            .class(
              "pane-back flex h-6 max-w-2/5 flex-none cursor-pointer items-center gap-1 pr-1 text-12 text-muted hover:text-accent",
            )
            .attr("type", "button")
            .attr("title", "Back to the split")
            .on("click", AppMessage.RestoredSplit({ id }))
            .children(
              h.span.class("chevron-back flex-none").attr("aria-hidden", "true"),
              h.span.class("truncate-1").children(titleOf(parent)),
            )
        : false,
      h.span.class(stripTitleClass).attr("title", titleOf(child)).children(titleOf(child)),
      h.span
        .class(stripMetaClass)
        .children(
          starterOf(child) === "agent" ? "started by the agent" : "started by you",
          h.span.class("sep mx-1").attr("aria-hidden", "true").children("·"),
          `running ${ago(model.now, child.createdMs)}`,
        ),
      !expanded && alone && NewTab(h, id, group),
      // Another terminal in a pane of its own, after this one: beside the agent
      // the panes stack (a tall pane splits top and bottom), below it they sit
      // side by side, as the icon draws. Right-click chooses where the terminals sit.
      !expanded &&
        h.button
          .class("pane-split", stripButtonClass, "max-md:hidden")
          .attr("type", "button")
          .attr("aria-label", `Split: another terminal ${horizontal ? "below" : "beside"} this one`)
          .attr(
            "title",
            `Split: another terminal ${horizontal ? "below" : "beside"} this one · right-click for more`,
          )
          .on("click", AppMessage.ClickedSplit({ id, group, as: "split" }))
          .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: `split:${id}`, x, y }), {
            preventDefault: true,
          })
          .children(Icon(h, horizontal ? "below" : "beside")),
      h.button
        .class("pane-close pane-expand", stripButtonClass, "max-md:hidden")
        .attr("type", "button")
        .attr("aria-label", expanded ? "Restore split" : `Expand ${titleOf(child)}`)
        .attr("aria-pressed", expanded ? "true" : "false")
        .attr("aria-keyshortcuts", "Meta+Shift+Enter Control+Shift+Enter")
        .attr("title", `${expanded ? "Restore split" : "Expand"} (⌘⇧Enter)`)
        .on("click", toggle)
        .children(ExpandGlyph(h, expanded)),
      h.button
        .class("pane-close", stripButtonClass)
        .attr("type", "button")
        .attr("aria-label", `Close ${titleOf(child)}`)
        .on("click", AppMessage.ClosedChild({ address: child.address }))
        .children(Icon(h, "close")),
    )
}

/**
 * A child's pane: its strip over its terminal. Beside the agent the panes
 * stack with a hairline between; under it they sit side by side. While
 * another pane is expanded it stays mounted, hidden.
 */
const Pane = (
  h: Html.H<AppMessage>,
  model: AppModel,
  parent: Terminal,
  child: Terminal,
  expanded: string | null,
  /** The hairline from the pane before it: above when they stack, at the left side by side. */
  divided: "top" | "left" | "none" = "none",
  horizontal = false,
  group = 0,
  alone = true,
) =>
  h.section
    .key(child.address)
    // data-pane: where a child's sidebar row puts the keys (FocusLanding).
    .attr("data-pane", child.address)
    .class(
      "pane flex min-h-0 min-w-0 flex-1 flex-col border-line",
      divided === "top" && "not-first:border-t",
      divided === "left" && "not-first:border-l",
      expanded === child.address && "pane-expanded",
      expanded !== null && expanded !== child.address && "hidden",
    )
    .attr("aria-label", titleOf(child))
    .on("focusin", () => AppMessage.FocusedPane({ address: child.address }))
    .children(
      Strip(h, model, parent, child, expanded === child.address, horizontal, group, alone),
      Screen(h, model, child),
    )

/** Whether the main area is at least 1200px wide: the rail's width decides which viewport query that is. */
export const mainIsWide = (model: AppModel): boolean =>
  model.railOpen ? model.atLeast1440 : model.atLeast1248

/**
 * The agent's terminal and its children. Two children or fewer stack in the
 * second column; more become tabs.
 */
export const AgentWork = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  // What the split's main pane shows; a bot's page passes its own chat or terminal.
  given?: View.Input<AppMessage, never>,
) => {
  const id = idOf(terminal)
  const kids = childrenOf(model.world, terminal.address)
  const chosen = model.splits[id]?.orientation
  // Where the person put them; else beside the agent, below it on a tablet or narrower.
  const horizontal = chosen === undefined ? model.atLeast1024 : chosen === "beside"
  // Below, the agent keeps a little more, so its dialog fits.
  const arrangement = model.splits[id] ?? {
    size: horizontal ? splitDefault : splitDefaultBelow,
    tab: 0,
    pane: 0,
    expanded: null,
  }
  const main =
    given !== undefined
      ? given
      : viewOf(model, terminal) === "chat"
        ? ChatOrLoading(h, model, terminal)
        : Screen(h, model, terminal)
  const workClass = "work relative flex min-h-0 min-w-0 flex-1"
  if (kids.length === 0) {
    return h.div
      .class(workClass)
      .children(h.div.class("work-main flex min-h-0 min-w-0 flex-1").children(main))
  }
  // A phone shows one pane, and a switch between them.
  if (model.narrow) {
    const pane = Math.min(arrangement.pane, kids.length)
    return h.div.class("work work-phone relative flex min-h-0 min-w-0 flex-1 flex-col").children(
      h.nav
        .class("pane-switch flex flex-none overflow-x-auto border-b border-line bg-surface-deep")
        .attr("aria-label", "Terminals")
        .children(
          [titleOf(terminal), ...kids.map(titleOf)].map((label, index) =>
            h.button
              .key(String(index))
              .class(
                "pane-switch-item",
                index === pane && "pane-switch-on",
                tabClass(index === pane),
                "min-h-touch max-w-trunc px-4 text-13",
              )
              .attr("type", "button")
              .attr("aria-pressed", index === pane ? "true" : "false")
              .on("click", AppMessage.PickedPane({ id, pane: index }))
              .children(index === 0 ? "Agent" : label),
          ),
        ),
      pane === 0
        ? h.div.class("work-main flex min-h-0 min-w-0 flex-1").children(main)
        : Pane(h, model, terminal, kids[pane - 1]!, null),
    )
  }
  const groups = groupsOf(
    kids.map((kid) => kid.address),
    arrangement.groups,
    arrangement.tab,
  )
  // A pane expanded over the rest; the others stay mounted, only hidden.
  const expanded =
    kids.some((kid) => kid.address === arrangement.expanded) ||
    arrangement.expanded === terminal.address
      ? (arrangement.expanded ?? null)
      : null
  const parentExpanded = expanded === terminal.address
  const kidExpanded = expanded !== null && !parentExpanded
  const size = Math.round(arrangement.size * 1000) / 10
  const dragging = model.drag?.id === id
  return h.div.class(workClass).children(
    h.div
      .ref(splitBox(id))
      .class(
        "split flex min-h-0 min-w-0",
        horizontal ? "split-row flex-row" : "split-column flex-col",
        // Beside Changes the split keeps at least half the width.
        "flex-1",
        dragging && "split-dragging select-none",
        expanded !== null && "split-expanded",
        parentExpanded && "split-parent-expanded",
      )
      .children(
        h.div
          .class(
            "split-main flex min-h-0 min-w-0 flex-col",
            parentExpanded ? "pane-expanded grow" : "shrink-0 grow-0",
            kidExpanded && "hidden",
          )
          .style({ flexBasis: parentExpanded ? "100%" : `${size}%` })
          .on("focusin", () => AppMessage.FocusedPane({ address: terminal.address }))
          .children(
            // The agent's own strip, as its children have: its expand, or, expanded, the way back.
            h.div
              .class(stripClass, "pane-strip-main")
              .on(
                "dblclick",
                parentExpanded
                  ? AppMessage.RestoredSplit({ id })
                  : AppMessage.ToggledPaneExpand({ id, address: terminal.address }),
              )
              .on("keydown", ({ key }) =>
                key === "Escape" && parentExpanded ? AppMessage.RestoredSplit({ id }) : undefined,
              )
              .children(
                h.span.class(stripTitleClass).children(titleOf(terminal)),
                parentExpanded &&
                  h.span
                    .class(stripMetaClass)
                    .children(
                      `over ${kids.length === 1 ? "its terminal" : `its ${kids.length} terminals`}`,
                    ),
                h.button
                  .class("pane-close pane-expand ml-auto", stripButtonClass, "max-md:hidden")
                  .attr("type", "button")
                  .attr(
                    "aria-label",
                    parentExpanded ? "Restore split" : `Expand ${titleOf(terminal)}`,
                  )
                  .attr("aria-pressed", parentExpanded ? "true" : "false")
                  .attr("aria-keyshortcuts", "Meta+Shift+Enter Control+Shift+Enter")
                  .attr("title", `${parentExpanded ? "Restore split" : "Expand"} (⌘⇧Enter)`)
                  .on(
                    "click",
                    parentExpanded
                      ? AppMessage.RestoredSplit({ id })
                      : AppMessage.ToggledPaneExpand({ id, address: terminal.address }),
                  )
                  .children(ExpandGlyph(h, parentExpanded)),
              ),
            main,
          ),
        // A 1px hairline; its ::before widens the grip to 9px for the pointer.
        h.div
          .class(
            "split-divider relative z-1 flex-none touch-none before:absolute",
            horizontal
              ? "w-px cursor-col-resize before:inset-y-0 before:-inset-x-1"
              : "h-px cursor-row-resize before:inset-x-0 before:-inset-y-1",
            dragging ? "bg-accent" : "bg-line hover:bg-accent focus-visible:bg-accent",
            "focus-visible:outline-none",
            expanded !== null && "hidden",
          )
          .attr("role", "separator")
          .attr("tabindex", "0")
          .attr("aria-label", "Resize the split")
          .attr("aria-orientation", horizontal ? "vertical" : "horizontal")
          .attr("aria-valuemin", String(splitMin * 100))
          .attr("aria-valuemax", String(splitMax * 100))
          .attr("aria-valuenow", String(Math.round(size)))
          .on("pointerdown", () => AppMessage.StartedDrag({ id, horizontal }), {
            capturePointer: true,
          })
          .on("pointermove", ({ x, y }) =>
            dragging ? AppMessage.DraggedSplit({ x, y }) : undefined,
          )
          .on("pointerup", AppMessage.EndedDrag())
          .on("pointercancel", AppMessage.EndedDrag())
          .on(
            "keydown",
            ({ key }) =>
              key === "ArrowLeft" || key === "ArrowUp"
                ? AppMessage.NudgedSplit({ id, by: -0.05 })
                : key === "ArrowRight" || key === "ArrowDown"
                  ? AppMessage.NudgedSplit({ id, by: 0.05 })
                  : key === "Home"
                    ? AppMessage.NudgedSplit({ id, by: -1 })
                    : key === "End"
                      ? AppMessage.NudgedSplit({ id, by: 1 })
                      : undefined,
            { preventDefault: true },
          ),
        h.div
          .class(
            "split-kids flex min-h-0 min-w-0 flex-1 basis-0 bg-stage",
            horizontal ? "flex-col" : "flex-row",
            parentExpanded && "hidden",
          )
          .children(
            // Each group a pane: its tabs over the terminal showing, the panes
            // stacked (beside the agent) or side by side (below it). While one
            // terminal is expanded, the other panes stay mounted, hidden.
            groups.map((group, index) => {
              const shown = expanded !== null && group.kids.includes(expanded) ? expanded : group.on
              const child = kids.find((kid) => kid.address === shown)
              if (!child) return false
              const alone = group.kids.length === 1
              return h.div
                .key(String(index))
                .class(
                  "pane-group flex min-h-0 min-w-0 flex-1 basis-0 flex-col border-line",
                  horizontal ? "not-first:border-t" : "not-first:border-l",
                  kidExpanded && !group.kids.includes(expanded!) && "hidden",
                )
                .children(
                  !alone &&
                    h.div
                      .class(
                        "pane-tabs flex h-control flex-none items-center gap-1 border-b border-line bg-surface-deep px-1",
                        expanded !== null && "hidden",
                      )
                      .children(
                        // The tabs scroll on their own; the + stays put at the right, over nothing.
                        h.div
                          .class(
                            "pane-tablist flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none",
                          )
                          .attr("role", "tablist")
                          .attr("aria-label", "Child terminals")
                          .children(
                            group.kids.flatMap((address) => {
                              const tab = kids.find((kid) => kid.address === address)
                              return tab
                                ? [
                                    h.button
                                      .key(address)
                                      .class(paneTabClass(address === shown))
                                      .attr("type", "button")
                                      .attr("role", "tab")
                                      .attr("aria-selected", address === shown ? "true" : "false")
                                      .on("click", AppMessage.PickedSplitTab({ id, address }))
                                      .on(
                                        "contextmenu",
                                        ({ x, y }) =>
                                          AppMessage.OpenedMenu({
                                            target: `pane-tab:${address}`,
                                            x,
                                            y,
                                          }),
                                        { preventDefault: true },
                                      )
                                      .attr(
                                        "title",
                                        `${titleOf(tab)} · right-click to rename or close`,
                                      )
                                      .children(titleOf(tab)),
                                  ]
                                : []
                            }),
                          ),
                        NewTab(h, id, index),
                      ),
                  Pane(h, model, terminal, child, expanded, "none", horizontal, index, alone),
                )
            }),
          ),
      ),
  )
}
