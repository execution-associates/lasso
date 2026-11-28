import type { Html } from "@effect/ui/html"
import { agents } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { Place } from "../routes.ts"
import { Bar, NewAgentButton } from "../ui.ts"
import { AgentGroups, BotRows, ParkedRows } from "./Rail.ts"

// The Agents and Bots tabs: a ground under the header, each group of rows a
// plate of its own, the rows starting at the page's padding.

const listClass = "view view-list ground flex min-h-full flex-col"
const bodyClass = "list-body flex flex-col gap-2 pb-6 pt-2"

/** The Agents tab: every agent by project, as the rail lists them, full width. */
export const AgentsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class(listClass).children(
    Bar(h, {
      title: "Agents",
      meta: [`${agents(model.world).length} running`, `${model.world.parked.length} parked`],
      controls: [NewAgentButton(h)],
    }),
    h.div.class(bodyClass).children(
      AgentGroups(h, model, place, "page"),
      model.world.parked.length > 0 &&
        h.section
          .class("group bg-plate")
          .attr("aria-label", "Parked")
          .children(
            h.div
              .class("group-head flex h-8 items-center gap-2 px-page")
              .children(
                h.span.class("w-gutter flex-none").attr("aria-hidden", "true"),
                h.span
                  .class("group-name font-mono text-11 tracking-label text-muted")
                  .children("Parked"),
              ),
            ParkedRows(h, model, "page"),
          ),
    ),
  )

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
