import { Command, Router, Subscription, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Bot, BotSpec, Terminal } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { Ask, BotInfo } from "../domain/chat.ts"
import { chatEvents } from "../chat/stream.ts"
import { OpenAsk } from "../files/FilesFace.ts"
import { SidebarOpFields, ThreadsFace } from "../chat/ThreadsFace.ts"
import { AppRoute, BotTab, botRoute, botsRoute, href } from "../routes.ts"
import {
  connectBot,
  loadChatBots,
  restartBot,
  saveBot,
  specOf,
  startBot,
  stopBot,
} from "./client.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, ButtonLink, HeaderMenuButton, RemoteLink } from "../ui/Button.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { ModeMenu } from "../ui/ModeMenu.ts"
import { BotPicture } from "../ui/BotPicture.ts"
import { emptyClass, errorClass } from "./parts.ts"
import { BotSettings } from "./Settings.ts"
import { updatedWords } from "../settings/ClaudeUpdatesPanel.ts"

export const BotState = Schema.Literals(["running", "stopped", "needs-you", "starting"])
export type BotState = typeof BotState.Type

export const BotPageMessage = UiSchema.TaggedEnum({
  SucceededLoadChatBots: { bots: Schema.Array(BotInfo) },
  FailedLoadChatBots: { absent: Schema.Boolean },
  ChangedPresence: { connected: Schema.Boolean, lastSeen: Schema.NullOr(Schema.String) },
  ClickedConnect: {},
  SucceededConnectBot: { chat: Schema.Boolean },
  FailedConnectBot: { reason: Schema.String },
  ClickedStart: {},
  CompletedStartBot: { reason: Schema.NullOr(Schema.String) },
  ClickedMore: { x: Schema.Number, y: Schema.Number, folded: Schema.Boolean },
  ClickedToggleThreads: {},
  ClickedSplit: {},
  ClickedSplitMenu: { x: Schema.Number, y: Schema.Number },
  ToggledOwnMcp: { on: Schema.Boolean },
  ToggledAutostart: { on: Schema.Boolean },
  PickedProfile: { value: Schema.String },
  CompletedSaveBot: { text: Schema.String, reason: Schema.NullOr(Schema.String) },
  RequestedDeleteChild: {},
  SettledAskThreads: { ask: Ask },
  ToggledThreadsChat: {},
  SidebarOpThreads: SidebarOpFields,
  OpenedFileImage: { src: Schema.String },
  ShowedFileChild: { path: Schema.NullOr(Schema.String) },
  ChoseTab: { tab: Schema.String },
  ChangedPictureChild: {},
  ClickedRun: { run: Schema.Literals(["stop", "restart"]) },
  CompletedRun: { text: Schema.String, reason: Schema.NullOr(Schema.String) },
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
  /** The Split button: a shell beside its terminal. */
  Split: {},
  /** The Split button's right click, at where it was pressed: which way the shell goes. */
  SplitMenu: { x: Schema.Number, y: Schema.Number },
  /** The sidebar's tab picked or its edge dragged. */
  SidebarOp: SidebarOpFields,
  /** A picture in the bot's Files, to show full size. */
  OpenedImage: { src: Schema.String },
  /** The file its Files show, or null for its tree: the shell's to keep. */
  ShowedFile: { path: Schema.NullOr(Schema.String) },
  /** Chat's word on an ask the person acted on here, so Now updates. */
  SettledAsk: { ask: Ask },
  /** Settings' Delete bot…: the shell asks, in the dialog the rail's Delete… opens. */
  RequestedDelete: {},
  /** The bot was saved, started or restarted: the shell reads /api/bots again. */
  ChangedBot: {},
  /** A line for the shell's notice at the foot. */
  Noticed: { text: Schema.String },
  /** Its picture was set or removed: the shell reads it again everywhere. */
  ChangedPicture: {},
})

