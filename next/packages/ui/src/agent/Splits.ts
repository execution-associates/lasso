import { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import { childrenOf, idOf, starterOf, titleOf } from "../domain/fleet.ts"
import { ago } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { activeTheme, type AppModel, viewOf } from "../model.ts"
import { ChatView } from "./Chat.ts"
import { xtermTheme } from "../domain/themes.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"

// herdr-core has no layout: a terminal started from inside another is its
// child. The agent's page draws its children as splits beside it: to the
// right where the main area is wide, below where it is not, one pane at a
// time on a phone. The divider drags and takes the arrow keys; where the
// split sits is kept per agent.

/**
 * A terminal on the page: xterm over its attach stream, taken over at this
 * pane's size. Keyed by address, so a pane that moves keeps its terminal.
 */
export const Screen = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  h.div.class("term").children(
    TerminalPane(h, {
      key: terminal.address,
      props: {
        address: terminal.address,
        watching: false,
        cols: 0,
        rows: 0,
        painting: xtermTheme(activeTheme(model)),
      },
    }),
  )

/** The agent's share of the split, by default and at its limits. */
export const splitDefault = 0.58
export const splitDefaultBelow = 0.66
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

/** The square that expands a pane, or the two that restore the split: drawn, not typed. */
const ExpandGlyph = (h: Html.H<AppMessage>, expanded: boolean) =>
  h.span.class(expanded ? "glyph-restore" : "glyph-expand").attr("aria-hidden", "true")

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
) => {
  const id = idOf(parent)
  const toggle = AppMessage.ToggledPaneExpand({ id, address: child.address })
  return h.div
    .class("pane-strip")
    .on("dblclick", toggle)
    .on("keydown", ({ key }) =>
      key === "Escape" && expanded ? AppMessage.RestoredSplit({ id }) : undefined,
    )
    .children(
      expanded
        ? h.button
            .class("pane-back")
            .attr("type", "button")
            .attr("title", "Back to the split")
            .on("click", AppMessage.RestoredSplit({ id }))
            .children(titleOf(parent))
        : false,
      h.span.class("pane-title").attr("title", titleOf(child)).children(titleOf(child)),
      h.span
        .class("pane-meta")
        .children(
          starterOf(child) === "agent" ? "started by the agent" : "started by you",
          h.span.class("sep").attr("aria-hidden", "true").children("·"),
          `running ${ago(model.now, child.createdMs)}`,
        ),
      h.button
        .class("pane-close pane-expand")
        .attr("type", "button")
        .attr("aria-label", expanded ? "Restore split" : `Expand ${titleOf(child)}`)
        .attr("aria-pressed", expanded ? "true" : "false")
        .attr("aria-keyshortcuts", "Meta+Shift+Enter Control+Shift+Enter")
        .attr("title", `${expanded ? "Restore split" : "Expand"} (⌘⇧Enter)`)
        .on("click", toggle)
        .children(ExpandGlyph(h, expanded)),
      h.button
        .class("pane-close")
        .attr("type", "button")
        .attr("aria-label", `Close ${titleOf(child)}`)
        .on("click", AppMessage.ClosedChild({ address: child.address }))
        .children(h.span.class("cross").attr("aria-hidden", "true")),
    )
}

const Pane = (
  h: Html.H<AppMessage>,
  model: AppModel,
  parent: Terminal,
  child: Terminal,
  expanded: string | null,
) =>
  h.section
    .key(child.address)
    .class("pane", expanded === child.address && "pane-expanded")
    .attr("aria-label", titleOf(child))
    .on("focusin", () => AppMessage.FocusedPane({ address: child.address }))
    .children(Strip(h, model, parent, child, expanded === child.address), Screen(h, model, child))

/**
 * The agent's terminal and its children. Two children or fewer stack in the
 * second column; more become tabs. With Changes open, Changes takes the right
 * column and the children go under the terminal, which keeps at least half
 * the width.
 */
