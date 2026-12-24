import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { listServers } from "../gateway/client.ts"
import {
  changeLogSettings,
  LogKind,
  LogSettings,
  readEventServers,
  readLogSettings,
  setEventServer,
  type Term,
} from "../log/client.ts"
import { kindWords } from "../log/LogPage.ts"
import { href, logRoute } from "../routes.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Switch, SwitchBare } from "../ui/Switch.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine } from "./parts.ts"
import { SettingPage, unread } from "./Setting.ts"

const Server = Schema.Struct({ id: Schema.String, name: Schema.String })
const TermKind = Schema.Literals(["word", "address", "pattern"])

export const LogPanelMessage = UiSchema.TaggedEnum({
  Loaded: {
    settings: LogSettings,
    servers: Schema.Array(Server),
    /** Null when it could not be read: then nothing is said of it. */
    eventsOff: Schema.NullOr(Schema.Array(Schema.String)),
  },
  SetEvents: { server: Schema.String, on: Schema.Boolean },
  SavedEvents: { off: Schema.Array(Schema.String) },
  Failed: { reason: Schema.String },
  /** A change made by a control that needs no Save. */
  Changed: { change: Schema.Unknown },
  Saved: { settings: LogSettings },
  EditedTools: { value: Schema.String },
  SavedTools: {},
  EditedName: { value: Schema.String },
  EditedTerm: { at: Schema.Number, value: Schema.String },
  PickedTerm: { at: Schema.Number, kind: TermKind },
  ClickedAnother: {},
  AddedExclusion: {},
  RemovedExclusion: { name: Schema.String },
})
const M = LogPanelMessage

export const LoadLogSettings = Command.make("settings/LoadLogSettings", {}, () =>
  Effect.promise(async () => {
    const [settings, servers, events] = await Promise.all([
      readLogSettings(),
      listServers(),
      readEventServers(),
    ])
    if (!settings.ok) return M.Failed({ reason: settings.reason })
    return M.Loaded({
      settings: settings.value,
      eventsOff: events.ok ? events.value.off : null,
      servers: servers.ok ? servers.value.servers.map(({ id, name }) => ({ id, name })) : [],
    })
  }),
)
export const ChangeLogSettings = Command.make(
  "settings/ChangeLogSettings",
  { args: { change: Schema.Unknown }, mode: "queue" },
  ({ change }) =>
    Effect.promise(async () => {
      const got = await changeLogSettings(change)
      return got.ok ? M.Saved({ settings: got.value }) : M.Failed({ reason: got.reason })
    }),
)

export const SetEventServer = Command.make(
  "settings/SetEventServer",
  { args: { server: Schema.String, on: Schema.Boolean }, mode: "queue" },
  ({ server, on }) =>
    Effect.promise(async () => {
      const got = await setEventServer(server, on)
      return got.ok ? M.SavedEvents({ off: got.value.off }) : M.Failed({ reason: got.reason })
    }),
)

const Draft = Schema.Struct({
  name: Schema.String,
  terms: Schema.Array(Schema.Struct({ kind: TermKind, value: Schema.String })),
})
const emptyDraft: typeof Draft.Type = { name: "", terms: [{ kind: "word", value: "" }] }
const days = [7, 30, 90, 365] as const
const termWords: Record<Term["kind"], string> = {
  word: "Word or phrase",
  address: "Address or domain",
  pattern: "Text with * for anything",
}
const toolsOf = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((one) => one.trim())
    .filter(Boolean)

/** Settings › Server › Log, as a row: what is kept, in a few words. */
export const LogRow = Html.component({
  name: "LogRow",
  props: Schema.Struct({}),
  model: Schema.Struct({
    summary: Schema.NullOr(Schema.String),
    failed: Schema.Boolean,
  }),
  message: LogPanelMessage,
  restore: false,
}).make({
  init: ($) => $.set({ summary: null, failed: false }).run(LoadLogSettings.make()),
  update: {
    Loaded: ($, { settings }) => {
      const on = LogKind.literals.filter((kind) => settings.kinds[kind])
      return $.evolve({
        summary:
          on.length === 0
            ? "Off"
            : `Keeps ${on.map((kind) => kindWords[kind].word.toLowerCase()).join(", ")}`,
      })
    },
    Failed: ($) => $.evolve({ failed: true }),
    Changed: ($) => $.model,
    Saved: ($) => $.model,
    SetEvents: ($) => $.model,
    SavedEvents: ($) => $.model,
    EditedTools: ($) => $.model,
    SavedTools: ($) => $.model,
    EditedName: ($) => $.model,
    EditedTerm: ($) => $.model,
    PickedTerm: ($) => $.model,
    ClickedAnother: ($) => $.model,
    AddedExclusion: ($) => $.model,
    RemovedExclusion: ($) => $.model,
  },
  view: (h, model) =>
    SettingPage(h, {
      section: "server",
      row: "log",
      summary: model.summary ?? unread(model.failed ? "failed" : null),
    }),
})

