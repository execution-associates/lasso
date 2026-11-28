import { Kicker } from "../ui/Kicker.ts"
import type { Html } from "@effect/ui/html"
import { runningAgents, shells } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { Place } from "../routes.ts"
import { Bar, NewAgentButton } from "../ui.ts"
import { AgentGroups, BotRows, ParkedRows } from "./Rail.ts"

// The Agents and Bots tabs: a ground under the header, each group of rows a
// plate of its own, the rows starting at the page's padding.

const listClass = "view view-list ground flex min-h-full flex-col"
const bodyClass = "list-body flex flex-col gap-2 pb-6 pt-2"

/** A section's head on a list page: its kicker over the groups that follow. */
const SectionHead = (h: Html.H<AppMessage>, label: string, count: number) =>
  h.div
    .class("list-section-head flex h-8 items-center gap-2 bg-plate px-page")
    .children(
      h.span.class("w-gutter flex-none").attr("aria-hidden", "true"),
      Kicker(h, label, count),
    )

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
        `${model.world.parked.length} parked`,
      ],
      controls: [NewAgentButton(h)],
    }),
    h.div.class(bodyClass).children(
      h.section
        .class("list-section flex flex-col gap-2")
        .attr("aria-label", "Agents")
        .children(SectionHead(h, "Agents", running), AgentGroups(h, model, place, "page")),
      plain > 0 &&
        h.section
          .class("list-section flex flex-col gap-2")
          .attr("aria-label", "Terminals")
          .children(
            SectionHead(h, "Terminals", plain),
            AgentGroups(h, model, place, "page", "terminals"),
          ),
      model.world.parked.length > 0 &&
        h.section
          .class("group bg-plate")
          .attr("aria-label", "Parked")
          .children(
            SectionHead(h, "Parked", model.world.parked.length),
            ParkedRows(h, model, "page", place),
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
      .children(h.div.class("bg-plate py-1").children(BotRows(h, model, place, "page"))),
  )
