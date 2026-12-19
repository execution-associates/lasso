// A bot's settings, laid out as today's lasso lays them out
// (src/web/src/components/BotSettings.tsx): a head with the bot, its state
// and a close; a strip of tabs in the same order, General, Connections,
// Jobs, People, Skills, Environment, Alerts, Launch; fields labelled above, two by
// two where they fit; and at the foot of the tabs that edit the bot itself,
// Delete bot…, Save & restart and Save, its fields a draft until saved.
// Today's Talk, Instructions and avatar have nothing behind them here yet,
// so they are not drawn.
import { Command, Mount, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Bot, BotSpec } from "@lasso/protocol"
import { Effect, Queue, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { JobsFace } from "../chat/JobsFace.ts"
import { botRoute, href, settingsRoute } from "../routes.ts"
import { Switch } from "../ui.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { restartBot, saveBot, specOf, startBot, stopBot } from "./client.ts"
import { Mark } from "./parts.ts"
import { BotPicture } from "../ui/BotPicture.ts"
import { BotConnections } from "./Connections.ts"
import { GrantEditor } from "../gateway/Grants.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { BotAlerts } from "./Alerts.ts"
import { BotEnv, BotPeople, BotSkills } from "./Sections.ts"

export const SettingsTab = Schema.Literals([
  "general",
  "connections",
  "jobs",
  "people",
  "skills",
  "environment",
  "alerts",
  "launch",
])
export type SettingsTab = typeof SettingsTab.Type

const tabNames: Readonly<Record<SettingsTab, string>> = {
  general: "General",
  connections: "Connections",
  jobs: "Jobs",
  people: "People",
  skills: "Skills",
  environment: "Environment",
  alerts: "Alerts",
  launch: "Launch",
}
const tabs = SettingsTab.literals

/** The tabs whose fields are the bot's own, saved from the foot. */
const draftTabs: ReadonlyArray<SettingsTab> = ["general", "connections", "launch"]

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const
/** omp's --thinking ladder (the server's harness.ts), which an omp bot's effort is. */
export const ompEfforts = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "auto",
] as const
export const harnesses = ["claude", "omp"] as const
const harnessNames: Readonly<Record<(typeof harnesses)[number], string>> = {
  claude: "Claude Code",
  omp: "Oh My Pi (omp)",
}
export const permissionModes = ["default", "acceptEdits", "plan", "bypassPermissions"] as const

const Draft = Schema.Struct({
  folder: Schema.String,
  harness: Schema.Literals(harnesses),
  model: Schema.String,
  profile: Schema.String,
  effort: Schema.String,
  permissionMode: Schema.String,
  /** Every other argument for claude, one a line. */
  args: Schema.String,
  ownMcpOnly: Schema.Boolean,
  pushViaLasso: Schema.Boolean,
  autostart: Schema.Boolean,
  /** Every server its launch passes as a channel, its main one included. */
  channels: Schema.Array(Schema.String),
})
export type Draft = typeof Draft.Type

/** A flag's value in claude's arguments, as `--flag value` or `--flag=value`, and the rest. */
const takeFlag = (args: ReadonlyArray<string>, flag: string) => {
  let value = ""
  const rest: Array<string> = []
  for (let i = 0; i < args.length; i++) {
    const one = args[i]!
    if (one === flag && i + 1 < args.length) value = args[++i]!
    else if (one.startsWith(`${flag}=`)) value = one.slice(flag.length + 1)
    else rest.push(one)
  }
  return { value, rest }
}

export const draftOf = (bot: Bot): Draft => {
  const effort = takeFlag(bot.args, "--effort")
  const mode = takeFlag(effort.rest, "--permission-mode")
  return {
    folder: bot.folder,
    harness: bot.harness ?? "claude",
    model: bot.model ?? "",
    profile: bot.profile ?? "",
    effort: effort.value,
    permissionMode: mode.value,
    args: mode.rest.join("\n"),
    ownMcpOnly: bot.ownMcpOnly,
    pushViaLasso: bot.pushViaLasso ?? false,
    autostart: bot.autostart,
    channels: [...new Set([...(bot.channel ? [bot.channel] : []), ...(bot.channels ?? [])])],
  }
}