/**
 * Settings › Server › Log: which kinds are kept and for how long, which MCP
 * gateway servers' calls are, tools kept by name alone, what is kept out, and
 * the bots that may search all of it. A choice saves as it is made.
 */
export const LogPanel = Html.component({
  name: "LogPanel",
  props: Schema.Struct({ bots: Schema.Array(Schema.String) }),
  model: Schema.Struct({
    settings: Schema.NullOr(LogSettings),
    servers: Schema.Array(Server),
    eventsOff: Schema.NullOr(Schema.Array(Schema.String)),
    error: Schema.NullOr(Schema.String),
    tools: Schema.String,
    draft: Draft,
    adding: Schema.Boolean,
  }),
  message: LogPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      settings: null,
      servers: [],
      eventsOff: null,
      error: null,
      tools: "",
      draft: emptyDraft,
      adding: false,
    }).run(LoadLogSettings.make()),
  update: {
    SetEvents: ($, { server, on }) =>
      $.evolve({ error: null }).run(SetEventServer.make({ server, on })),
    SavedEvents: ($, { off }) =>
      $.evolve({ eventsOff: off }).emit(
        SettingsSectionEvents.Noticed({ text: "Saved whose events are taken." }),
      ),
    Loaded: ($, { settings, servers, eventsOff }) =>
      $.evolve({
        settings,
        servers,
        eventsOff,
        tools: settings.namesOnlyTools.join("\n"),
        error: null,
      }),
    Failed: ($, { reason }) => $.evolve({ error: reason, adding: false }),
    Changed: ($, { change }) => $.evolve({ error: null }).run(ChangeLogSettings.make({ change })),
    Saved: ($, { settings }) => {
      const saved = $.evolve({
        settings,
        error: null,
        ...($.model.adding ? { draft: emptyDraft, adding: false } : {}),
      })
      return saved.emit(SettingsSectionEvents.Noticed({ text: "Saved what the log keeps." }))
    },
    EditedTools: ($, { value }) => $.evolve({ tools: value }),
    SavedTools: ($) =>
      $.evolve({ error: null }).run(
        ChangeLogSettings.make({ change: { namesOnlyTools: toolsOf($.model.tools) } }),
      ),
    EditedName: ($, { value }) => $.evolve({ draft: (draft) => ({ ...draft, name: value }) }),
    EditedTerm: ($, { at, value }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          terms: draft.terms.map((one, i) => (i === at ? { ...one, value } : one)),
        }),
      }),
    PickedTerm: ($, { at, kind }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          terms: draft.terms.map((one, i) => (i === at ? { ...one, kind } : one)),
        }),
      }),
    ClickedAnother: ($) =>
      $.evolve({
        draft: (draft) => ({ ...draft, terms: [...draft.terms, { kind: "word", value: "" }] }),
      }),
    AddedExclusion: ($) => {
      const { settings, draft, adding } = $.model
      const terms = draft.terms.filter((one) => one.value.trim() !== "")
      if (settings === null || adding || terms.length === 0) return $.model
      const name = draft.name.trim() || terms.map((one) => one.value.trim()).join(" + ")
      return $.evolve({ adding: true, error: null }).run(
        ChangeLogSettings.make({
          change: {
            addExclusion: { name, terms },
          },
        }),
      )
    },
    RemovedExclusion: ($, { name }) =>
      $.run(
        ChangeLogSettings.make({
          change: {
            removeExclusion: name,
          },
        }),
      ),
  },
  view: (h, model) => {
    const error = model.error !== null && ErrorLine(h, model.error)
    const { settings, draft } = model
    if (settings === null)
      return Panel(
        h,
        { title: "Log" },
        error,
        model.error === null && Loading(h, "Loading what the log keeps…"),
      )
    const keepOf = (id: string) =>
      settings.servers[id] ?? (settings.serversDefault === "all" ? "full" : "off")
    const calls = settings.kinds.tool_call
    return PanelStack(
      h,
      error,
      Panel(
        h,
        {
          title: "Kinds",
          hook: "log-kinds",
          description: "What passes through throne and is kept, searchable by you and your agents.",
          actions: [ButtonLink(h, href(logRoute), { label: "Open the log" })],
        },
        Form(
          h,
          ...LogKind.literals.map((kind) =>
            FormRow(
              h,
              { label: kindWords[kind].word, key: kind },
              h.div.class("flex min-w-0 flex-1 flex-wrap items-center gap-4").children(
                Switch(h, {
                  on: settings.kinds[kind],
                  label: settings.kinds[kind] ? "Kept" : "Not kept",
                  message: M.Changed({ change: { kinds: { [kind]: !settings.kinds[kind] } } }),
                }),
                h.select
                  .class(fieldClass("max-w-trunc"))
                  .attr("aria-label", `How long ${kindWords[kind].word.toLowerCase()} are kept`)
                  .value(String(settings.keepDays[kind] ?? ""))
                  .on("change", ({ value }) =>
                    M.Changed({
                      change: { keepDays: { [kind]: value === "" ? null : Number(value) } },
                    }),
                  )
                  .children(
                    h.option.key("").attr("value", "").children("Until deleted"),
                    ...[...new Set([...days, settings.keepDays[kind] ?? 90])]
                      .toSorted((a, b) => a - b)
                      .map((n) =>
                        h.option.key(String(n)).attr("value", String(n)).children(`${n} days`),
                      ),
                  ),
              ),
            ),
          ),
        ),
        settings.dropped > 0 &&
          h.p
            .class("text-12 text-warn")
            .children(
              `${settings.dropped} entries were not kept since throne started: they came faster than they could be written.`,
            ),
      ),
      Panel(
        h,
        {
          title: "MCP servers",
          hook: "log-servers",
          description: calls
            ? "Calls agents and bots make through the gateway. Names only keeps who called what and when, never what was sent or answered. Events are what a server can push to agents and bots."
            : "Tool calls are not kept, so neither is any server's.",
        },
        calls &&
          h.div.class("flex flex-col").children(
            h.div.class("flex flex-wrap items-center gap-3 border-b border-line pb-3").children(
              h.span
                .class("min-w-0 flex-1 text-13 text-strong")
                .children("Every server, and any added later"),
              Segmented(h, {
                label: "Every server",
                hook: "log-servers-default",
                items: [
                  {
                    label: "Kept",
                    on: settings.serversDefault === "all",
                    message: M.Changed({ change: { serversDefault: "all" } }),
                  },
                  {
                    label: "Off",
                    on: settings.serversDefault === "none",
                    message: M.Changed({ change: { serversDefault: "none" } }),
                  },
                ],
              }),
            ),
            ...model.servers.map((server) =>
              h.div
                .key(server.id)
                .class(
                  "log-server flex flex-wrap items-center gap-3 border-b border-line py-2 last:border-b-0 last:pb-0",
                )
                .children(
                  h.span
                    .class("min-w-0 flex-1 truncate-1 text-13 text-ink")
                    .children(server.name || server.id),
                  model.eventsOff !== null &&
                    h.span.class("inline-flex items-center gap-2 text-12 text-muted").children(
                      "Events",
                      SwitchBare(h, {
                        on: !model.eventsOff.includes(server.id),
                        label: `Events of ${server.name || server.id}`,
                        message: M.SetEvents({
                          server: server.id,
                          on: model.eventsOff.includes(server.id),
                        }),
                      }),
                    ),
                  settings.servers[server.id] !== undefined &&
                    Button(h, { kind: "quiet", label: "Use the default" }).on(
                      "click",
                      M.Changed({ change: { servers: { [server.id]: "default" } } }),
                    ),
                  Segmented(h, {
                    label: server.name || server.id,
                    items: (
                      [
                        ["full", "Kept"],
                        ["names", "Names only"],
                        ["off", "Off"],
                      ] as const
                    ).map(([keep, label]) => ({
                      label,
                      on: keepOf(server.id) === keep,
                      message: M.Changed({ change: { servers: { [server.id]: keep } } }),
                    })),
                  }),
                ),
            ),
          ),
      ),
      Panel(
        h,
        {
          title: "Kept out",
          hook: "log-exclusions",
          description:
            "Anything that matches leaves only a note that something came, never what it said or who sent it. It applies from now on; what is already kept stays.",
        },
        settings.exclusions.length === 0
          ? Empty(h, "Nothing is kept out.")
          : h.ul.class("flex flex-col").children(
              ...settings.exclusions.map((one) =>
                h.li
                  .key(one.name)
                  .class("flex items-center gap-3 border-b border-line py-2 last:border-b-0")
                  .children(
                    h.span
                      .class("flex min-w-0 flex-1 flex-col")
                      .children(
                        h.span.class("truncate-1 text-13 text-strong").children(one.name),
                        h.span
                          .class("text-12 wrap-anywhere text-muted")
                          .children(one.terms.map((term) => term.value).join(" and ")),
                      ),
                    Button(h, { kind: "quiet", label: "Remove" })
                      .attr("aria-label", `Remove ${one.name}`)
                      .on("click", M.RemovedExclusion({ name: one.name })),
                  ),
              ),
            ),
        h.form
          .class("flex flex-col gap-2 border-t border-line pt-3")
          .attr("aria-label", "Keep something out")
          .on("submit", M.AddedExclusion(), { preventDefault: true })
          .children(
            ...draft.terms.map((term, at) =>
              h.div
                .key(String(at))
                .class("flex flex-wrap items-center gap-2")
                .children(
                  h.select
                    .class(fieldClass("max-w-trunc"))
                    .attr("aria-label", "Matches")
                    .value(term.kind)
                    .on("change", ({ value }) => M.PickedTerm({ at, kind: value as Term["kind"] }))
                    .children(
                      ...TermKind.literals.map((kind) =>
                        h.option.key(kind).attr("value", kind).children(termWords[kind]),
                      ),
                    ),
                  h.input
                    .class(fieldClass("max-w-field flex-auto"))
                    .attr("type", "text")
                    .attr("aria-label", at === 0 ? "What to keep out" : "And also")
                    .attr("spellcheck", "false")
                    .attr("placeholder", at === 0 ? "" : "and also…")
                    .value(term.value)
                    .on("input", ({ value }) => M.EditedTerm({ at, value })),
                ),
            ),
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.input
                .class(fieldClass("max-w-field flex-auto"))
                .attr("type", "text")
                .attr("aria-label", "Name")
                .attr("placeholder", "Name (optional)")
                .value(draft.name)
                .on("input", ({ value }) => M.EditedName({ value })),
              Button(h, { kind: "quiet", label: "And…" })
                .attr("type", "button")
                .on("click", M.ClickedAnother()),
              Button(h, { kind: "primary", label: "Keep out", pending: model.adding }).attr(
                "type",
                "submit",
              ),
            ),
          ),
      ),
      Panel(
        h,
        {
          title: "Tools kept by name only",
          hook: "log-tools",
          description:
            "Tools that answer with credentials, one to a line as server.tool, with * for anything.",
        },
        h.textarea
          .class(areaClass("font-mono"))
          .attr("aria-label", "Tools kept by name only")
          .attr("rows", "6")
          .attr("spellcheck", "false")
          .value(model.tools)
          .on("input", ({ value }) => M.EditedTools({ value })),
        h.div.children(
          Button(h, { label: "Save" })
            .attr(
              "disabled",
              toolsOf(model.tools).join() === settings.namesOnlyTools.join() ? "" : undefined,
            )
            .on("click", M.SavedTools()),
        ),
      ),
      h.props.bots.length > 0 &&
        Panel(
          h,
          {
            title: "Bots that search all of it",
            hook: "log-bots",
            description:
              "A bot finds only what it sent or was sent. Let one into the whole log only if everyone who can write to it may know what is there.",
          },
          ...h.props.bots.map((bot) => {
            const on = settings.wholeLogBots.includes(bot)
            return Switch(h, {
              on,
              label: bot,
              message: M.Changed({
                change: {
                  wholeLogBot: { bot, on: !on },
                },
              }),
            })
          }),
        ),
    )
  },
})
