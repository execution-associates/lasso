import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../../api.ts"
import { BotForm } from "../../bots/BotForm.ts"
import { Bot, botsOf, stateOf, whereOf } from "../../domain/bots.ts"
import { Terminal, terminalOfBot } from "../../domain/fleet.ts"
import { AppRoute, botsRoute } from "../../routes.ts"
import { TerminalPane } from "../../terminal/TerminalPane.ts"
import { refreshEvery } from "./BotsPage.ts"

export const BotPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededLoadBot: { bot: Schema.NullOr(Bot) },
  FailedLoadBot: { reason: Schema.String },
  ClickedStart: {},
  ClickedStop: {},
  CompletedStartBot: { reason: Schema.NullOr(Schema.String) },
  CompletedStopBot: { reason: Schema.NullOr(Schema.String) },
  ToggledSettings: { open: Schema.Boolean },
  SavedSettings: {},
  RequestedCloseSettings: {},
  ClickedDelete: {},
  ClickedKeep: {},
  ClickedConfirmDelete: {},
  SucceededDeleteBot: {},
  FailedDeleteBot: { reason: Schema.String },
})

export const LoadBot = Command.make("bot/LoadBot", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/bots")
    if (!answer.ok) return BotPageMessage.FailedLoadBot({ reason: answer.reason })
    try {
      return BotPageMessage.SucceededLoadBot({
        bot: botsOf(answer.body).find((bot) => bot.name === name) ?? null,
      })
    } catch {
      return BotPageMessage.FailedLoadBot({ reason: "lasso's answer made no sense" })
    }
  }),
)

export const StartBot = Command.make(
  "bot/StartBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/bots/${encodeURIComponent(name)}/start`)
      return BotPageMessage.CompletedStartBot({ reason: answer.ok ? null : answer.reason })
    }),
)

export const StopBot = Command.make("bot/StopBot", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const answer = await request("POST", `/api/bots/${encodeURIComponent(name)}/stop`)
    return BotPageMessage.CompletedStopBot({ reason: answer.ok ? null : answer.reason })
  }),
)

export const DeleteBot = Command.make(
  "bot/DeleteBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/bots/${encodeURIComponent(name)}`)
      return answer.ok
        ? BotPageMessage.SucceededDeleteBot()
        : BotPageMessage.FailedDeleteBot({ reason: answer.reason })
    }),
)

const BotPageProps = Schema.Struct({
  name: Schema.String,
  terminals: Schema.Array(Terminal),
})

const BotPageModel = Schema.Struct({
  bot: Schema.NullOr(Bot),
  /** Whether the list has answered; a bot still null after that does not exist. */
  loaded: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  settingsOpen: Schema.Boolean,
  /** How many times the settings were saved: a save starts the form over. */
  saves: Schema.Number,
  confirming: Schema.Boolean,
})

/**
 * One bot: its terminal on stage, its settings in a panel that folds away,
 * and Start, Stop and Delete.
 */
