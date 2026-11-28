import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { absent, request } from "../../api.ts"
import { BotForm } from "../../bots/BotForm.ts"
import { Bot, botsOf, stateOf, whereOf } from "../../domain/bots.ts"
import { Terminal, terminalOfBot } from "../../domain/fleet.ts"
import { Ask, BotInfo, BotsAnswer, presenceOf } from "../../domain/parley.ts"
import { JobsFace } from "../../parley/JobsFace.ts"
import { parleyEvents } from "../../parley/stream.ts"
import { ThreadsFace } from "../../parley/ThreadsFace.ts"
import { accessRoute, AppRoute, type BotFace, botFaceRoute, botsRoute } from "../../routes.ts"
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
  SucceededLoadParleyBot: { bot: Schema.NullOr(BotInfo), now: Schema.Number },
  FailedLoadParleyBot: { absent: Schema.Boolean },
  ChangedPresence: {
    connected: Schema.Boolean,
    lastSeen: Schema.NullOr(Schema.String),
    now: Schema.Number,
  },
  SettledAskThreads: { ask: Ask },
  SucceededLoadGateAgent: { present: Schema.Boolean },
  FailedLoadGateAgent: { absent: Schema.Boolean },
  ClickedConnect: {},
  SucceededConnectBot: { parley: Schema.Boolean, gate: Schema.Boolean },
  FailedConnectBot: { reason: Schema.String },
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

const decodeParleyBots = Schema.decodeUnknownSync(BotsAnswer)

/**
 * Reads the bot's inbox in parley: whether it has one, and whether its
 * channel is there. A lasso with no parley answers 404.
 */
export const LoadParleyBot = Command.make(
  "bot/LoadParleyBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("GET", "/api/parley/bots")
      if (!answer.ok) return BotPageMessage.FailedLoadParleyBot({ absent: absent(answer) })
      try {
        return BotPageMessage.SucceededLoadParleyBot({
          bot: decodeParleyBots(answer.body).bots.find((bot) => bot.name === name) ?? null,
          now: Date.now(),
        })
      } catch {
        return BotPageMessage.FailedLoadParleyBot({ absent: false })
      }
    }),
)

const decodeAgents = Schema.decodeUnknownSync(
  Schema.Struct({ agents: Schema.Array(Schema.Struct({ name: Schema.String })) }),
)

/** Reads whether gate knows the bot as an agent. A lasso with no gate answers 404. */
export const LoadGateAgent = Command.make(
  "bot/LoadGateAgent",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("GET", "/api/gate/agents")
      if (!answer.ok) return BotPageMessage.FailedLoadGateAgent({ absent: absent(answer) })
      try {
        return BotPageMessage.SucceededLoadGateAgent({
          present: decodeAgents(answer.body).agents.some((agent) => agent.name === name),
        })
      } catch {
        return BotPageMessage.FailedLoadGateAgent({ absent: false })
      }
    }),
)

const decodeConnected = Schema.decodeUnknownSync(
  Schema.Struct({
    connected: Schema.Struct({ parley: Schema.Boolean, gate: Schema.Boolean }),
  }),
)

/**
 * Has lasso make the bot's parley inbox and gate agent and write both into
 * its folder's `.mcp.json`. The answer says which of the two it now has.
 */
export const ConnectBot = Command.make(
  "bot/ConnectBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/bots/${encodeURIComponent(name)}/connect`)
      if (!answer.ok) return BotPageMessage.FailedConnectBot({ reason: answer.reason })
      try {
        return BotPageMessage.SucceededConnectBot(decodeConnected(answer.body).connected)
      } catch {
        return BotPageMessage.FailedConnectBot({ reason: "lasso's answer made no sense" })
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
  /** The face the URL names, or null for the bot's own first face. */
  face: Schema.NullOr(Schema.Literals(["threads", "terminal", "setup", "jobs"])),
  /** The thread the URL names. */
  thread: Schema.NullOr(Schema.String),
  /** The asks parley holds for the person, every bot's. */
  asks: Schema.Array(Ask),
})

export const BotPageEvents = UiSchema.TaggedEnum({
  /** Parley's word on an ask the person acted on from inside a thread. */
  SettledAsk: { ask: Ask },
})