export const AgentWork = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  side: Html.Element<AppMessage, never, any, any, any> | false,
) => {
  const id = idOf(terminal)
  const kids = childrenOf(model.world, terminal.address)
  // To the right where the main area is at least 1200px wide: the rail's width decides which query that is.
  const horizontal = !(side !== false) && (model.railOpen ? model.atLeast1440 : model.atLeast1248)
  // Below, the agent keeps a little more, so its dialog fits.
  const arrangement = model.splits[id] ?? {
    size: horizontal ? splitDefault : splitDefaultBelow,
    tab: 0,
    pane: 0,
    expanded: null,
  }
  const main =
    viewOf(model, terminal) === "chat" ? ChatView(h, model, terminal) : Screen(h, model, terminal)
  const stacked = side !== false
  if (kids.length === 0) {
    return h.div
      .class("work", side !== false && "work-split")
      .children(h.div.class("work-main").children(main), side)
  }
  // A phone shows one pane, and a switch between them.
  if (model.narrow) {
    const pane = Math.min(arrangement.pane, kids.length)
    return h.div.class("work work-phone").children(
      h.nav
        .class("pane-switch")
        .attr("aria-label", "Terminals")
        .children(
          [titleOf(terminal), ...kids.map(titleOf)].map((label, index) =>
            h.button
              .key(String(index))
              .class("pane-switch-item", index === pane && "pane-switch-on")
              .attr("type", "button")
              .attr("aria-pressed", index === pane ? "true" : "false")
              .on("click", AppMessage.PickedPane({ id, pane: index }))
              .children(index === 0 ? "Agent" : label),
          ),
        ),
      pane === 0
        ? h.div.class("work-main").children(main)
        : Pane(h, model, terminal, kids[pane - 1]!, null),
    )
  }
  const tab = Math.min(arrangement.tab, kids.length - 1)
  // A pane expanded over the rest; the others stay mounted, only hidden.
  const expanded =
    kids.some((kid) => kid.address === arrangement.expanded) ||
    arrangement.expanded === terminal.address
      ? (arrangement.expanded ?? null)
      : null
  const expandedKid = kids.findIndex((kid) => kid.address === expanded)
  const parentExpanded = expanded === terminal.address
  const size = Math.round(arrangement.size * 1000) / 10
  const dragging = model.drag?.id === id
  return h.div.class("work", stacked && "work-split").children(
    h.div
      .ref(splitBox(id))
      .class(
        "split",
        horizontal ? "split-row" : "split-column",
        dragging && "split-dragging",
        expanded !== null && "split-expanded",
        parentExpanded && "split-parent-expanded",
      )
      .children(
        h.div
          .class("split-main", parentExpanded && "pane-expanded")
          .style({ flexBasis: `${size}%` })
          .on("focusin", () => AppMessage.FocusedPane({ address: terminal.address }))
          .children(
            parentExpanded &&
              h.div
                .class("pane-strip")
                .on("dblclick", AppMessage.RestoredSplit({ id }))
                .on("keydown", ({ key }) =>
                  key === "Escape" ? AppMessage.RestoredSplit({ id }) : undefined,
                )
                .children(
                  h.span.class("pane-title").children(titleOf(terminal)),
                  h.span
                    .class("pane-meta")
                    .children(
                      `over ${kids.length === 1 ? "its terminal" : `its ${kids.length} terminals`}`,
                    ),
                  h.button
                    .class("pane-close pane-expand")
                    .attr("type", "button")
                    .attr("aria-label", "Restore split")
                    .attr("aria-keyshortcuts", "Meta+Shift+Enter Control+Shift+Enter")
                    .attr("title", "Restore split (⌘⇧Enter)")
                    .on("click", AppMessage.RestoredSplit({ id }))
                    .children(ExpandGlyph(h, true)),
                ),
            main,
          ),
        h.div
          .class("split-divider")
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
        h.div.class("split-kids").children(
          kids.length <= 2
            ? kids.map((child) => Pane(h, model, terminal, child, expanded))
            : [
                h.div
                  .class("pane-tabs")
                  .attr("role", "tablist")
                  .attr("aria-label", "Child terminals")
                  .children(
                    kids.map((child, index) =>
                      h.button
                        .key(child.address)
                        .class("pane-tab", index === tab && "pane-tab-on")
                        .attr("type", "button")
                        .attr("role", "tab")
                        .attr("aria-selected", index === tab ? "true" : "false")
                        .on("click", AppMessage.PickedSplitTab({ id, tab: index }))
                        .children(titleOf(child)),
                    ),
                  ),
                Pane(h, model, terminal, kids[expandedKid >= 0 ? expandedKid : tab]!, expanded),
              ],
        ),
      ),
    side,
  )
}