export const BotPage = Html.component({
  name: "BotPage",
  props: BotPageProps,
  model: BotPageModel,
  message: BotPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      bot: null,
      loaded: false,
      error: null,
      settingsOpen: false,
      saves: 0,
      confirming: false,
    }).run(LoadBot.make({ name: $.props.name })),
  update: {
    Ticked: ($) => $.run(LoadBot.make({ name: $.props.name })),
    SucceededLoadBot: ($, { bot }) => $.evolve({ bot, loaded: true }),
    FailedLoadBot: ($, { reason }) => $.evolve({ error: reason }),
    ClickedStart: ($) => $.evolve({ error: null }).run(StartBot.make({ name: $.props.name })),
    ClickedStop: ($) => $.evolve({ error: null }).run(StopBot.make({ name: $.props.name })),
    CompletedStartBot: ($, { reason }) =>
      $.evolve({ error: reason }).run(LoadBot.make({ name: $.props.name })),
    CompletedStopBot: ($, { reason }) =>
      $.evolve({ error: reason }).run(LoadBot.make({ name: $.props.name })),
    ToggledSettings: ($, { open }) => $.evolve({ settingsOpen: open }),
    SavedSettings: ($) =>
      $.evolve({ settingsOpen: false, saves: (count) => count + 1 }).run(
        LoadBot.make({ name: $.props.name }),
      ),
    RequestedCloseSettings: ($) => $.evolve({ settingsOpen: false, saves: (count) => count + 1 }),
    ClickedDelete: ($) => $.evolve({ confirming: true }),
    ClickedKeep: ($) => $.evolve({ confirming: false }),
    ClickedConfirmDelete: ($) =>
      $.evolve({ confirming: false, error: null }).run(DeleteBot.make({ name: $.props.name })),
    SucceededDeleteBot: ($) => $.run(Router.push(AppRoute, botsRoute).pipe(Command.asNoop)),
    FailedDeleteBot: ($, { reason }) => $.evolve({ error: reason }),
  },
  subscriptions: () => [
    Subscription.make("refresh", refreshEvery, (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => BotPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { name, terminals } = h.props
    const bot = model.bot
    const terminal = terminalOfBot(terminals, name)
    if (bot === null) {
      return h.div
        .class("page")
        .children(
          h.header.class("page-head").children(h.h2.class("page-title").children(name)),
          model.error !== null &&
            h.p.class("now-error").attr("role", "alert").children(model.error),
          h.p
            .class("page-note")
            .children(
              model.loaded ? `No bot is named ${name}. ` : "Reading the bot…",
              model.loaded && h.a.attr("href", AppRoute.print(botsRoute)).children("All bots"),
            ),
        )
    }
    const state = stateOf(bot, terminals)
    const stopped = bot.held || (!state.running && !bot.autostart)
    return h.div.class("botpage").children(
      h.header
        .class("bot-head")
        .attr("data-attention", state.attention)
        .children(
          h.a.class("bot-back").attr("href", AppRoute.print(botsRoute)).children("Bots"),
          h.span.class("dot"),
          h.h2.class("bot-name").children(bot.name),
          h.span.class("list-where").children(whereOf(bot)),
          h.span.class("bot-text").attr("role", "status").children(state.text),
          h.div.class("bot-actions").children(
            model.confirming
              ? [
                  h.span.class("bot-confirm").children(`Delete ${bot.name}? Its folder stays.`),
                  h.button
                    .class("action action-danger")
                    .on("click", BotPageMessage.ClickedConfirmDelete())
                    .children("Delete"),
                  h.button
                    .class("action")
                    .on("click", BotPageMessage.ClickedKeep())
                    .children("Keep"),
                ]
              : [
                  stopped
                    ? h.button
                        .class("action action-primary")
                        .on("click", BotPageMessage.ClickedStart())
                        .children("Start")
                    : h.button
                        .class("action")
                        .on("click", BotPageMessage.ClickedStop())
                        .children("Stop"),
                  h.button
                    .class("action")
                    .attr("aria-expanded", model.settingsOpen ? "true" : "false")
                    .attr("aria-controls", h.id("settings"))
                    .on("click", BotPageMessage.ToggledSettings({ open: !model.settingsOpen }))
                    .children("Settings"),
                  h.button
                    .class("action action-quiet")
                    .on("click", BotPageMessage.ClickedDelete())
                    .children("Delete…"),
                ],
          ),
        ),
      model.error !== null && h.p.class("bot-error").attr("role", "alert").children(model.error),
      h.section
        .class("bot-settings")
        .id(h.id("settings"))
        .attr("aria-label", "Settings")
        .attr("hidden", model.settingsOpen ? undefined : "")
        .children(
          model.settingsOpen &&
            BotForm(h, {
              key: `${bot.name}:${model.saves}`,
              props: { initial: bot },
              onEmit: {
                Saved: () => BotPageMessage.SavedSettings(),
                RequestedClose: () => BotPageMessage.RequestedCloseSettings(),
              },
            }),
        ),
      h.div.class("bot-stage").children(
        terminal
          ? TerminalPane(h, {
              key: terminal.address,
              props: { address: terminal.address, watching: false, cols: 0, rows: 0 },
            })
          : h.p
              .class("page-note")
              .children(
                bot.held
                  ? "Stopped by you. It stays stopped until you start it."
                  : state.running || bot.autostart
                    ? "Starting: its terminal shows here once it is up."
                    : "Not running, and not set to start by itself.",
              ),
      ),
    )
  },
})
