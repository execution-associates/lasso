import { panelClass } from "../ui/Panel.ts"
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { runningAgents, shells } from "../domain/fleet.ts"
import { doneItems } from "../domain/done.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { Place } from "../routes.ts"
import { Bar, NewAgentButton, NewTerminalButton } from "../ui.ts"
import { AgentGroups, AgentOrderToggle, BotRows, DoneRows } from "./Rail.ts"

// The Agents and Bots tabs: on the ground under the header, each section
// (Agents, Terminals, Parked) is one plate with a strong head; inside it the
// projects are quiet subheads between hairlines, then their rows.

const listClass = "view view-list ground flex min-h-full flex-col"
const bodyClass = "list-body flex flex-col gap-4 px-page pb-6 pt-4 max-md:px-0 max-md:pt-3"

/** A section's head on a list page: its name and count, set apart by a hairline. */
const SectionHead = (
  h: Html.H<AppMessage>,
  label: string,
  count: number,
  extra?: View.Input<AppMessage, never>,
) =>
  h.div
    .class(
      "list-section-head flex min-h-row items-baseline gap-2 border-b border-line px-page py-3",
    )
    .children(
      h.h2
        .class("flex min-w-0 flex-1 items-baseline gap-2")
        .children(
          h.span
            .class("font-label text-12 font-bold uppercase tracking-label text-strong")
            .children(label),
          h.span.class("font-mono text-12 tabular text-accent").children(String(count)),
        ),
      extra ?? false,
    )

/** A section: one plate, its head, its groups or rows. */
const Section = (
  h: Html.H<AppMessage>,
  head: {
    readonly label: string
    readonly count: number
    readonly extra?: View.Input<AppMessage, never>
  },
  ...body: View.Children<AppMessage, never>
) =>
  h.section
    .class("list-section", panelClass, "max-md:border-x-0")
    .attr("aria-label", head.label)
    .children(SectionHead(h, head.label, head.count, head.extra), body)

/**
 * The Agents tab, where the rail does not fit: the agents by project, then the
 * plain terminals as their own section, then what is parked, as the rail
 * lists them, full width.
 */
export const AgentsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const running = runningAgents(model.world).length
  const plain = shells(model.world).length
  return h.div.class(listClass).children(
    Bar(h, {
      title: "Agents",
      meta: [
        `${running} ${running === 1 ? "agent" : "agents"}`,
        `${plain} ${plain === 1 ? "terminal" : "terminals"}`,
        `${doneItems(model.world).length} done`,
      ],
      controls: [NewTerminalButton(h, model.tip, "agents"), NewAgentButton(h, model.tip, "agents")],
    }),
    h.div
      .class(bodyClass)
      .children(
        Section(
          h,
          { label: "Agents", count: running, extra: AgentOrderToggle(h, model) },
          ...AgentGroups(h, model, place, "page"),
        ),
        plain > 0 &&
          Section(
            h,
            { label: "Terminals", count: plain },
            ...AgentGroups(h, model, place, "page", "terminals"),
          ),
        doneItems(model.world).length > 0 &&
          Section(
            h,
            { label: "Done", count: doneItems(model.world).length },
            DoneRows(h, model, "page", place),
          ),
      ),
  )
}

/** The Bots tab: every bot, its state and unread count, what it asks. */
export const BotsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class(listClass).children(
    Bar(h, {
      title: "Bots",
      meta: [
        `${model.world.bots.filter((bot) => !bot.held).length} running`,
        `${model.world.bots.filter((bot) => bot.held).length} stopped`,
      ],
    }),
    h.div
      .class(bodyClass)
      .children(
        Section(
          h,
          { label: "Bots", count: model.world.bots.length },
          BotRows(h, model, place, "page"),
        ),
      ),
  )
