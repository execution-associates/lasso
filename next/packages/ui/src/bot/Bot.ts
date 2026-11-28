import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Bot, BotSpec, Terminal } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { Ask, BotInfo } from "../domain/parley.ts"
import { JobsFace } from "../parley/JobsFace.ts"
import { parleyEvents } from "../parley/stream.ts"
import { ThreadsFace } from "../parley/ThreadsFace.ts"
import { AppRoute, BotTab, botRoute, botsRoute, href } from "../routes.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"
import {
  connectBot,
  deleteBot,
  loadParleyBots,
  moveToSandbox,
  saveBot,
  specOf,
  startBot,
} from "./client.ts"
import { Bar, MoreButton, Seg, Switch } from "./parts.ts"
import { BotEnv, BotMcp, BotPeople, BotSkills } from "./Sections.ts"
import "./bot.css"

export const BotState = Schema.Literals(["running", "stopped", "needs-you", "starting"])
export type BotState = typeof BotState.Type

export const BotPageMessage = UiSchema.TaggedEnum({
  SucceededLoadParleyBots: { bots: Schema.Array(BotInfo) },
  FailedLoadParleyBots: { absent: Schema.Boolean },
  ChangedPresence: { connected: Schema.Boolean, lastSeen: Schema.NullOr(Schema.String) },
  ClickedConnect: {},
  SucceededConnectBot: { parley: Schema.Boolean },
  FailedConnectBot: { reason: Schema.String },
  ClickedStart: {},
  CompletedStartBot: { reason: Schema.NullOr(Schema.String) },
  ClickedMore: { x: Schema.Number, y: Schema.Number, folded: Schema.Boolean },
  ClickedToggleThreads: {},
  ToggledOwnMcp: { on: Schema.Boolean },
  ToggledAutostart: { on: Schema.Boolean },
  PickedProfile: { value: Schema.String },
  ClickedMove: {},
  ClickedCancelMove: {},
  ClickedConfirmMove: {},
  CompletedSaveBot: { text: Schema.String, reason: Schema.NullOr(Schema.String) },
  ClickedDelete: {},
  ClickedKeep: {},
  ClickedConfirmDelete: {},
  CompletedDeleteBot: { reason: Schema.NullOr(Schema.String) },
  SettledAskThreads: { ask: Ask },
  ToggledThreadsChat: {},
  NoticedJobs: { text: Schema.String },
  NoticedEnv: { text: Schema.String },
  ChangedBotEnv: {},
})

type BotPageMessage = typeof BotPageMessage.Type

export const BotPageEvents = UiSchema.TaggedEnum({
  /** The ⋯ button, at where it was pressed: the shell draws the menu. */
  /** `folded`: the ⋯ shown when the header is too narrow for its toggle, which then carries Chat, Jobs, Terminal and Setup. */
  OpenedMenu: { x: Schema.Number, y: Schema.Number, folded: Schema.Boolean },
  /** The Threads toggle, or the drawer's Close or scrim. */
  ToggledThreads: {},
  /** Parley's word on an ask the person acted on here, so Now updates. */
  SettledAsk: { ask: Ask },
  /** The bot was saved, started, restarted or deleted: the shell reads /api/bots again. */
  ChangedBot: {},
  /** A line for the shell's notice at the foot. */
  Noticed: { text: Schema.String },
})

/** Reads which bots have an inbox in parley. A lasso with no parley answers 404. */
export const LoadParleyBots = Command.make("bot/LoadParleyBots", {}, () =>
  Effect.promise(async () => {
    const read = await loadParleyBots()
    return read.ok
      ? BotPageMessage.SucceededLoadParleyBots({ bots: read.value })
      : BotPageMessage.FailedLoadParleyBots({ absent: read.absent })
  }),
)

/** Has lasso make the bot's parley inbox and write it into the folder's `.mcp.json`. */
export const ConnectBot = Command.make(
  "bot/ConnectBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await connectBot(name)
      return done.ok
        ? BotPageMessage.SucceededConnectBot({ parley: done.value.parley })
        : BotPageMessage.FailedConnectBot({ reason: done.reason })
    }),
)