/** The bot's spec with the draft in it: effort and permission mode ride its arguments to claude. */
export const specWith = (bot: Bot, draft: Draft): BotSpec => ({
  ...specOf(bot),
  folder: draft.folder.trim() || bot.folder,
  harness: draft.harness,
  model: draft.model.trim() === "" ? null : draft.model.trim(),
  profile: draft.profile === "" ? null : draft.profile,
  args: [
    ...(draft.effort === "" ? [] : ["--effort", draft.effort]),
    ...(draft.permissionMode === "" ? [] : ["--permission-mode", draft.permissionMode]),
    ...draft.args
      .split("\n")
      .map((one) => one.trim())
      .filter((one) => one !== ""),
  ],
  ownMcpOnly: draft.ownMcpOnly,
  pushViaLasso: draft.pushViaLasso,
  autostart: draft.autostart,
  // Its main channel stays while it is launched; the rest are `channels`.
  channel: bot.channel !== null && draft.channels.includes(bot.channel) ? bot.channel : null,
  channels: draft.channels.filter((one) => one !== bot.channel),
})

const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b)

export const BotSettingsMessage = UiSchema.TaggedEnum({
  PickedTab: { tab: SettingsTab },
  Edited: {
    field: Schema.Literals([
      "folder",
      "harness",
      "model",
      "profile",
      "effort",
      "permissionMode",
      "args",
    ]),
    value: Schema.String,
  },
  ToggledOwnMcp: {},
  ToggledPushViaLasso: {},
  ToggledAutostart: {},
  ToggledChannel: { server: Schema.String },
  ClickedSave: { restart: Schema.Boolean },
  CompletedSave: { restart: Schema.Boolean, reason: Schema.NullOr(Schema.String) },
  ClickedDelete: {},
  ClickedRun: { run: Schema.Literals(["start", "stop", "restart"]) },
  CompletedRun: { text: Schema.String, reason: Schema.NullOr(Schema.String) },
  ClickedConnect: {},
  SucceededBrowsers: { names: Schema.Array(Schema.String) },
  NoticedChild: { text: Schema.String },
  UploadedPicture: { reason: Schema.NullOr(Schema.String) },
  ClickedRemovePicture: {},
  RemovedPicture: { reason: Schema.NullOr(Schema.String) },
  ChangedChild: {},
})
const M = BotSettingsMessage

export const BotSettingsEvents = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
  ChangedPicture: {},
  ChangedBot: {},
  RequestedConnect: {},
  /** Delete bot…: the shell asks, in the one dialog the rail's Delete… opens too. */
  RequestedDelete: {},
})

export const SaveSettings = Command.make(
  "bot/SaveSettings",
  { args: { spec: BotSpec, restart: Schema.Boolean } },
  ({ spec, restart }) =>
    Effect.promise(async () => {
      const saved = await saveBot(spec)
      if (!saved.ok) return M.CompletedSave({ restart, reason: saved.reason })
      if (!restart) return M.CompletedSave({ restart, reason: null })
      const restarted = await restartBot(spec.name)
      return M.CompletedSave({ restart, reason: restarted.ok ? null : restarted.reason })
    }),
)

export const RunBot = Command.make(
  "bot/RunBot",
  { args: { name: Schema.String, run: Schema.Literals(["start", "stop", "restart"]) } },
  ({ name, run }) =>
    Effect.promise(async () => {
      const done =
        run === "start"
          ? await startBot(name)
          : run === "stop"
            ? await stopBot(name)
            : await restartBot(name)
      const said = { start: "Starting", stop: "Stopped", restart: "Restarting" }[run]
      return M.CompletedRun({ text: `${said} ${name}`, reason: done.ok ? null : done.reason })
    }),
)