const BotPageModel = Schema.Struct({
  bot: Schema.NullOr(Bot),
  /** Whether the list has answered; a bot still null after that does not exist. */
  loaded: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** How many times the settings were saved: a save starts the form over. */
  saves: Schema.Number,
  confirming: Schema.Boolean,
  /** Whether lasso has a parley at all; not known until it first answers. */
  parley: Schema.Literals(["unknown", "absent", "present"]),
  /** The bot's inbox in parley, when it has one. */
  inbox: Schema.NullOr(BotInfo),
  /** When the inbox was last read, to say how long the bot has been away. */
  now: Schema.Number,
  /** Whether lasso has a gate, and whether the bot is an agent there. */
  gate: Schema.Literals(["unknown", "absent", "present"]),
  agent: Schema.Boolean,
  connecting: Schema.Boolean,
  /** What the last Connect left the bot with, to say so once. */
  connected: Schema.NullOr(Schema.Struct({ parley: Schema.Boolean, gate: Schema.Boolean })),
})

/** What a Connect left the bot with, in one sentence. */
export const connectedText = (
  connected: { readonly parley: boolean; readonly gate: boolean },
  running: boolean,
): string => {
  const made = [
    ...(connected.parley ? ["a parley inbox"] : []),
    ...(connected.gate ? ["a gate agent"] : []),
  ]
  if (made.length === 0) return "Nothing was connected: this lasso has neither parley nor gate."
  return `Connected: it has ${made.join(" and ")}. ${
    running ? "It loads them at its next start." : "It loads them when it starts."
  }`
}

const faceNames: Readonly<Record<BotFace, string>> = {
  threads: "Threads",
  terminal: "Terminal",
  setup: "Setup",
  jobs: "Jobs",
}

/**
 * One bot: a head with how it is, and under it one face at a time: its
 * threads, its terminal, its settings or its jobs. A bot with an inbox opens on its
 * threads; any other on its terminal.
 */