export const StartBot = Command.make(
  "bot/StartBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await startBot(name)
      return BotPageMessage.CompletedStartBot({ reason: done.ok ? null : done.reason })
    }),
)

/** Moves a bot on this machine into its own sandbox (move_bot_to_sandbox). */
export const MoveBot = Command.make("bot/MoveBot", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const done = await moveToSandbox(name)
    return BotPageMessage.CompletedSaveBot({
      text: `${name} moves into lasso-bot-${name}.`,
      reason: done.ok ? null : done.reason,
    })
  }),
)

/** Saves the bot's whole spec; `text` is what to say once it is saved. */
export const SaveBot = Command.make(
  "bot/SaveBot",
  { args: { spec: BotSpec, text: Schema.String } },
  ({ spec, text }) =>
    Effect.promise(async () => {
      const done = await saveBot(spec)
      return BotPageMessage.CompletedSaveBot({ text, reason: done.ok ? null : done.reason })
    }),
)

export const DeleteBot = Command.make(
  "bot/DeleteBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await deleteBot(name)
      return BotPageMessage.CompletedDeleteBot({ reason: done.ok ? null : done.reason })
    }),
)

const BotPageProps = Schema.Struct({
  bot: Bot,
  tab: BotTab,
  /** The thread the URL names. */
  thread: Schema.NullOr(Schema.String),
  /** The bot's live terminal, while it runs. */
  terminal: Schema.NullOr(Terminal),
  /** The asks the shell holds: open, or dropped a moment ago. */
  asks: Schema.Array(Ask),
  state: BotState,
  /** Where it runs, in words. */
  where: Schema.String,
  /** The phone layout: the tabs move into the ⋯ menu and the threads into a drawer. */
  narrow: Schema.Boolean,
  threadsOpen: Schema.Boolean,
  now: Schema.Number,
  /** The model profiles the settings hold, by name. */
  profiles: Schema.Array(Schema.String),
  /** The terminal's colours and font, as the theme paints them. */
  painting: Schema.optional(Schema.String),
})

const BotPageModel = Schema.Struct({
  /** Whether lasso has a parley at all; not known until it first answers. */
  parley: Schema.Literals(["unknown", "absent", "present"]),
  /** The bot's inbox in parley, when it has one. */
  inbox: Schema.NullOr(BotInfo),
  connecting: Schema.Boolean,
  starting: Schema.Boolean,
  /** The settings on their way to the server, shown meanwhile. */
  saving: Schema.NullOr(BotSpec),
  /** Waiting for the second press: moving into a sandbox, or deleting. */
  confirming: Schema.NullOr(Schema.Literals(["move", "delete"])),
  error: Schema.NullOr(Schema.String),
})
type BotPageModel = typeof BotPageModel.Type

const tabNames: Readonly<Record<BotTab, string>> = {
  threads: "Chat",
  jobs: "Jobs",
  terminal: "Terminal",
  setup: "Setup",
}
const tabs: ReadonlyArray<BotTab> = ["threads", "jobs", "terminal", "setup"]

/** The sandbox a bot runs in, or would. */
const sandboxOf = (bot: BotSpec) => bot.machine ?? `lasso-bot-${bot.name}`

const noFallbacks = "none"

