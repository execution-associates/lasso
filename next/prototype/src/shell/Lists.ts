import type { Html } from "@effect/ui/html"
import { agents } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import type { Place } from "../routes.ts"
import { ViewHead } from "../ui.ts"
import { AgentGroups, BotRows, ParkedList } from "./Rail.ts"

/** The Agents tab: every agent by project, as the rail lists them, full width. */
export const AgentsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class("view list-view").children(
    ViewHead(h, {
      title: "Agents",
      meta: [`${agents(model.world).length} running`, `${model.world.parked.length} parked`],
      actions: [
        h.button
          .class("button button-primary")
          .attr("type", "button")
          .on("click", AppMessage.ClickedNewAgent({ path: "" }))
          .children("New agent"),
      ],
    }),
    h.div.class("list-body").children(AgentGroups(h, model, place), ParkedList(h, model)),
  )

/** The Bots tab: every bot, its state and unread count. */
export const BotsList = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class("view list-view").children(
    ViewHead(h, {
      title: "Bots",
      meta: [`${model.world.bots.filter((bot) => !bot.held).length} running`, `${model.world.bots.filter((bot) => bot.held).length} stopped`],
    }),
    h.div.class("list-body").children(BotRows(h, model, place)),
  )
