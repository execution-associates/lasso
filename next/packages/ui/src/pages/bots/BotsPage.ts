import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../../api.ts"
import { BotForm } from "../../bots/BotForm.ts"
import { Bot, botsOf, stateOf, whereOf } from "../../domain/bots.ts"
import { Terminal } from "../../domain/fleet.ts"
import { AppRoute, botRoute } from "../../routes.ts"

export const BotsPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededListBots: { bots: Schema.Array(Bot) },
  FailedListBots: { reason: Schema.String },
  ClickedStart: { name: Schema.String },
  ClickedStop: { name: Schema.String },
  CompletedStartBot: { reason: Schema.NullOr(Schema.String) },
  CompletedStopBot: { reason: Schema.NullOr(Schema.String) },
  ClickedNewBot: {},
  SavedForm: {},
  RequestedCloseForm: {},
})

export const ListBots = Command.make("bots/ListBots", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/bots")
    if (!answer.ok) return BotsPageMessage.FailedListBots({ reason: answer.reason })
    try {
      return BotsPageMessage.SucceededListBots({ bots: botsOf(answer.body) })
    } catch {
      return BotsPageMessage.FailedListBots({ reason: "lasso's answer made no sense" })
    }
  }),
)

export const StartBot = Command.make(
  "bots/StartBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/bots/${encodeURIComponent(name)}/start`)
      return BotsPageMessage.CompletedStartBot({ reason: answer.ok ? null : answer.reason })
    }),
)

export const StopBot = Command.make("bots/StopBot", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const answer = await request("POST", `/api/bots/${encodeURIComponent(name)}/stop`)
    return BotsPageMessage.CompletedStopBot({ reason: answer.ok ? null : answer.reason })
  }),
)

/** How often the list is read again: whether a bot is held or running is the server's to say. */
export const refreshEvery = "5 seconds"

const BotsPageProps = Schema.Struct({ terminals: Schema.Array(Terminal) })

const BotsPageModel = Schema.Struct({
  /** Null until the first answer. */
  bots: Schema.NullOr(Schema.Array(Bot)),
  error: Schema.NullOr(Schema.String),
  creating: Schema.Boolean,
})

/** Every bot: how it is, where it runs, and a way to start or stop it. */
export const BotsPage = Html.component({
  name: "BotsPage",
  props: BotsPageProps,
  model: BotsPageModel,
  message: BotsPageMessage,
  restore: false,
}).make({
  init: ($) => $.set({ bots: null, error: null, creating: false }).run(ListBots.make()),
  update: {
    Ticked: ($) => $.run(ListBots.make()),
    SucceededListBots: ($, { bots }) => $.evolve({ bots, error: null }),
    FailedListBots: ($, { reason }) => $.evolve({ error: reason }),
    ClickedStart: ($, { name }) => $.evolve({ error: null }).run(StartBot.make({ name })),
    ClickedStop: ($, { name }) => $.evolve({ error: null }).run(StopBot.make({ name })),
    CompletedStartBot: ($, { reason }) => $.evolve({ error: reason }).run(ListBots.make()),
    CompletedStopBot: ($, { reason }) => $.evolve({ error: reason }).run(ListBots.make()),
    ClickedNewBot: ($) => $.evolve({ creating: true }),
    SavedForm: ($) => $.evolve({ creating: false }).run(ListBots.make()),
    RequestedCloseForm: ($) => $.evolve({ creating: false }),
  },
  subscriptions: () => [
    Subscription.make("refresh", refreshEvery, (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => BotsPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const bots = model.bots
    return h.div.class("page").children(
      h.header
        .class("page-head")
        .children(
          h.h2.class("page-title").children(bots === null ? "Bots" : `Bots · ${bots.length}`),
          !model.creating &&
            h.button
              .class("action action-primary")
              .on("click", BotsPageMessage.ClickedNewBot())
              .children("New bot"),
        ),
      model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
      model.creating &&
        h.section.class("panel").children(
          h.h3.class("panel-title").children("New bot"),
          BotForm(h, {
            props: { initial: null },
            onEmit: {
              Saved: () => BotsPageMessage.SavedForm(),
              RequestedClose: () => BotsPageMessage.RequestedCloseForm(),
            },
          }),
        ),
      bots !== null &&
        bots.length === 0 &&
        !model.creating &&
        h.p
          .class("page-note")
          .children(
            "No bots yet. A bot is a long-lived Claude Code session lasso keeps running in a folder.",
          ),
      bots !== null &&
        bots.length > 0 &&
        h.ul
          .class("list")
          .attr("aria-label", "Bots")
          .children(
            bots.map((bot) => {
              const state = stateOf(bot, h.props.terminals)
              const stopped = bot.held || (!state.running && !bot.autostart)
              return h.li
                .key(bot.name)
                .class("list-row")
                .attr("data-attention", state.attention)
                .children(
                  h.a
                    .class("list-open")
                    .attr("href", AppRoute.print(botRoute(bot.name)))
                    .children(
                      h.span.class("dot"),
                      h.span.class("list-name").children(bot.name),
                      h.span.class("list-where").children(whereOf(bot)),
                      h.span.class("list-text").children(state.text),
                    ),
                  stopped
                    ? h.button
                        .class("action")
                        .attr("aria-label", `Start ${bot.name}`)
                        .on("click", BotsPageMessage.ClickedStart({ name: bot.name }))
                        .children("Start")
                    : h.button
                        .class("action")
                        .attr("aria-label", `Stop ${bot.name}`)
                        .on("click", BotsPageMessage.ClickedStop({ name: bot.name }))
                        .children("Stop"),
                )
            }),
          ),
    )
  },
})