/**
 * A bot's page is its chat. The header is one row: its name, what it is and
 * where it runs, a toggle to its jobs, terminal and setup, and the ⋯ menu
 * (Restart, Stop). A stopped bot offers Start as its one primary.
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
      parley: "unknown",
      inbox: null,
      connecting: false,
      starting: false,
      saving: null,
      confirming: null,
      error: null,
    }).run(LoadParleyBots.make()),
  update: {
    SucceededLoadParleyBots: ($, { bots }) =>
      $.evolve({
        parley: "present",
        inbox: bots.find((one) => one.name === $.props.bot.name) ?? null,
      }),
    // No parley, or one that is not answering: either way there is no chat to show now.
    FailedLoadParleyBots: ($, { absent }) =>
      $.evolve({ parley: (was) => (absent ? "absent" : was === "unknown" ? "present" : was) }),
    ChangedPresence: ($, { connected, lastSeen }) =>
      $.evolve({
        inbox: (inbox) =>
          inbox === null
            ? null
            : lastSeen === null
              ? { ...inbox, connected }
              : { ...inbox, connected, last_seen_at: lastSeen },
      }),
    ClickedConnect: ($) =>
      $.model.connecting
        ? $.model
        : $.evolve({ connecting: true, error: null }).run(
            ConnectBot.make({ name: $.props.bot.name }),
          ),
    SucceededConnectBot: ($, { parley }) =>
      $.evolve({ connecting: false })
        .run(LoadParleyBots.make())
        .emit(BotPageEvents.ChangedBot())
        .emit(
          BotPageEvents.Noticed({
            text: parley
              ? `${$.props.bot.name} has a parley inbox. It loads it at its next start.`
              : "Nothing was connected: this lasso has no parley.",
          }),
        ),
    FailedConnectBot: ($, { reason }) => $.evolve({ connecting: false, error: reason }),
    ClickedStart: ($) =>
      $.model.starting
        ? $.model
        : $.evolve({ starting: true, error: null }).run(StartBot.make({ name: $.props.bot.name })),
    CompletedStartBot: ($, { reason }) =>
      reason === null
        ? $.evolve({ starting: false })
            .emit(BotPageEvents.ChangedBot())
            .emit(BotPageEvents.Noticed({ text: `Starting ${$.props.bot.name}.` }))
        : $.evolve({ starting: false, error: reason }),
    ClickedMore: ($, { x, y, folded }) => $.emit(BotPageEvents.OpenedMenu({ x, y, folded })),
    ClickedToggleThreads: ($) => $.emit(BotPageEvents.ToggledThreads()),
    ToggledOwnMcp: ($, { on }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({
            saving: specWith($.props.bot, { ownMcpOnly: on }),
            error: null,
            confirming: null,
          }).run(
            SaveBot.make({
              spec: specWith($.props.bot, { ownMcpOnly: on }),
              text: on ? "own MCP servers only." : "every connector you have, too.",
            }),
          ),
    ToggledAutostart: ($, { on }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({
            saving: specWith($.props.bot, { autostart: on }),
            error: null,
            confirming: null,
          }).run(
            SaveBot.make({
              spec: specWith($.props.bot, { autostart: on }),
              text: on ? "lasso keeps it running." : "lasso no longer brings it back.",
            }),
          ),
    PickedProfile: ($, { value }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({
            saving: specWith($.props.bot, { profile: value === "" ? null : value }),
            error: null,
            confirming: null,
          }).run(
            SaveBot.make({
              spec: specWith($.props.bot, { profile: value === "" ? null : value }),
              text:
                value === ""
                  ? "it follows lasso's default profile."
                  : `its fallbacks come from ${value}.`,
            }),
          ),
    ClickedMove: ($) => $.evolve({ confirming: "move" }),
    ClickedCancelMove: ($) => $.evolve({ confirming: null }),
    ClickedConfirmMove: ($) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({
            saving: specWith($.props.bot, { sandbox: true, machine: null }),
            error: null,
            confirming: null,
          }).run(MoveBot.make({ name: $.props.bot.name })),
    CompletedSaveBot: ($, { text, reason }) =>
      reason === null
        ? $.evolve({ saving: null })
            .emit(BotPageEvents.ChangedBot())
            .emit(BotPageEvents.Noticed({ text: `Saved: ${text}` }))
        : $.evolve({ saving: null, error: reason }),
    ClickedDelete: ($) => $.evolve({ confirming: "delete" }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($) =>
      $.evolve({ confirming: null, error: null }).run(DeleteBot.make({ name: $.props.bot.name })),
    CompletedDeleteBot: ($, { reason }) =>
      reason === null
        ? $.run(Router.push(AppRoute, botsRoute).pipe(Command.asNoop))
            .emit(BotPageEvents.ChangedBot())
            .emit(BotPageEvents.Noticed({ text: `Deleted ${$.props.bot.name}. Its folder stays.` }))
        : $.evolve({ error: reason }),
    SettledAskThreads: ($, { ask }) => $.emit(BotPageEvents.SettledAsk({ ask })),
    ToggledThreadsChat: ($) => $.emit(BotPageEvents.ToggledThreads()),
    NoticedJobs: ($, { text }) => $.emit(BotPageEvents.Noticed({ text })),
    NoticedEnv: ($, { text }) => $.emit(BotPageEvents.Noticed({ text })),
    ChangedBotEnv: ($) => $.emit(BotPageEvents.ChangedBot()),
  },
  subscriptions: ({ props, model }) => [
    model.inbox !== null &&
      Subscription.make("presence", props.bot.name, (name) =>
        parleyEvents.pipe(
          Stream.map((event) =>
            event.type === "bot_presence" && event.bot === name
              ? BotPageMessage.ChangedPresence({
                  connected: event.connected,
                  lastSeen: event.last_seen_at ?? null,
                })
              : null,
          ),
          Stream.filter((message) => message !== null),
        ),
      ),
  ],
  view: (h, model) => {
    const { tab, state, where, narrow, threadsOpen, now, asks } = h.props
    const bot: Bot = model.saving === null ? h.props.bot : { ...h.props.bot, ...model.saving }
    const name = bot.name
    const stopped = state === "stopped" || state === "starting"
    const running = !stopped
    const waiting = asks.filter((ask) => ask.bot === name && ask.state === "open").length
    const hasInbox = model.inbox !== null

    const NoInbox = (what: string) =>
      h.div.class("empty work-empty no-inbox").children(
        model.parley === "unknown"
          ? h.p.children("Reading…")
          : model.parley === "absent"
            ? h.p.children(`This lasso has no parley, so ${name} has no ${what}.`)
            : [
                h.p.children(
                  `${name} has no inbox in parley yet, so it has no ${what}. Connect gives it one and writes it into its folder's .mcp.json; it loads it at its next start.`,
                ),
                h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .disabled(model.connecting)
                  .on("click", BotPageMessage.ClickedConnect())
                  .children(model.connecting ? "Connecting…" : "Connect"),
              ],
      )

    const body =
      tab === "threads"
        ? hasInbox
          ? ThreadsFace(h, {
              key: name,
              props: { bot: name, thread: h.props.thread, asks, threadsOpen, running, now },
              onEmit: {
                SettledAsk: ({ ask }) => BotPageMessage.SettledAskThreads({ ask }),
                ToggledThreads: () => BotPageMessage.ToggledThreadsChat(),
              },
            })
          : h.div.class("work").children(NoInbox("chat"))
        : tab === "jobs"
          ? h.div.class("work work-scroll").children(
              hasInbox
                ? JobsFace(h, {
                    key: name,
                    props: { bot: name, running, now },
                    onEmit: { Noticed: ({ text }) => BotPageMessage.NoticedJobs({ text }) },
                  })
                : NoInbox("jobs"),
            )
          : tab === "terminal"
            ? h.div.class("work bot-terminal").children(
                h.props.terminal !== null && running
                  ? h.div.class("term").children(
                      TerminalPane(h, {
                        key: h.props.terminal.address,
                        props: {
                          address: h.props.terminal.address,
                          watching: false,
                          cols: 0,
                          rows: 0,
                          ...(h.props.painting === undefined ? {} : { painting: h.props.painting }),
                        },
                      }),
                    )
                  : h.p
                      .class("empty work-empty")
                      .children(
                        state === "starting"
                          ? `${name} is starting. Its terminal shows here once it is up.`
                          : `${name} is stopped. Start it to see its terminal.`,
                      ),
              )
            : h.div.class("work work-scroll").children(Setup())

    function Setup() {
      const row = <
        C extends ReadonlyArray<
          string | false | Html.Element<BotPageMessage, never, any, any, any>
        >,
      >(
        term: string,
        ...value: C
      ) => h.div.class("dl-row").children(h.dt.children(term), h.dd.children(value))
      const profile = bot.profile ?? ""
      const known = h.props.profiles.filter((one) => one !== noFallbacks)
      const channels = [bot.channel, ...(bot.channels ?? [])].filter((one) => one !== null)
      const busy = model.saving !== null
      return h.div.class("setup page").children(
        h.section
          .class("setup-section")
          .attr("aria-label", "Where it runs")
          .children(
            h.h2.class("section-label").children("Where it runs"),
            h.dl.class("dl").children(
              row("Folder", h.span.class("mono").children(bot.folder)),
              row(
                "Runs on",
                bot.sandbox
                  ? h.div
                      .class("runs-on")
                      .children(
                        h.span.children(
                          "its own sandbox ",
                          h.span.class("mono").children(sandboxOf(bot)),
                        ),
                        h.span
                          .class("runs-on-why")
                          .children(
                            "An isb sandbox that holds only its folder. Its network and its secrets go through isb, never your home or your keys.",
                          ),
                      )
                  : h.div.class("runs-on").children(
                      h.span.children(
                        h.span.class("mono").children(where),
                        bot.machine === null ? " (host)" : "",
                      ),
                      h.span
                        .class("runs-on-why")
                        .children(
                          `Runs as you on ${where}: it can read your files and reach your network.`,
                        ),
                      model.confirming === "move"
                        ? h.div
                            .class("runs-on-confirm")
                            .attr("role", "group")
                            .attr("aria-label", "Move into a sandbox")
                            .children(
                              h.span.children(
                                `Restart ${name} in a new isb sandbox, `,
                                h.span.class("mono").children(`lasso-bot-${name}`),
                                ", with its folder?",
                              ),
                              h.button
                                .class("button button-small button-primary")
                                .attr("type", "button")
                                .disabled(busy)
                                .on("click", BotPageMessage.ClickedConfirmMove())
                                .children("Move and restart"),
                              h.button
                                .class("button button-small button-quiet")
                                .attr("type", "button")
                                .on("click", BotPageMessage.ClickedCancelMove())
                                .children("Cancel"),
                            )
                        : h.button
                            .class("link-button runs-on-move")
                            .attr("type", "button")
                            .disabled(busy)
                            .on("click", BotPageMessage.ClickedMove())
                            .children("Move into a sandbox"),
                    ),
              ),
              row(
                "Model profile",
                h.select
                  .class("field field-inline")
                  .attr("aria-label", "Model profile")
                  .disabled(busy)
                  .on("change", ({ value }) => BotPageMessage.PickedProfile({ value }))
                  .children(
                    h.option
                      .key("default")
                      .attr("value", "")
                      .selected(profile === "")
                      .children("Follow lasso's default"),
                    known.map((one) =>
                      h.option
                        .key(one)
                        .attr("value", one)
                        .selected(profile === one)
                        .children(one),
                    ),
                    profile !== "" &&
                      profile !== noFallbacks &&
                      !known.includes(profile) &&
                      h.option
                        .key("current")
                        .attr("value", profile)
                        .selected(true)
                        .children(`${profile} (not in the settings)`),
                    h.option
                      .key("none")
                      .attr("value", noFallbacks)
                      .selected(profile === noFallbacks)
                      .children("No fallbacks"),
                  ),
              ),
              row(
                "Channels",
                h.span.class("mono").children(channels.length === 0 ? "none" : channels.join(", ")),
                model.parley === "present" &&
                  !hasInbox &&
                  h.button
                    .class("link-button")
                    .attr("type", "button")
                    .disabled(model.connecting)
                    .on("click", BotPageMessage.ClickedConnect())
                    .children(model.connecting ? " Connecting…" : " Connect to parley"),
              ),
              bot.forwards.length > 0 &&
                row(
                  "Forwards",
                  h.span
                    .class("mono")
                    .children(
                      bot.forwards
                        .map((one) => (typeof one === "number" ? `127.0.0.1:${one}` : one))
                        .join(", "),
                    ),
                ),
            ),
            h.div.class("switches").children(
              Switch(h, {
                on: bot.ownMcpOnly,
                label: "Own MCP servers only",
                hint: "Load only the servers in its folder's .mcp.json, not every connector you have.",
                disabled: busy,
                message: (on) => BotPageMessage.ToggledOwnMcp({ on }),
              }),
              Switch(h, {
                on: bot.autostart,
                label: "Keep it running",
                hint: `Lasso starts it with ${where} and brings it back when it stops.`,
                disabled: busy,
                message: (on) => BotPageMessage.ToggledAutostart({ on }),
              }),
            ),
          ),
        BotPeople(h, { key: name, props: { bot: name, now } }),
        BotMcp(h, { key: name, props: { bot: name } }),
        BotSkills(h, { key: name, props: { bot: name } }),
        BotEnv(h, {
          key: name,
          props: { bot: name, running, now },
          onEmit: {
            Noticed: ({ text }) => BotPageMessage.NoticedEnv({ text }),
            ChangedBot: () => BotPageMessage.ChangedBotEnv(),
          },
        }),
        h.section
          .class("setup-section setup-danger")
          .attr("aria-label", "Delete")
          .children(
            h.h2.class("section-label").children("Delete"),
            model.confirming === "delete"
              ? h.p
                  .class("inline-confirm")
                  .children(
                    `Delete ${name}? Its folder stays.`,
                    h.button
                      .class("button button-small button-primary")
                      .attr("type", "button")
                      .on("click", BotPageMessage.ClickedConfirmDelete())
                      .children("Delete"),
                    h.button
                      .class("button button-small button-quiet")
                      .attr("type", "button")
                      .on("click", BotPageMessage.ClickedKeep())
                      .children("Keep"),
                  )
              : h.p
                  .class("hint")
                  .children(
                    "Lasso forgets the bot; its folder, its store and its threads stay. ",
                    h.button
                      .class("link-button")
                      .attr("type", "button")
                      .on("click", BotPageMessage.ClickedDelete())
                      .children(`Delete ${name}…`),
                  ),
          ),
      )
    }

    return h.div.class("view view-work view-bot").children(
      Bar(h, {
        title: name,
        meta: [
          "Bot",
          where,
          ...(state === "stopped" ? ["stopped"] : state === "starting" ? ["starting"] : []),
          ...(model.inbox !== null && !model.inbox.connected && running ? ["inbox away"] : []),
        ],
        back: narrow ? { href: href(botsRoute), label: "Bots" } : null,
        controls: [
          !narrow &&
            Seg(
              h,
              name,
              tabs.map((one) => ({
                href: href(botRoute(name, one)),
                label: tabNames[one],
                on: tab === one,
              })),
            ),
          tab === "threads" &&
            hasInbox &&
            h.button
              .class("toggle threads-toggle", threadsOpen && "toggle-on")
              .attr("type", "button")
              .attr("aria-expanded", threadsOpen ? "true" : "false")
              .on("click", BotPageMessage.ClickedToggleThreads())
              .children(
                "Threads",
                waiting > 0 &&
                  h.span.class("toggle-count toggle-count-unread").children(String(waiting)),
              ),
          stopped &&
            h.button
              .class("button button-primary button-small")
              .attr("type", "button")
              .disabled(state === "starting" || model.starting)
              .on("click", BotPageMessage.ClickedStart())
              .children(state === "starting" || model.starting ? "Starting" : "Start"),
          // Two ⋯: the header's own width (a container query) shows the folded one only when the toggle does not fit.
          MoreButton(
            h,
            `More for ${name}`,
            (x, y) => BotPageMessage.ClickedMore({ x, y, folded: false }),
            "more-wide",
          ),
          MoreButton(
            h,
            `More for ${name}, with its views`,
            (x, y) => BotPageMessage.ClickedMore({ x, y, folded: true }),
            "more-fold",
          ),
        ],
      }),
      model.error !== null &&
        h.p.class("bot-error text-error").attr("role", "alert").children(model.error),
      model.error === null &&
        typeof bot.error === "string" &&
        bot.error !== "" &&
        h.p.class("bot-error text-error").attr("role", "status").children(bot.error),
      body,
    )
  },
})

/** The bot's whole spec with `change` applied: what `POST /api/bots` takes, without what the list adds. */
const specWith = (bot: Bot, change: Partial<BotSpec>): BotSpec => ({ ...specOf(bot), ...change })