export const BotPage = Html.component({
  name: "BotPage",
  props: BotPageProps,
  model: BotPageModel,
  message: BotPageMessage,
  events: BotPageEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      bot: null,
      loaded: false,
      error: null,
      saves: 0,
      confirming: false,
      parley: "unknown",
      inbox: null,
      now: 0,
      gate: "unknown",
      agent: false,
      connecting: false,
      connected: null,
    })
      .run(LoadBot.make({ name: $.props.name }))
      .run(LoadParleyBot.make({ name: $.props.name }))
      .run(LoadGateAgent.make({ name: $.props.name })),
  update: {
    Ticked: ($) => {
      const read = $.run(LoadBot.make({ name: $.props.name }))
      return $.model.parley === "absent"
        ? read
        : read.run(LoadParleyBot.make({ name: $.props.name }))
    },
    SucceededLoadBot: ($, { bot }) => $.evolve({ bot, loaded: true }),
    FailedLoadBot: ($, { reason }) => $.evolve({ error: reason }),
    SucceededLoadParleyBot: ($, { bot, now }) => $.evolve({ parley: "present", inbox: bot, now }),
    // No parley, or one that is not answering: either way the bot has no threads to show now.
    FailedLoadParleyBot: ($, { absent: gone }) =>
      $.model.parley === "unknown" ? $.evolve({ parley: gone ? "absent" : "present" }) : $.model,
    ChangedPresence: ($, { connected, lastSeen, now }) =>
      $.evolve({
        now,
        inbox: (inbox) =>
          inbox === null
            ? null
            : {
                name: inbox.name,
                connected,
                ...(lastSeen === null
                  ? inbox.last_seen_at === undefined
                    ? {}
                    : { last_seen_at: inbox.last_seen_at }
                  : { last_seen_at: lastSeen }),
              },
      }),
    SettledAskThreads: ($, { ask }) => $.emit(BotPageEvents.SettledAsk({ ask })),
    SucceededLoadGateAgent: ($, { present }) => $.evolve({ gate: "present", agent: present }),
    FailedLoadGateAgent: ($, { absent: gone }) =>
      $.model.gate === "unknown" ? $.evolve({ gate: gone ? "absent" : "present" }) : $.model,
    ClickedConnect: ($) =>
      $.model.connecting
        ? $.model
        : $.evolve({ connecting: true, connected: null, error: null }).run(
            ConnectBot.make({ name: $.props.name }),
          ),
    // Its channel changed with the connection, so the bot itself is read again too.
    SucceededConnectBot: ($, connected) =>
      $.evolve({
        connecting: false,
        connected: { parley: connected.parley, gate: connected.gate },
      })
        .run(LoadBot.make({ name: $.props.name }))
        .run(LoadParleyBot.make({ name: $.props.name }))
        .run(LoadGateAgent.make({ name: $.props.name })),
    FailedConnectBot: ($, { reason }) => $.evolve({ connecting: false, error: reason }),
    ClickedStart: ($) => $.evolve({ error: null }).run(StartBot.make({ name: $.props.name })),
    ClickedStop: ($) => $.evolve({ error: null }).run(StopBot.make({ name: $.props.name })),
    CompletedStartBot: ($, { reason }) =>
      $.evolve({ error: reason }).run(LoadBot.make({ name: $.props.name })),
    CompletedStopBot: ($, { reason }) =>
      $.evolve({ error: reason }).run(LoadBot.make({ name: $.props.name })),
    SavedSettings: ($) =>
      $.evolve({ saves: (count) => count + 1 }).run(LoadBot.make({ name: $.props.name })),
    // Nothing was saved, so the form starts over from the bot as it is.
    RequestedCloseSettings: ($) => $.evolve({ saves: (count) => count + 1 }),
    ClickedDelete: ($) => $.evolve({ confirming: true }),
    ClickedKeep: ($) => $.evolve({ confirming: false }),
    ClickedConfirmDelete: ($) =>
      $.evolve({ confirming: false, error: null }).run(DeleteBot.make({ name: $.props.name })),
    SucceededDeleteBot: ($) => $.run(Router.push(AppRoute, botsRoute).pipe(Command.asNoop)),
    FailedDeleteBot: ($, { reason }) => $.evolve({ error: reason }),
  },
  subscriptions: ({ props, model }) => [
    Subscription.make("refresh", refreshEvery, (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => BotPageMessage.Ticked()),
      ),
    ),
    model.inbox !== null &&
      Subscription.make("presence", props.name, (name) =>
        parleyEvents.pipe(
          Stream.map((event) =>
            event.type === "bot_presence" && event.bot === name
              ? BotPageMessage.ChangedPresence({
                  connected: event.connected,
                  lastSeen: event.last_seen_at ?? null,
                  now: Date.now(),
                })
              : null,
          ),
          Stream.filter((message) => message !== null),
        ),
      ),
  ],
  view: (h, model) => {
    const { name, terminals, asks } = h.props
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
    const inbox = model.inbox
    // The URL's face; else threads for a bot with an inbox, once parley has said.
    const face: BotFace | null =
      h.props.thread !== null
        ? "threads"
        : (h.props.face ??
          (model.parley === "unknown" ? null : inbox !== null ? "threads" : "terminal"))
    const faces: ReadonlyArray<BotFace> = [
      ...(inbox !== null || face === "threads" ? (["threads"] as const) : []),
      "terminal",
      "setup",
      ...(inbox !== null ? (["jobs"] as const) : []),
    ]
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
          inbox !== null &&
            h.span
              .class(inbox.connected ? "bot-presence bot-presence-on" : "bot-presence")
              .attr("title", "Its inbox in parley")
              .children(`inbox ${presenceOf(inbox, model.now)}`),
          h.div
            .class("bot-actions")
            .children(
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
                      .class("action action-quiet")
                      .on("click", BotPageMessage.ClickedDelete())
                      .children("Delete…"),
                  ],
            ),
        ),
      model.error !== null && h.p.class("bot-error").attr("role", "alert").children(model.error),
      h.nav
        .class("bot-faces")
        .attr("aria-label", "What the page shows")
        .children(
          h.div.class("bar-faces").children(
            faces.map((one) =>
              h.a
                .key(one)
                .class("bar-face")
                .attr("href", AppRoute.print(botFaceRoute(bot.name, one)))
                .attr("aria-current", one === face ? "page" : undefined)
                .children(faceNames[one]),
            ),
          ),
        ),
      h.div.class("bot-stage").children(
        face === null && h.p.class("page-note").children("Reading the bot…"),
        face === "threads" &&
          (inbox !== null
            ? ThreadsFace(h, {
                key: bot.name,
                props: { bot: bot.name, thread: h.props.thread, asks },
                onEmit: { SettledAsk: ({ ask }) => BotPageMessage.SettledAskThreads({ ask }) },
              })
            : h.p
                .class("page-note")
                .children(
                  model.parley === "absent"
                    ? "This lasso has no parley, so its bots have no threads."
                    : `${bot.name} has no inbox yet. `,
                  model.parley !== "absent" &&
                    h.a
                      .attr("href", AppRoute.print(botFaceRoute(bot.name, "setup")))
                      .children("Connect it in Setup"),
                )),
        face === "terminal" &&
          (terminal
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
                )),
        face === "jobs" &&
          (inbox !== null
            ? h.div
                .class("bot-scroll")
                .children(JobsFace(h, { key: bot.name, props: { bot: bot.name } }))
            : h.p
                .class("page-note")
                .children(
                  "Jobs are parley's, and this bot has no inbox there. ",
                  h.a
                    .attr("href", AppRoute.print(botFaceRoute(bot.name, "setup")))
                    .children("Connect it in Setup"),
                )),
        face === "setup" &&
          h.section
            .class("bot-settings")
            .attr("aria-label", "Setup")
            .children(
              h.section.class("connect").children(
                h.h3.class("panel-title").children("Connections"),
                h.ul
                  .class("connect-list")
                  .children(
                    h.li
                      .attr("data-on", inbox !== null ? "true" : "false")
                      .children(
                        h.span.class("dot"),
                        h.span.class("connect-what").children("Parley inbox"),
                        h.span
                          .class("connect-how")
                          .children(
                            model.parley === "absent"
                              ? "This lasso has no parley."
                              : model.parley === "unknown"
                                ? "Reading…"
                                : inbox !== null
                                  ? "It has one: people write to it in threads, and its asks reach Now."
                                  : "None yet.",
                          ),
                      ),
                    h.li
                      .attr("data-on", model.agent ? "true" : "false")
                      .children(
                        h.span.class("dot"),
                        h.span.class("connect-what").children("Gate agent"),
                        h.span
                          .class("connect-how")
                          .children(
                            model.gate === "absent"
                              ? "This lasso has no gate."
                              : model.gate === "unknown"
                                ? "Reading…"
                                : model.agent
                                  ? [
                                      "It is one: which servers and tools it sees is chosen on ",
                                      h.a
                                        .attr("href", AppRoute.print(accessRoute))
                                        .children("Access"),
                                      ".",
                                    ]
                                  : "None yet.",
                          ),
                      ),
                  ),
                ((model.parley === "present" && inbox === null) ||
                  (model.gate === "present" && !model.agent)) &&
                  h.div.class("connect-act").children(
                    h.button
                      .class("action action-primary")
                      .disabled(model.connecting)
                      .on("click", BotPageMessage.ClickedConnect())
                      .children(model.connecting ? "Connecting…" : "Connect"),
                    h.span
                      .class("field-hint")
                      .children(
                        "Makes what is missing and writes it into the folder's .mcp.json, where its tokens stay.",
                      ),
                  ),
                model.connected !== null &&
                  h.p
                    .class("connect-done")
                    .attr("role", "status")
                    .children(connectedText(model.connected, state.running)),
              ),
              BotForm(h, {
                // A connection changes the bot's channel under the form, which then starts over.
                key: `${bot.name}:${model.saves}:${bot.channel ?? ""}`,
                props: { initial: bot },
                onEmit: {
                  Saved: () => BotPageMessage.SavedSettings(),
                  RequestedClose: () => BotPageMessage.RequestedCloseSettings(),
                },
              }),
            ),
      ),
    )
  },
})
