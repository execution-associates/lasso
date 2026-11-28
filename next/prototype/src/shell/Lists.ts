import type { Html } from "@effect/ui/html"
import { agents } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { Place } from "../routes.ts"
import { Bar } from "../ui.ts"
import { AgentGroups, BotRows, ParkedRows } from "./Rail.ts"

/** The Agents tab: every agent by project, as the rail lists them, full width. */
export const AgentsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class("view view-list").children(
    Bar(h, {
      title: "Agents",
      meta: [`${agents(model.world).length} running`, `${model.world.parked.length} parked`],
      controls: [
        h.button
          .class("button button-primary")
          .attr("type", "button")
          .on("click", AppMessage.ClickedNewAgent({ path: "" }))
          .children("New agent"),
      ],
    }),
    h.div.class("list-body").children(
      AgentGroups(h, model, place),
      model.world.parked.length > 0 &&
        h.section.class("group").attr("aria-label", "Parked").children(
          h.div.class("group-head").children(h.span.class("group-name").children("Parked")),
          ParkedRows(h, model),
        ),
    ),
  )

/** The Bots tab: every bot, its state and unread count, what it asks. */
export const BotsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class("view view-list").children(
    Bar(h, {
      title: "Bots",
      meta: [
        `${model.world.bots.filter((bot) => !bot.held).length} running`,
        `${model.world.bots.filter((bot) => bot.held).length} stopped`,
      ],
    }),
    h.div.class("list-body").children(BotRows(h, model, place)),
  )