/**
 * The picture picker's file field: each file chosen is sent as it is (PUT
 * /api/bots/<name>/avatar, whose server tells its type by its bytes), and what
 * came of it reported.
 */
export const PicturePicker = Mount.makeStream(
  "BotPicturePicker",
  { args: { name: Schema.String } },
  (node: HTMLInputElement, { name }) =>
    Stream.callback<string | null>(
      Effect.fnUntraced(function* (done) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const chose = async () => {
              const file = node.files?.[0]
              node.value = ""
              if (!file) return
              if (file.size > 2 << 20) return Queue.offerUnsafe(done, "The image is over 2 MB.")
              const answer = await fetch(`/api/bots/${encodeURIComponent(name)}/avatar`, {
                method: "PUT",
                body: file,
              }).catch(() => undefined)
              Queue.offerUnsafe(
                done,
                answer === undefined
                  ? "lasso did not answer."
                  : answer.ok
                    ? null
                    : await answer.text(),
              )
            }
            node.addEventListener("change", chose)
            return () => node.removeEventListener("change", chose)
          }),
          (stop) => Effect.sync(stop),
        )
      }),
    ),
)

export const RemovePicture = Command.make(
  "bot/RemovePicture",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/bots/${encodeURIComponent(name)}/avatar`)
      return M.RemovedPicture({ reason: answer.ok ? null : answer.reason })
    }),
)

/** The browsers given to this bot, by name. */
export const LoadBotBrowsers = Command.make(
  "bot/LoadBotBrowsers",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("GET", "/api/browsers")
      if (!answer.ok) return M.SucceededBrowsers({ names: [] })
      const browsers = ((answer.body as { browsers?: unknown }).browsers ?? []) as ReadonlyArray<{
        name?: unknown
        grants?: unknown
      }>
      return M.SucceededBrowsers({
        names: browsers
          .filter((one) => Array.isArray(one.grants) && one.grants.includes(name))
          .map((one) => String(one.name)),
      })
    }),
)

const BotSettingsProps = Schema.Struct({
  bot: Bot,
  /** The tab the URL opened on. */
  tab: SettingsTab,
  state: Schema.Literals(["running", "stopped", "needs-you", "starting"]),
  where: Schema.String,
  reach: Schema.NullOr(Schema.String),
  profiles: Schema.Array(Schema.String),
  now: Schema.Number,
  /** Its link to lasso's chat: whether lasso has a chat, and the bot an inbox in it. */
  chat: Schema.Literals(["unknown", "absent", "present"]),
  connected: Schema.Boolean,
  /** Bumped when its picture changes, so the image is read again. */
  pictureRev: Schema.Number,
})

const BotSettingsModel = Schema.Struct({
  tab: SettingsTab,
  draft: Draft,
  /** The draft as last saved, to tell an edit. */
  base: Draft,
  saving: Schema.Boolean,
  browsers: Schema.NullOr(Schema.Array(Schema.String)),
  error: Schema.NullOr(Schema.String),
})

const stateWords = {
  running: "Running",
  stopped: "Stopped",
  "needs-you": "Needs you",
  starting: "Starting",
} as const
const stateMark = {
  running: "running",
  stopped: "quiet",
  "needs-you": "needs-you",
  starting: "working",
} as const

export const BotSettings = Html.component({
  name: "BotSettings",
  props: BotSettingsProps,
  model: BotSettingsModel,
  message: BotSettingsMessage,
  events: BotSettingsEvents,
  restore: false,
}).make({
  init: ($) => {
    const draft = draftOf($.props.bot)
    return $.set({
      tab: $.props.tab,
      draft,
      base: draft,
      saving: false,
      browsers: null,
      error: null,
    }).run(LoadBotBrowsers.make({ name: $.props.bot.name }))
  },
  update: {
    PickedTab: ($, { tab }) => $.evolve({ tab }),
    Edited: ($, { field, value }) =>
      $.evolve({
        draft: (draft) =>
          field === "harness"
            ? { ...draft, harness: value === "omp" ? "omp" : "claude" }
            : { ...draft, [field]: value },
      }),
    ToggledOwnMcp: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, ownMcpOnly: !draft.ownMcpOnly }) }),
    ToggledPushViaLasso: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, pushViaLasso: !draft.pushViaLasso }) }),
    ToggledAutostart: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, autostart: !draft.autostart }) }),
    ToggledChannel: ($, { server }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          channels: draft.channels.includes(server)
            ? draft.channels.filter((one) => one !== server)
            : [...draft.channels, server],
        }),
      }),
    ClickedSave: ($, { restart }) =>
      $.model.saving || same($.model.draft, $.model.base)
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveSettings.make({ spec: specWith($.props.bot, $.model.draft), restart }),
          ),
    CompletedSave: ($, { restart, reason }) =>
      reason !== null
        ? $.evolve({ saving: false, error: reason })
        : $.evolve({ saving: false, base: $.model.draft }).emit(
            BotSettingsEvents.ChangedBot(),
            BotSettingsEvents.Noticed({
              text: `${$.props.bot.name} saved${restart ? " and restarting" : ""}`,
            }),
          ),
    ClickedDelete: ($) => $.emit(BotSettingsEvents.RequestedDelete()),
    ClickedRun: ($, { run }) => $.run(RunBot.make({ name: $.props.bot.name, run })),
    CompletedRun: ($, { text, reason }) =>
      reason !== null
        ? $.evolve({ error: reason })
        : $.emit(BotSettingsEvents.ChangedBot(), BotSettingsEvents.Noticed({ text })),
    ClickedConnect: ($) => $.emit(BotSettingsEvents.RequestedConnect()),
    SucceededBrowsers: ($, { names }) => $.evolve({ browsers: [...names] }),
    NoticedChild: ($, { text }) => $.emit(BotSettingsEvents.Noticed({ text })),
    UploadedPicture: ($, { reason }) =>
      reason !== null
        ? $.evolve({ error: reason })
        : $.evolve({ error: null }).emit(
            BotSettingsEvents.ChangedPicture(),
            BotSettingsEvents.Noticed({ text: `${$.props.bot.name}'s picture is set` }),
          ),
    ClickedRemovePicture: ($) => $.run(RemovePicture.make({ name: $.props.bot.name })),
    RemovedPicture: ($, { reason }) =>
      reason !== null
        ? $.evolve({ error: reason })
        : $.emit(
            BotSettingsEvents.ChangedPicture(),
            BotSettingsEvents.Noticed({ text: `${$.props.bot.name}'s picture is removed` }),
          ),
    ChangedChild: ($) => $.emit(BotSettingsEvents.ChangedBot()),
  },
  view: (h, model) => {
    const { bot, state, where, reach, now } = h.props
    const name = bot.name
    const running = state === "running" || state === "needs-you"
    const { draft } = model
    const dirty = !same(draft, model.base)
    // A field: its label above it, as today's settings lay them out.
    const field = (id: string, label: string, ...control: View.Children<any, never>) =>
      h.div
        .key(id)
        .class("bot-field flex min-w-0 flex-col gap-1")
        .children(
          h.label.class("text-12 font-medium text-strong").attr("for", h.id(id)).children(label),
          ...control,
        )
    const text = (id: string, key: "folder" | "model", placeholder: string) =>
      h.input
        .id(h.id(id))
        .class(fieldClass("font-mono"))
        .attr("spellcheck", "false")
        .attr("autocomplete", "off")
        .attr("placeholder", placeholder)
        .value(draft[key])
        .on("input", ({ value }) => M.Edited({ field: key, value }))
    const select = (
      id: string,
      key: "profile" | "effort" | "permissionMode" | "harness",
      first: string | null,
      options: ReadonlyArray<string>,
      label: (one: string) => string = (one) => one,
    ) =>
      h.select
        .id(h.id(id))
        .class(fieldClass())
        .on("change", ({ value }) => M.Edited({ field: key, value }))
        .children(
          first !== null &&
            h.option
              .key("")
              .attr("value", "")
              .selected(draft[key] === "")
              .children(first),
          options.map((one) =>
            h.option
              .key(one)
              .attr("value", one)
              .selected(draft[key] === one)
              .children(label(one)),
          ),
          draft[key] !== "" &&
            !options.includes(draft[key]) &&
            h.option.key("other").attr("value", draft[key]).selected(true).children(draft[key]),
        )
    const grid = (...cells: View.Children<any, never>) =>
      h.div.class("grid grid-cols-2 gap-x-4 gap-y-4 max-md:grid-cols-1").children(...cells)
    const section = (title: string, ...body: View.Children<any, never>) =>
      h.section
        .class("bot-section flex flex-col gap-3")
        .attr("aria-label", title)
        .children(h.h3.class("text-13 font-medium text-strong").children(title), ...body)

    const picture = field(
      "picture",
      "Picture",
      h.div.class("flex items-center gap-3").children(
        h.label
          .class("cursor-pointer")
          .attr("title", "Choose a picture")
          .children(
            BotPicture(h, name, { rev: h.props.pictureRev, size: "large" }),
            h.input
              .id(h.id("picture"))
              .class("sr-only")
              .attr("type", "file")
              .attr("accept", "image/png,image/jpeg,image/webp,image/gif")
              .attr("aria-label", "Choose a picture")
              .onMount(
                PicturePicker({ name }).pipe(Mount.map((reason) => M.UploadedPicture({ reason }))),
              ),
          ),
        Button(h, { kind: "icon", icon: "close", ariaLabel: "Remove the picture" }).on(
          "click",
          M.ClickedRemovePicture(),
        ),
        Hint(h, "Click it to choose a picture: PNG, JPEG, WebP or GIF, up to 2 MB."),
      ),
    )

    const omp = draft.harness === "omp"
    const general = () =>
      h.div.class("flex flex-col gap-4").children(
        picture,
        grid(
          field("folder", "Folder", text("folder", "folder", "~/bots/name")),
          field(
            "harness",
            "Runs",
            select("harness", "harness", null, harnesses, (one) =>
              one === "claude" || one === "omp" ? harnessNames[one] : one,
            ),
            Hint(
              h,
              omp
                ? "Its first omp start brings its Claude Code conversation over; its channel servers push through lasso."
                : "Claude Code, with its channels.",
            ),
          ),
          field(
            "model",
            "Model",
            text("model", "model", omp ? "omp's default (provider/id)" : "Claude Code's default"),
          ),
          field(
            "effort",
            "Thinking effort",
            select("effort", "effort", "default", omp ? ompEfforts : efforts),
          ),
          field(
            "permission",
            "Permission mode",
            select("permission", "permissionMode", "default", permissionModes),
            Hint(
              h,
              omp
                ? "omp takes only bypassPermissions (its --auto-approve); the others ask as omp does."
                : "bypassPermissions runs every tool without asking; plan only plans.",
            ),
          ),
        ),
        !omp &&
          field(
            "profile",
            "Model profile",
            select("profile", "profile", "None", h.props.profiles),
            Hint(
              h,
              draft.profile === ""
                ? "Runs on your Claude Code subscription."
                : "Runs with that profile's environment (Settings › Profiles).",
            ),
          ),
        field(
          "args",
          "Extra CLI args",
          h.textarea
            .id(h.id("args"))
            .class(areaClass("font-mono"))
            .attr("rows", "3")
            .attr("spellcheck", "false")
            .attr("placeholder", "--verbose")
            .value(draft.args)
            .on("input", ({ value }) => M.Edited({ field: "args", value })),
          Hint(h, `One a line, given to ${omp ? "omp" : "claude"} as they are.`),
        ),
        // As today's lasso's General ends: whether it is kept running, after a rule.
        h.div.class("border-t border-line pt-4").children(
          Switch(h, {
            on: draft.autostart,
            label: "Keep running",
            hint: `Bring it back on ${bot.machine === null ? "this machine" : where} when its session ends or the machine restarts, resuming the same conversation.`,
            message: M.ToggledAutostart(),
          }),
        ),
      )

    const connections = () =>
      h.div.class("flex flex-col gap-6").children(
        section(
          "Where it runs",
          h.p
            .class("text-13 text-ink")
            .children(
              h.span
                .class("font-mono text-strong")
                .children(bot.machine === null ? "this machine" : where),
              reach !== null ? h.span.class("text-muted").children(` ${reach}`) : "",
            ),
          Hint(
            h,
            bot.machine === null
              ? `Runs as you here, on ${where}: it can read your files and reach your network.`
              : `Its folder, its fnox store and its session are on ${where}, reached over ssh; it reaches lasso through that connection's RemoteForward.`,
          ),
        ),
        section(
          "Channels and tools",
          BotConnections(h, {
            key: name,
            props: {
              bot: name,
              launched: draft.channels,
              running,
              chat: h.props.chat,
              connected: h.props.connected,
            },
            onEmit: {
              ToggledChannel: ({ server }) => M.ToggledChannel({ server }),
              RequestedConnect: () => M.ClickedConnect(),
            },
          }),
          Switch(h, {
            on: draft.ownMcpOnly,
            label: "Only these servers (strict)",
            hint: "Off, it also gets your claude.ai connectors and user-level MCP servers.",
            message: M.ToggledOwnMcp(),
          }),
          Switch(h, {
            on: draft.pushViaLasso,
            label: "Channels push through lasso",
            hint: "Its mail, Mattermost and other channel servers hand each event to lasso, which gives it to this bot's own session once, never to a second session in its folder. Servers that cannot push keep working as channels.",
            message: M.ToggledPushViaLasso(),
          }),
        ),
        section(
          "MCP gateway",
          Hint(
            h,
            "Lasso serves these servers through its gateway. A tick saves at once. Restart the bot to apply changes.",
          ),
          GrantEditor(h, { key: name, props: { bot: name, principals: [], show: "server" } }),
        ),
        section(
          "Browsers",
          model.browsers === null
            ? Loading(h, "Loading the browsers…")
            : h.p
                .class("text-13 text-ink")
                .children(
                  model.browsers.length === 0
                    ? "No browser is given to it."
                    : `Given: ${model.browsers.join(", ")}.`,
                ),
          h.div.children(
            ButtonLink(h, href(settingsRoute("browsers")), {
              kind: "link",
              label: "Settings › Browsers",
            }),
          ),
        ),
      )

    const launch = () =>
      h.div
        .class("flex flex-col gap-6")
        .children(
          section(
            "Running",
            h.div
              .class("flex flex-wrap gap-2")
              .children(
                running || state === "starting"
                  ? [
                      Button(h, { label: "Restart" }).on("click", M.ClickedRun({ run: "restart" })),
                      Button(h, { label: "Stop" }).on("click", M.ClickedRun({ run: "stop" })),
                    ]
                  : Button(h, { kind: "primary", label: "Start" }).on(
                      "click",
                      M.ClickedRun({ run: "start" }),
                    ),
              ),
          ),
          section(
            "How it starts",
            h.p
              .class("font-mono text-12 text-ink wrap-anywhere")
              .children(
                [
                  "claude",
                  ...draft.channels.map(
                    (one) => `--dangerously-load-development-channels=server:${one}`,
                  ),
                  ...specWith(bot, draft).args,
                  ...(draft.ownMcpOnly ? ["--strict-mcp-config"] : []),
                ].join(" "),
              ),
            Hint(h, `In ${draft.folder || bot.folder}, with its fnox environment.`),
          ),
        )

    const body = (() => {
      switch (model.tab) {
        case "general":
          return general()
        case "connections":
          return connections()
        case "jobs":
          return JobsFace(h, {
            key: name,
            props: { bot: name, running, now },
            onEmit: { Noticed: ({ text }) => M.NoticedChild({ text }) },
          })
        case "people":
          return BotPeople(h, { key: name, props: { bot: name, now } })
        case "skills":
          return PanelStack(
            h,
            BotSkills(h, { key: name, props: { bot: name } }),
            Panel(
              h,
              {
                title: "Gateway skills",
                description:
                  "Skills lasso serves from Settings › MCP gateway › Skills. A tick saves at once. Restart the bot to apply changes.",
              },
              GrantEditor(h, {
                key: `gateway-${name}`,
                props: { bot: name, principals: [], show: "skill" },
              }),
            ),
          )
        case "environment":
          return BotEnv(h, {
            key: name,
            props: { bot: name, running, now },
            onEmit: {
              Noticed: ({ text }) => M.NoticedChild({ text }),
              ChangedBot: () => M.ChangedChild(),
            },
          })
        case "alerts":
          return BotAlerts(h, {
            key: name,
            props: { bot: name },
            onEmit: { Noticed: ({ text }) => M.NoticedChild({ text }) },
          })
        case "launch":
          return launch()
      }
    })()

    const footed = draftTabs.includes(model.tab)
    return h.div.class("bot-settings work flex min-h-0 flex-1 flex-col bg-plate").children(
      // The head: the bot, its state, a close back to its chat.
      h.div
        .class(
          "bot-settings-head flex h-bar flex-none items-center gap-2 border-b border-line px-3",
        )
        .children(
          BotPicture(h, name, { rev: h.props.pictureRev, size: "head" }),
          h.h2
            .class("min-w-0 truncate-1 text-13 font-medium text-strong")
            .children(`${name} settings`),
          h.span
            .class("ml-auto flex items-center gap-2 text-12 text-ink")
            .children(Mark(h, stateMark[state]), stateWords[state]),
          // Closing goes back to the view last picked for the bot, Chat or Terminal.
          ButtonLink(h, href(botRoute(name)), {
            kind: "icon",
            icon: "close",
            ariaLabel: `Back to ${name}`,
          }),
        ),
      // The tabs, in today's order.
      h.div
        .class("bot-settings-tabs flex flex-none gap-1 overflow-x-auto border-b border-line px-2")
        .attr("role", "tablist")
        .attr("aria-label", `${name} settings`)
        .children(
          tabs.map((tab) =>
            h.button
              .key(tab)
              .class(
                "bot-settings-tab -mb-px flex-none cursor-pointer border-b-2 px-3 py-2 text-13",
                tab === model.tab
                  ? "border-accent font-medium text-strong"
                  : "border-transparent text-muted hover:text-strong",
              )
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", tab === model.tab ? "true" : "false")
              .on("click", M.PickedTab({ tab }))
              .children(tabNames[tab]),
          ),
        ),
      h.div
        .class("bot-settings-body min-h-0 flex-1 overflow-y-auto")
        .attr("role", "tabpanel")
        .attr("aria-label", tabNames[model.tab])
        .children(
          h.div
            .class(
              "mx-auto flex w-full flex-col gap-4 px-4 py-4",
              model.tab === "jobs" ? "max-w-page" : "max-w-chat",
            )
            .children(
              model.error !== null &&
                h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
              body,
            ),
        ),
      footed &&
        h.div
          .class(
            "bot-settings-foot flex flex-none flex-wrap items-center gap-2 border-t border-line bg-plate-deep px-3 py-2",
          )
          .children(
            Button(h, { kind: "danger", label: "Delete bot…", hook: "bot-delete" }).on(
              "click",
              M.ClickedDelete(),
            ),
            h.span.class("ml-auto"),
            dirty && h.span.class("text-12 text-muted").children("Unsaved changes"),
            running &&
              Button(h, { label: "Save & restart" })
                .disabled(!dirty || model.saving)
                .on("click", M.ClickedSave({ restart: true })),
            Button(h, {
              kind: "primary",
              label: model.saving ? "Saving…" : "Save",
              pending: model.saving,
            })
              .disabled(!dirty || model.saving)
              .on("click", M.ClickedSave({ restart: false })),
          ),
    )
  },
})
