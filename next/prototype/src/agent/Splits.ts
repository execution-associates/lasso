import { Html } from "@effect/ui/html"
import type { Terminal } from "../protocol.ts"
import { childrenOf, idOf, starterOf, titleOf } from "../domain/fleet.ts"
import { ago } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { Screen } from "./Screen.ts"

// herdr-core has no layout: a terminal started from inside another is its
// child. The agent's page draws its children as splits beside it: to the
// right where the main area is wide, below where it is not, one pane at a
// time on a phone. The divider drags and takes the arrow keys; where the
// split sits is kept per agent.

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

/** A child's 28px strip: what runs, who started it, and its close. */
const Strip = (h: Html.H<AppMessage>, model: AppModel, child: Terminal) =>
  h.div.class("pane-strip").children(
    h.span.class("pane-title").attr("title", titleOf(child)).children(titleOf(child)),
    h.span.class("pane-meta").children(
      starterOf(child) === "agent" ? "started by the agent" : "started by you",
      h.span.class("sep").attr("aria-hidden", "true").children("·"),
      `running ${ago(model.now, child.createdMs)}`,
    ),
    h.button
      .class("pane-close")
      .attr("type", "button")
      .attr("aria-label", `Close ${titleOf(child)}`)
      .on("click", AppMessage.ClosedChild({ address: child.address }))
      .children(h.span.class("cross").attr("aria-hidden", "true")),
  )

const Pane = (h: Html.H<AppMessage>, model: AppModel, child: Terminal) =>
  h.section
    .key(child.address)
    .class("pane")
    .attr("aria-label", titleOf(child))
    .children(Strip(h, model, child), Screen(h, model, child, model.world.details[child.address]))

/**
 * The agent's terminal and its children. Two children or fewer stack in the
 * second column; more become tabs. With Changes open, Changes takes the right
 * column and the children go under the terminal, which keeps at least half
 * the width.
 */
export const AgentWork = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal, side: Html.Element<AppMessage, never, any, any, any> | false) => {
  const id = idOf(terminal)
  const kids = childrenOf(model.world, terminal.address)
  // To the right where the main area is at least 1200px wide: the rail's width decides which query that is.
  const horizontal = !(side !== false) && (model.railOpen ? model.atLeast1440 : model.atLeast1248)
  // Below, the agent keeps a little more, so its dialog fits.
  const arrangement = model.splits[id] ?? { size: horizontal ? splitDefault : splitDefaultBelow, tab: 0, pane: 0 }
  const main = Screen(h, model, terminal, model.world.details[terminal.address])
  const stacked = side !== false
  if (kids.length === 0) {
    return h.div.class("work", side !== false && "work-split").children(h.div.class("work-main").children(main), side)
  }
  // A phone shows one pane, and a switch between them.
  if (model.narrow) {
    const pane = Math.min(arrangement.pane, kids.length)
    return h.div.class("work work-phone").children(
      h.nav.class("pane-switch").attr("aria-label", "Terminals").children(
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
      pane === 0 ? h.div.class("work-main").children(main) : Pane(h, model, kids[pane - 1]!),
    )
  }
  const tab = Math.min(arrangement.tab, kids.length - 1)
  const size = Math.round(arrangement.size * 1000) / 10
  const dragging = model.drag?.id === id
  return h.div.class("work", stacked && "work-split").children(
    h.div
      .ref(splitBox(id))
      .class("split", horizontal ? "split-row" : "split-column", dragging && "split-dragging")
      .children(
        h.div.class("split-main").style({ flexBasis: `${size}%` }).children(main),
        h.div
          .class("split-divider")
          .attr("role", "separator")
          .attr("tabindex", "0")
          .attr("aria-label", "Resize the split")
          .attr("aria-orientation", horizontal ? "vertical" : "horizontal")
          .attr("aria-valuemin", String(splitMin * 100))
          .attr("aria-valuemax", String(splitMax * 100))
          .attr("aria-valuenow", String(Math.round(size)))
          .on("pointerdown", () => AppMessage.StartedDrag({ id, horizontal }), { capturePointer: true })
          .on("pointermove", ({ x, y }) => (dragging ? AppMessage.DraggedSplit({ x, y }) : undefined))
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
            ? kids.map((child) => Pane(h, model, child))
            : [
                h.div.class("pane-tabs").attr("role", "tablist").attr("aria-label", "Child terminals").children(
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
                Pane(h, model, kids[tab]!),
              ],
        ),
      ),
    side,
  )
}