/** Reads which bots have an inbox in chat. A lasso with no chat answers 404. */
export const LoadChatBots = Command.make("bot/LoadChatBots", {}, () =>
  Effect.promise(async () => {
    const read = await loadChatBots()
    return read.ok
      ? BotPageMessage.SucceededLoadChatBots({ bots: read.value })
      : BotPageMessage.FailedLoadChatBots({ absent: read.absent })
  }),
)

/** Has lasso make the bot's chat inbox and write it into the folder's `.mcp.json`. */
export const ConnectBot = Command.make(
  "bot/ConnectBot",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const done = await connectBot(name)
      return done.ok
        ? BotPageMessage.SucceededConnectBot({ chat: done.value.chat })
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

export const RunBot = Command.make(
  "bot/RunBotFromHeader",
  { args: { name: Schema.String, run: Schema.Literals(["stop", "restart"]) } },
  ({ name, run }) =>
    Effect.promise(async () => {
      const done = run === "stop" ? await stopBot(name) : await restartBot(name)
      return BotPageMessage.CompletedRun({
        text: `${run === "stop" ? "Stopped" : "Restarting"} ${name}`,
        reason: done.ok ? null : done.reason,
      })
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
  /** Where it runs, in words: its machine's name. */
  where: Schema.String,
  /** How lasso reaches that machine (`via ssh eba-box`); null for this machine. */
  reach: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The phone layout: the tabs move into the ⋯ menu and the threads into a drawer. */
  narrow: Schema.Boolean,
  /** Its session's claude.ai page, while remote control is on. */
  remote: Schema.NullOr(Schema.String),
  /** Bumped when its picture changes, so the image is read again. */
  pictureRev: Schema.Number,
  /** Its terminal's splits: how many are open and where a new one goes; null with no terminal to split. */
  split: Schema.NullOr(Schema.Struct({ kids: Schema.Number, beside: Schema.Boolean })),
  /** The header's buttons that fold into its ⋯ at this width (header.ts botOverflow). */
  folded: Schema.Array(Schema.String),
  threadsOpen: Schema.Boolean,
  /** The right sidebar's width, whether its edge is being dragged, and its tab. */
  sidebarWidth: Schema.Number,
  sidebarDrag: Schema.Boolean,
  sidebarTab: Schema.Literals(["threads", "files"]),
  /** The file its Files show (open_file, or the person's), kept by the shell. */
  sidebarFile: Schema.NullOr(OpenAsk),
  now: Schema.Number,
  /** The model profiles the settings hold, by name. */
  profiles: Schema.Array(Schema.String),
})

const BotPageModel = Schema.Struct({
  /** Whether lasso has a chat at all; not known until it first answers. */
  chat: Schema.Literals(["unknown", "absent", "present"]),
  /** The bot's inbox in chat, when it has one. */
  inbox: Schema.NullOr(BotInfo),
  connecting: Schema.Boolean,
  starting: Schema.Boolean,
  /** A Stop or Restart on its way to the server. */
  running: Schema.NullOr(Schema.Literals(["stop", "restart"])),
  /** The settings on their way to the server, shown meanwhile. */
  saving: Schema.NullOr(BotSpec),
  error: Schema.NullOr(Schema.String),
})
type BotPageModel = typeof BotPageModel.Type

const tabNames: Readonly<Record<BotTab, string>> = {
  threads: "Chat",
  jobs: "Settings",
  terminal: "Terminal",
  setup: "Settings",
}
/** The bot's views in its dropdown: its chat and its terminal. Settings is the gear beside it. */
const tabs: ReadonlyArray<BotTab> = ["threads", "terminal"]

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
  // The bot's own session as a chat, drawn by the App (an agent's Chat view).
  // `activity`: the bot's live activity at the foot of the thread on screen.
  // `terminal`: its terminal with the shells split beside it, drawn by the App as an agent's.
  slots: ["session", "usage", "activity", "terminal"],
}).make({
  init: ($) =>
    $.set({
      chat: "unknown",
      inbox: null,
      connecting: false,
      starting: false,
      running: null,
      saving: null,
      error: null,
    }).run(LoadChatBots.make()),
  update: {
    SucceededLoadChatBots: ($, { bots }) =>
      $.evolve({
        chat: "present",
        inbox: bots.find((one) => one.name === $.props.bot.name) ?? null,
      }),
    // No chat, or one that is not answering: either way there is no chat to show now.
    FailedLoadChatBots: ($, { absent }) =>
      $.evolve({ chat: (was) => (absent ? "absent" : was === "unknown" ? "present" : was) }),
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
    SucceededConnectBot: ($, { chat }) =>
      $.evolve({ connecting: false })
        .run(LoadChatBots.make())
        .emit(BotPageEvents.ChangedBot())
        .emit(
          BotPageEvents.Noticed({
            text: chat
              ? `${$.props.bot.name} is connected to lasso's chat. It loads it at its next start.`
              : "Nothing was connected: this lasso has no chat for bots.",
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
    // The splits are drawn beside the terminal, so the Chat view goes there to show the new one.
    ClickedSplit: ($) =>
      $.props.tab === "terminal"
        ? $.emit(BotPageEvents.Split())
        : $.run(
            Router.push(AppRoute, botRoute($.props.bot.name, "terminal")).pipe(Command.asNoop),
          ).emit(BotPageEvents.Split()),
    ClickedSplitMenu: ($, { x, y }) => $.emit(BotPageEvents.SplitMenu({ x, y })),
    ToggledOwnMcp: ($, { on }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({
            saving: specWith($.props.bot, { ownMcpOnly: on }),
            error: null,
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
          }).run(
            SaveBot.make({
              spec: specWith($.props.bot, { profile: value === "" ? null : value }),
              text:
                value === ""
                  ? "it follows lasso's default profile."
                  : `its fallbacks come from ${value}.`,
            }),
          ),
    CompletedSaveBot: ($, { text, reason }) =>
      reason === null
        ? $.evolve({ saving: null })
            .emit(BotPageEvents.ChangedBot())
            .emit(BotPageEvents.Noticed({ text: `Saved: ${text}` }))
        : $.evolve({ saving: null, error: reason }),
    RequestedDeleteChild: ($) => $.emit(BotPageEvents.RequestedDelete()),
    SettledAskThreads: ($, { ask }) => $.emit(BotPageEvents.SettledAsk({ ask })),
    ToggledThreadsChat: ($) => $.emit(BotPageEvents.ToggledThreads()),
    OpenedFileImage: ($, { src }) => $.emit(BotPageEvents.OpenedImage({ src })),
    ShowedFileChild: ($, { path }) => $.emit(BotPageEvents.ShowedFile({ path })),
    SidebarOpThreads: ($, op) =>
      $.emit(BotPageEvents.SidebarOp({ op: op.op, tab: op.tab, value: op.value })),
    ClickedRun: ($, { run }) =>
      $.model.running !== null
        ? $.model
        : $.evolve({ running: run, error: null }).run(RunBot.make({ name: $.props.bot.name, run })),
    CompletedRun: ($, { text, reason }) =>
      reason !== null
        ? $.evolve({ running: null, error: reason })
        : $.evolve({ running: null }).emit(
            BotPageEvents.ChangedBot(),
            BotPageEvents.Noticed({ text }),
          ),
    ChangedPictureChild: ($) => $.emit(BotPageEvents.ChangedPicture()),
    ChoseTab: ($, { tab }) =>
      (tabs as ReadonlyArray<string>).includes(tab)
        ? $.run(
            Router.push(AppRoute, botRoute($.props.bot.name, tab as BotTab)).pipe(Command.asNoop),
          )
        : $.model,
    NoticedJobs: ($, { text }) => $.emit(BotPageEvents.Noticed({ text })),
    NoticedEnv: ($, { text }) => $.emit(BotPageEvents.Noticed({ text })),
    ChangedBotEnv: ($) => $.emit(BotPageEvents.ChangedBot()),
  },
  subscriptions: ({ props, model }) => [
    model.inbox !== null &&
      Subscription.make("presence", props.bot.name, (name) =>
        chatEvents.pipe(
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
    const { state, where, narrow, threadsOpen, now, asks, folded } = h.props
    // A phone shows a bot as its chat only: a terminal does not work well there.
    const tab = narrow && h.props.tab === "terminal" ? "threads" : h.props.tab
    const reach = h.props.reach ?? null
    const bot: Bot = model.saving === null ? h.props.bot : { ...h.props.bot, ...model.saving }
    const name = bot.name
    const stopped = state === "stopped" || state === "starting"
    const running = !stopped
    const hasInbox = model.inbox !== null

    const NoInbox = (what: string) =>
      h.div
        .class(
          "empty work-empty no-inbox flex max-w-prose flex-col items-start gap-3 text-13 text-muted",
        )
        .children(
          model.chat === "absent"
            ? h.p.children(`This lasso has no chat for bots, so ${name} has no ${what}.`)
            : [
                h.p.children(
                  `${name} is not connected to lasso's chat yet, so it has no ${what}. Connect writes the connection into its folder's .mcp.json; it loads it at its next start.`,
                ),
                Button(h, {
                  kind: "primary",
                  label: model.connecting ? "Connecting…" : "Connect",
                  pending: model.connecting,
                }).on("click", BotPageMessage.ClickedConnect()),
              ],
        )

    // The bot's chat, or its terminal, beside the right sidebar (Threads, Files).
    const threadsFace = (view: "chat" | "terminal") =>
      // Inferring a slotted child's options against the page's whole message type
      // runs past TypeScript's instantiation depth (TS2589), as the App's BotPage does.
      // @ts-expect-error TS2589
      ThreadsFace(h, {
        key: name,
        props: {
          view,
          bot: name,
          thread: h.props.thread,
          asks,
          threadsOpen,
          running,
          now,
          width: h.props.sidebarWidth,
          dragging: h.props.sidebarDrag,
          tab: h.props.sidebarTab,
          folder: bot.folder,
          machine: bot.machine,
          file: h.props.sidebarFile,
        },
        slots: {
          session: view === "chat" ? h.slots.session : false,
          terminal: view === "terminal" ? terminalWork() : false,
          activity: h.slots.activity,
        },
        onEmit: {
          SettledAsk: ({ ask }) => BotPageMessage.SettledAskThreads({ ask }),
          ToggledThreads: () => BotPageMessage.ToggledThreadsChat(),
          OpenedImage: ({ src }) => BotPageMessage.OpenedFileImage({ src }),
          ShowedFile: ({ path }) => BotPageMessage.ShowedFileChild({ path }),
          SidebarOp: (op) =>
            BotPageMessage.SidebarOpThreads({ op: op.op, tab: op.tab, value: op.value }),
        },
      })

    const body =
      tab === "threads"
        ? hasInbox
          ? threadsFace("chat")
          : model.chat === "unknown"
            ? // Not known yet whether it has an inbox: its session, or the chat's shape waiting.
              h.div
                .class("work chat relative flex min-h-0 min-w-0 flex-1 bg-plate")
                .children(h.slots.session)
            : h.div
                .class("work chat relative flex min-h-0 min-w-0 flex-1 bg-plate px-page py-6")
                .children(NoInbox("chat"))
        : tab === "jobs" || tab === "setup"
          ? settings()
          : tab === "terminal"
            ? hasInbox
              ? // Docked beside the same sidebar as the chat: the terminal narrows and refits.
                threadsFace("terminal")
              : h.div
                  .class("work bot-terminal relative flex min-h-0 min-w-0 flex-1 bg-plate")
                  .children(terminalWork())
            : settings()

    // The bot's live terminal, or why there is none.
    function terminalWork(): View.Input<BotPageMessage, never> {
      return h.props.terminal !== null && running
        ? // The App's: the terminal and the shells split beside it.
          h.slots.terminal
        : h.p
            .class(emptyClass, "work-empty px-page py-6")
            .children(
              state === "starting"
                ? `${name} is starting. Its terminal shows here once it is up.`
                : `${name} is stopped. Start it to see its terminal.`,
            )
    }

    // Settings, laid out as today's lasso: General, Connections, Jobs, People, Skills,
    // Environment, Launch. /bot/<name>/jobs opens it on Jobs; /setup on General.
    function settings() {
      return BotSettings(h, {
        key: `${name}-${tab}`,
        props: {
          bot,
          tab: tab === "jobs" ? "jobs" : "general",
          state,
          where,
          reach: reach ?? null,
          profiles: h.props.profiles,
          now,
          chat: model.chat,
          connected: hasInbox,
          pictureRev: h.props.pictureRev,
        },
        onEmit: {
          Noticed: ({ text }) => BotPageMessage.NoticedJobs({ text }),
          ChangedBot: () => BotPageMessage.ChangedBotEnv(),
          RequestedConnect: () => BotPageMessage.ClickedConnect(),
          ChangedPicture: () => BotPageMessage.ChangedPictureChild(),
          RequestedDelete: () => BotPageMessage.RequestedDeleteChild(),
        },
      })
    }

    // A line under the header, on a plate of its own: why something failed.
    const notice = (role: "alert" | "status", text: string) =>
      h.p
        .class("bot-error flex-none border-b border-line bg-plate px-page py-2", errorClass)
        .attr("role", role)
        .children(text)

    // data-landing: where the palette's pick puts the keys (FocusLanding).
    const page = h.div
      .class("view view-work view-bot flex h-full min-h-0 flex-col")
      .attr("data-landing", `bot:${h.props.bot.name}`)
    return page.children(
      HeaderBar(h, {
        // The bot itself, picture and name, opens the view last picked for it (Chat or
        // Terminal) from anywhere on its page. It never names Chat: that would overwrite the pick.
        title: h.a
          .class("bot-home flex min-w-0 items-center gap-2 no-underline hover:text-accent")
          .attr("href", href(botRoute(name)))
          .attr("title", name)
          .children(
            h.span
              .class(state === "stopped" && "opacity-50 grayscale")
              .children(BotPicture(h, name, { rev: h.props.pictureRev, size: "head" })),
            h.span.class("min-w-0 truncate-1").children(name),
            // Its state where the eye lands, not only in the grey line after it.
            state === "stopped"
              ? Tag(h, "Stopped", { hook: "bot-state" })
              : state === "starting"
                ? Tag(h, "Starting", { tone: "accent", hook: "bot-state" })
                : false,
          ),
        titleText: name,
        meta: [
          "Bot",
          where,
          ...(running && bot.claudeCode?.running ? [claudeCodeLine(bot.claudeCode)] : []),
          ...(model.inbox !== null && !model.inbox.connected && running ? ["inbox away"] : []),
        ],
        back: narrow ? { href: href(botsRoute), label: "Bots" } : null,
        controls: [
          // One group: the views (Chat or Terminal, and the gear for Settings) never fold;
          // the actions fold into the ⋯ at its end, least used first, when they do not fit.
          !narrow &&
            ModeMenu(h, {
              key: "mode",
              props: {
                label: name,
                current: tab === "terminal" ? "terminal" : "threads",
                items: tabs.map((one) => ({ value: one, label: tabNames[one] })),
              },
              onEmit: {
                Chose: ({ value }) => BotPageMessage.ChoseTab({ tab: value }),
              },
            }),
          // The sidebar's toggle is the footer's; a phone, with no footer toggle, keeps one here.
          narrow &&
            hasInbox &&
            Button(h, {
              kind: "icon",
              icon: "threads",
              ariaLabel: "Threads",
              pressed: threadsOpen,
              hook: "toggle threads-toggle",
            })
              .attr("aria-keyshortcuts", "Meta+Backslash Control+Backslash")
              .attr("title", `${threadsOpen ? "Hide" : "Show"} the threads and files (⌘\\)`)
              .attr("aria-expanded", threadsOpen ? "true" : "false")
              .on("click", BotPageMessage.ClickedToggleThreads()),
          // A shell beside its terminal, as an agent's Split; a phone has no terminal to split beside.
          h.props.split !== null &&
            running &&
            !narrow &&
            !folded.includes("split") &&
            Button(h, {
              // With shells open it carries their count, as an agent's does.
              kind: h.props.split.kids > 0 ? "secondary" : "icon",
              icon: h.props.split.beside ? "beside" : "below",
              hook: "toggle split-toggle",
              ariaLabel: h.props.split.kids > 0 ? `Split, ${h.props.split.kids} open` : "Split",
              ...(h.props.split.kids > 0 ? { label: String(h.props.split.kids) } : {}),
            })
              .attr("aria-keyshortcuts", "Meta+D Control+D")
              .attr(
                "title",
                `Split: a terminal ${h.props.split.beside ? "beside" : "below"} · right-click for more`,
              )
              .on("click", BotPageMessage.ClickedSplit())
              .on("contextmenu", ({ x, y }) => BotPageMessage.ClickedSplitMenu({ x, y }), {
                preventDefault: true,
              }),
          h.props.remote !== null && !folded.includes("remote") && RemoteLink(h, h.props.remote),
          !folded.includes("run") &&
            (stopped
              ? Button(h, {
                  kind: "icon",
                  icon: "start",
                  hook: "bot-start",
                  ariaLabel: state === "starting" || model.starting ? "Starting" : "Start",
                  pending: model.starting,
                })
                  .attr("title", state === "starting" || model.starting ? "Starting" : "Start")
                  .disabled(state === "starting" || model.starting)
                  .on("click", BotPageMessage.ClickedStart())
              : Button(h, {
                  kind: "icon",
                  icon: "stop",
                  hook: "bot-stop",
                  ariaLabel: model.running === "stop" ? "Stopping" : "Stop",
                  pending: model.running === "stop",
                })
                  .attr("title", model.running === "stop" ? "Stopping" : "Stop")
                  .disabled(model.running !== null)
                  .on("click", BotPageMessage.ClickedRun({ run: "stop" }))),
          !stopped &&
            !folded.includes("restart") &&
            Button(h, {
              kind: "icon",
              icon: "restart",
              hook: "bot-restart",
              ariaLabel: model.running === "restart" ? "Restarting" : "Restart",
              pending: model.running === "restart",
            })
              .attr("title", model.running === "restart" ? "Restarting" : "Restart")
              .disabled(model.running !== null)
              .on("click", BotPageMessage.ClickedRun({ run: "restart" })),
          !folded.includes("settings") &&
            ButtonLink(h, href(botRoute(name, "setup")), {
              kind: "icon",
              icon: "gear",
              ariaLabel: "Settings",
              pressed: tab === "setup" || tab === "jobs",
            }),
          // The menu holds every action but the view.
          folded.length > 0 &&
            HeaderMenuButton(h, `More for ${name}`, (x, y) =>
              // The header's ⋯ always: its own target, apart from the rail row's menu.
              BotPageMessage.ClickedMore({ x, y, folded: true }),
            ),
        ],
      }),
      // A phone's usage bar, on its chat only.
      tab === "threads" && h.slots.usage,
      model.error !== null && notice("alert", model.error),
      model.error === null &&
        typeof bot.error === "string" &&
        bot.error !== "" &&
        notice("status", bot.error),
      body,
    )
  },
})

/**
 * Its Claude Code as the daily update check last read it: "Claude Code
 * 2.1.332 · updated from 2.1.326 on Nov 29 at 04:00", the update only while it is
 * the version it runs.
 */
export const claudeCodeLine = (code: NonNullable<Bot["claudeCode"]>): string => {
  const updated = code.updated && code.updated.to === code.running ? code.updated : null
  return `Claude Code ${code.running}${updated ? ` · ${updatedWords(updated)}` : ""}`
}

/** The bot's whole spec with `change` applied: what `POST /api/bots` takes, without what the list adds. */
const specWith = (bot: Bot, change: Partial<BotSpec>): BotSpec => ({ ...specOf(bot), ...change })
