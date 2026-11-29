import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import type { MarkKind } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { Switch, SwitchBare } from "../ui/Switch.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"

// ---- what the server answers (api-alerts.ts) ----

const Settings = Schema.Struct({
  enabled: Schema.Boolean,
  push: Schema.Boolean,
  push_recovered: Schema.optionalKey(Schema.Boolean),
  channels: Schema.Array(Schema.Number),
  down_after: Schema.Number,
  up_after: Schema.Number,
  remind_every: Schema.Number,
  remind_max: Schema.Number,
  handle_within: Schema.Number,
  link_base: Schema.String,
})
type Settings = typeof Settings.Type

const Field = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  secret: Schema.optional(Schema.Boolean),
  required: Schema.optional(Schema.Boolean),
  help: Schema.optional(Schema.String),
  default: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(Schema.String)),
})

const Kind = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  help: Schema.String,
  fields: Schema.Array(Field),
})
type Kind = typeof Kind.Type

const Channel = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  kind: Schema.String,
  config: Schema.Record(Schema.String, Schema.String),
  enabled: Schema.Boolean,
  secrets_set: Schema.Array(Schema.String),
  target: Schema.String,
  last_test_at: Schema.String,
  last_error: Schema.String,
})
type Channel = typeof Channel.Type

const BotRow = Schema.Struct({
  bot: Schema.String,
  machine: Schema.NullOr(Schema.String),
  health: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      reason: Schema.optional(Schema.String),
      since: Schema.optional(Schema.String),
    }),
  ),
  alert: Schema.Struct({
    down: Schema.Boolean,
    down_since: Schema.optional(Schema.String),
  }),
  hold: Schema.Struct({
    held: Schema.Boolean,
    until: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  mode: Schema.String,
  alerts: Schema.Struct({ channels: Schema.optional(Schema.Array(Schema.Number)) }),
})
type BotRow = typeof BotRow.Type

const Delivery = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  bot: Schema.String,
  channel_name: Schema.String,
  event: Schema.String,
  status: Schema.String,
  error: Schema.String,
})

const Data = Schema.Struct({
  settings: Settings,
  bots: Schema.Array(BotRow),
  deliveries: Schema.Array(Delivery),
  channels: Schema.Array(Channel),
  kinds: Schema.Array(Kind),
})
type Data = typeof Data.Type

const Draft = Schema.Struct({
  /** null: a new channel. */
  id: Schema.NullOr(Schema.Number),
  kind: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  /** Every field as typed; a secret left empty keeps what is saved. */
  values: Schema.Record(Schema.String, Schema.String),
})
type Draft = typeof Draft.Type

const Thresholds = Schema.Struct({
  down_after: Schema.String,
  up_after: Schema.String,
  remind_every: Schema.String,
  remind_max: Schema.String,
  handle_within: Schema.String,
  link_base: Schema.String,
})
type Thresholds = typeof Thresholds.Type

const minutes = (seconds: number) => String(Math.round((seconds / 60) * 100) / 100)
const thresholdsOf = (s: Settings): Thresholds => ({
  down_after: minutes(s.down_after),
  up_after: minutes(s.up_after),
  remind_every: minutes(s.remind_every),
  remind_max: String(s.remind_max),
  handle_within: minutes(s.handle_within),
  link_base: s.link_base,
})

// ---- messages and commands ----

export const AlertsSectionMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { data: Data },
  FailedLoad: { reason: Schema.String },
  Saved: { text: Schema.String },
  Failed: { reason: Schema.String },
  ToggledEnabled: {},
  ToggledPush: {},
  ToggledPushRecovered: {},
  ToggledDefault: { id: Schema.Number },
  EditedThreshold: { key: Schema.String, value: Schema.String },
  SubmittedThresholds: {},
  ClickedRevert: {},
  ClickedAdd: { kind: Schema.String },
  ClickedEdit: { id: Schema.Number },
  EditedName: { value: Schema.String },
  EditedField: { key: Schema.String, value: Schema.String },
  ToggledDraft: {},
  ClickedCancel: {},
  SubmittedChannel: {},
  ClickedTestDraft: {},
  ClickedTest: { id: Schema.Number },
  Tested: { name: Schema.String, error: Schema.NullOr(Schema.String) },
  ToggledChannel: { id: Schema.Number },
  ClickedDelete: { id: Schema.Number },
  ClickedKeep: {},
  ClickedConfirmDelete: { id: Schema.Number },
  ChangedMode: { bot: Schema.String, mode: Schema.String },
  ToggledBotChannel: { bot: Schema.String, id: Schema.Number },
  ClickedHold: { bot: Schema.String },
  ClickedRelease: { bot: Schema.String },
})
export type AlertsSectionMessage = typeof AlertsSectionMessage.Type
const M = AlertsSectionMessage

const decodeData = Schema.decodeUnknownSync(Data)

export const LoadAlerts = Command.make("settings/LoadAlerts", {}, () =>
  Effect.promise(async () => {
    const [overview, channels] = await Promise.all([
      request("GET", "/api/alerts"),
      request("GET", "/api/alerts/channels"),
    ])
    if (!overview.ok) return M.FailedLoad({ reason: overview.reason })
    if (!channels.ok) return M.FailedLoad({ reason: channels.reason })
    try {
      return M.Loaded({
        data: decodeData({
          ...(overview.body as object),
          ...(channels.body as object),
        }),
      })
    } catch {
      return M.FailedLoad({ reason: "lasso's answer made no sense" })
    }
  }),
)

/** One change: its request, and the line to show when it is done. */
export const SendAlerts = Command.make(
  "settings/SendAlerts",
  {
    args: {
      method: Schema.String,
      path: Schema.String,
      body: Schema.String,
      done: Schema.String,
    },
  },
  ({ method, path, body, done }) =>
    Effect.promise(async () => {
      const answer = await request(method, path, body === "" ? undefined : JSON.parse(body))
      return answer.ok ? M.Saved({ text: done }) : M.Failed({ reason: answer.reason })
    }),
)

export const TestAlerts = Command.make(
  "settings/TestAlerts",
  { args: { path: Schema.String, body: Schema.String, name: Schema.String } },
  ({ path, body, name }) =>
    Effect.promise(async () => {
      const answer = await request("POST", path, body === "" ? undefined : JSON.parse(body))
      if (!answer.ok) return M.Tested({ name, error: answer.reason })
      const out = answer.body as { ok?: boolean; error?: string }
      return M.Tested({ name, error: out.ok ? null : (out.error ?? "it did not go") })
    }),
)

const send = (method: string, path: string, body: unknown, done: string) =>
  SendAlerts.make({
    method,
    path,
    body: body === undefined ? "" : JSON.stringify(body),
    done,
  })

const Model = Schema.Struct({
  data: Schema.NullOr(Data),
  error: Schema.NullOr(Schema.String),
  thresholds: Schema.NullOr(Thresholds),
  /** The thresholds as last loaded, to know when they are edited. */
  base: Schema.String,
  draft: Schema.NullOr(Draft),
  busy: Schema.Boolean,
  confirming: Schema.NullOr(Schema.Number),
  tested: Schema.NullOr(Schema.String),
})
type Model = typeof Model.Type

/** The channel draft as a create or update body: plain fields complete, only the typed secrets. */
const draftBody = (draft: Draft, kinds: ReadonlyArray<Kind>) => {
  const kind = kinds.find((one) => one.id === draft.kind)
  const config: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  for (const f of kind?.fields ?? []) {
    const v = (draft.values[f.key] ?? "").trim()
    if (f.secret) {
      if (v !== "") secrets[f.key] = v
    } else if (v !== "") config[f.key] = v
  }
  return {
    ...(draft.id === null ? { kind: draft.kind } : {}),
    name: draft.name,
    enabled: draft.enabled,
    config,
    secrets,
  }
}

const markOf = (state: string | undefined, down: boolean): MarkKind | null => {
  if (down) return "error"
  switch (state) {
    case "ok":
      return "running"
    case "starting":
      return "starting"
    case "stopped":
      return "stopped"
    case "gone":
    case "shell":
    case "deaf":
      return "working"
    default:
      return null
  }
}

const kindLabel = (kinds: ReadonlyArray<Kind>, id: string) =>
  kinds.find((one) => one.id === id)?.label ?? id

/**
 * Settings › Alerts: whether lasso alerts when a bot that should be running
 * is down (gone, a bare shell, or not hearing its channel), where the alerts
 * go (lasso's push to the admin's devices, built in, and the channels:
 * webhooks, Slack or Mattermost, Discord, and a heartbeat per bot that a
 * monitor such as Monicron watches), each bot's choice and hold, and what
 * was sent. Read again every ten seconds.
 */
export const AlertsSection = Html.component({
  name: "AlertsSection",
  props: Schema.Struct({}),
  model: Model,
  message: AlertsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      data: null,
      error: null,
      thresholds: null,
      base: "",
      draft: null,
      busy: false,
      confirming: null,
      tested: null,
    }).run(LoadAlerts.make()),
  update: {
    Ticked: ($) => $.run(LoadAlerts.make()),
    Loaded: ($, { data }) => {
      const seed = thresholdsOf(data.settings)
      // A half-typed threshold is never replaced by a poll.
      const edited =
        $.model.thresholds !== null && JSON.stringify($.model.thresholds) !== $.model.base
      return $.evolve({
        data,
        error: null,
        ...(edited ? {} : { thresholds: seed, base: JSON.stringify(seed) }),
      })
    },
    FailedLoad: ($, { reason }) => $.evolve({ error: reason }),
    Saved: ($, { text }) =>
      $.evolve({ busy: false, error: null })
        .run(LoadAlerts.make())
        .emit(SettingsSectionEvents.Noticed({ text })),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ToggledEnabled: ($) => {
      const s = $.model.data?.settings
      return s
        ? $.run(
            send(
              "PATCH",
              "/api/alerts/settings",
              { enabled: !s.enabled },
              s.enabled ? "Bot alerts off" : "Bot alerts on",
            ),
          )
        : $.model
    },
    ToggledPush: ($) => {
      const s = $.model.data?.settings
      return s
        ? $.run(
            send(
              "PATCH",
              "/api/alerts/settings",
              { push: !s.push },
              s.push ? "No push for bot alerts" : "Bot alerts push to your devices",
            ),
          )
        : $.model
    },
    ToggledPushRecovered: ($) => {
      const s = $.model.data?.settings
      return s
        ? $.run(
            send(
              "PATCH",
              "/api/alerts/settings",
              { push_recovered: s.push_recovered !== true },
              s.push_recovered === true
                ? "A recovery only clears the down notification"
                : "Recoveries push to your devices",
            ),
          )
        : $.model
    },
    ToggledDefault: ($, { id }) => {
      const s = $.model.data?.settings
      if (!s) return $.model
      const channels = s.channels.includes(id)
        ? s.channels.filter((one) => one !== id)
        : [...s.channels, id]
      return $.run(send("PATCH", "/api/alerts/settings", { channels }, "Default channels saved"))
    },
    EditedThreshold: ($, { key, value }) =>
      $.model.thresholds
        ? $.evolve({ thresholds: { ...$.model.thresholds, [key]: value } })
        : $.model,
    ClickedRevert: ($) =>
      $.model.base ? $.evolve({ thresholds: JSON.parse($.model.base) as Thresholds }) : $.model,
    SubmittedThresholds: ($) => {
      const t = $.model.thresholds
      if (!t) return $.model
      const patch: Record<string, unknown> = {}
      for (const key of ["down_after", "up_after", "remind_every", "handle_within"] as const) {
        const n = Number(t[key])
        if (t[key].trim() === "" || !Number.isFinite(n) || n < 0) {
          return $.evolve({ error: `${key.replace("_", " ")} needs a number of minutes` })
        }
        patch[key] = Math.round(n * 60)
      }
      const max = Number(t.remind_max)
      if (!Number.isInteger(max) || max < 0)
        return $.evolve({ error: "reminders at most needs a whole number" })
      patch.remind_max = max
      patch.link_base = t.link_base.trim()
      // The saved values become the form's base once they are read back.
      return $.evolve({ busy: true, base: "", thresholds: null }).run(
        send("PATCH", "/api/alerts/settings", patch, "Bot alert defaults saved"),
      )
    },
    ClickedAdd: ($, { kind }) =>
      $.evolve({
        draft: { id: null, kind, name: "", enabled: true, values: {} },
        tested: null,
        error: null,
      }),
    ClickedEdit: ($, { id }) => {
      const c = $.model.data?.channels.find((one) => one.id === id)
      return c
        ? $.evolve({
            draft: {
              id: c.id,
              kind: c.kind,
              name: c.name,
              enabled: c.enabled,
              values: { ...c.config },
            },
            tested: null,
            error: null,
          })
        : $.model
    },
    EditedName: ($, { value }) =>
      $.model.draft ? $.evolve({ draft: { ...$.model.draft, name: value } }) : $.model,
    EditedField: ($, { key, value }) =>
      $.model.draft
        ? $.evolve({
            draft: { ...$.model.draft, values: { ...$.model.draft.values, [key]: value } },
          })
        : $.model,
    ToggledDraft: ($) =>
      $.model.draft
        ? $.evolve({ draft: { ...$.model.draft, enabled: !$.model.draft.enabled } })
        : $.model,
    ClickedCancel: ($) => $.evolve({ draft: null, tested: null }),
    SubmittedChannel: ($) => {
      const draft = $.model.draft
      if (!draft || !$.model.data) return $.model
      const body = draftBody(draft, $.model.data.kinds)
      return $.evolve({ busy: true, draft: null, tested: null }).run(
        draft.id === null
          ? send("POST", "/api/alerts/channels", body, `Added ${body.name || "the channel"}`)
          : send("PATCH", `/api/alerts/channels/${draft.id}`, body, `Saved ${body.name}`),
      )
    },
    ClickedTestDraft: ($) => {
      const draft = $.model.draft
      if (!draft || !$.model.data) return $.model
      const body = {
        ...draftBody(draft, $.model.data.kinds),
        kind: draft.kind,
        ...(draft.id === null ? {} : { id: draft.id }),
      }
      return $.evolve({ tested: "Sending a test…" }).run(
        TestAlerts.make({
          path: "/api/alerts/channels/test",
          body: JSON.stringify(body),
          name: draft.name || "the draft",
        }),
      )
    },
    ClickedTest: ($, { id }) => {
      const c = $.model.data?.channels.find((one) => one.id === id)
      return c
        ? $.evolve({ tested: `Sending a test to ${c.name}…` }).run(
            TestAlerts.make({ path: `/api/alerts/channels/${id}/test`, body: "", name: c.name }),
          )
        : $.model
    },
    Tested: ($, { name, error }) =>
      $.evolve({
        tested:
          error === null ? `The test to ${name} went.` : `The test to ${name} failed: ${error}`,
      }).run(LoadAlerts.make()),
    ToggledChannel: ($, { id }) => {
      const c = $.model.data?.channels.find((one) => one.id === id)
      return c
        ? $.run(
            send(
              "PATCH",
              `/api/alerts/channels/${id}`,
              { enabled: !c.enabled },
              `${c.name} ${c.enabled ? "off" : "on"}`,
            ),
          )
        : $.model
    },
    ClickedDelete: ($, { id }) => $.evolve({ confirming: id }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($, { id }) =>
      $.evolve({ confirming: null }).run(
        send("DELETE", `/api/alerts/channels/${id}`, undefined, "Channel deleted"),
      ),
    ChangedMode: ($, { bot, mode }) => {
      const row = $.model.data?.bots.find((one) => one.bot === bot)
      const channels = row?.alerts.channels ?? []
      return $.run(
        send(
          "PUT",
          `/api/bots/${encodeURIComponent(bot)}/alerts`,
          { mode, ...(mode === "custom" ? { channels } : {}) },
          `${bot}'s alerts: ${mode}`,
        ),
      )
    },
    ToggledBotChannel: ($, { bot, id }) => {
      const row = $.model.data?.bots.find((one) => one.bot === bot)
      const now = row?.alerts.channels ?? []
      const channels = now.includes(id) ? now.filter((one) => one !== id) : [...now, id]
      return $.run(
        send(
          "PUT",
          `/api/bots/${encodeURIComponent(bot)}/alerts`,
          { mode: "custom", channels },
          `${bot}'s channels saved`,
        ),
      )
    },
    ClickedHold: ($, { bot }) =>
      $.run(
        send(
          "POST",
          `/api/bots/${encodeURIComponent(bot)}/hold`,
          { reason: "held in Settings" },
          `${bot} is held`,
        ),
      ),
    ClickedRelease: ($, { bot }) =>
      $.run(
        send(
          "DELETE",
          `/api/bots/${encodeURIComponent(bot)}/hold`,
          undefined,
          `${bot} is released`,
        ),
      ),
  },
  subscriptions: () => [
    Subscription.make("refresh", "10 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const data = model.data
    if (data === null) {
      return PanelStack(
        h,
        Panel(
          h,
          { title: "Bot alerts" },
          model.error !== null
            ? ErrorLine(h, model.error)
            : Skeleton(h, { label: "Loading the alerts…", rows: 3 }),
        ),
      )
    }
    const s = data.settings
    const routable = data.channels.filter((c) => c.kind !== "heartbeat")
    const input = (id: string, extra?: string) =>
      h.input
        .id(id)
        .class(fieldClass(extra ?? "max-w-field"))
        .attr("autocomplete", "off")
        .attr("autocapitalize", "none")
        .attr("spellcheck", "false")
    const t = model.thresholds
    const num = (key: keyof Thresholds, label: string, hint: string) =>
      FormRow(
        h,
        { label, for: h.id(key), key },
        input(h.id(key), "max-w-24")
          .attr("inputmode", "decimal")
          .value(t?.[key] ?? "")
          .on("input", ({ value }) => M.EditedThreshold({ key, value })),
        Hint(h, hint),
      )
    const edited = t !== null && JSON.stringify(t) !== model.base

    const defaults = Panel(
      h,
      { title: "Bot alerts", hook: "alerts-defaults" },
      Intro(
        h,
        "Lasso judges every bot it runs every few seconds. A bot that should be running (not stopped by you, not held) but is gone, is a bare shell, or does not hear its channel for longer than Down after is alerted, and alerted again when it has been back for Up after.",
      ),
      model.error !== null && ErrorLine(h, model.error),
      Switch(h, {
        on: s.enabled,
        label: "Alert when a bot goes down or stops listening",
        hint: "Off sends nothing on any channel; heartbeats keep telling their monitors the truth.",
        message: M.ToggledEnabled(),
      }),
      Switch(h, {
        on: s.push,
        label: "Push to your devices",
        hint: "Built in: lasso's own notification to the devices you turned on in Notifications. A bot that is down is also a card in the Inbox until it is back.",
        message: M.ToggledPush(),
      }),
      s.push &&
        Switch(h, {
          on: s.push_recovered === true,
          label: "Push when a bot recovers too",
          hint: "Off, a recovery takes the card out of the Inbox and the down notification off your devices, and sends nothing new.",
          message: M.ToggledPushRecovered(),
        }),
      h.form
        .class("flex flex-col gap-3 border-t border-line pt-3")
        .attr("novalidate", "")
        .attr("aria-label", "Alert defaults")
        .on("submit", M.SubmittedThresholds(), { preventDefault: true })
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Default channels", key: "defaults" },
              routable.length === 0
                ? h.span.class("text-13 text-muted").children("No channels to choose yet.")
                : h.div.class("flex flex-col gap-2").children(
                    routable.map((c) =>
                      Switch(h, {
                        on: s.channels.includes(c.id),
                        label: c.name,
                        ...(c.enabled ? {} : { hint: "disabled" }),
                        message: M.ToggledDefault({ id: c.id }),
                      }),
                    ),
                  ),
              Hint(h, "Where every bot's alerts go unless its own choice below says otherwise."),
            ),
            num(
              "down_after",
              "Down after (minutes)",
              "How long a bot must look down before anyone is told.",
            ),
            num(
              "up_after",
              "Up after (minutes)",
              "How long it must look healthy again before it is recovered.",
            ),
            num(
              "remind_every",
              "Remind every (minutes)",
              "While still down. 0: no reminders, else at least 5.",
            ),
            num("remind_max", "Reminders at most", "Per outage, 0-100."),
            num(
              "handle_within",
              "Handle within (minutes)",
              "A chat message not taken up by then makes a bot deaf. At least 1.",
            ),
            FormRow(
              h,
              { label: "Link base", for: h.id("link_base"), key: "link_base" },
              input(h.id("link_base"), "max-w-field font-mono")
                .attr("placeholder", "https://…")
                .value(t?.link_base ?? "")
                .on("input", ({ value }) => M.EditedThreshold({ key: "link_base", value })),
              Hint(
                h,
                "Makes an alert's link to the bot absolute, e.g. https://lasso.example.com. Empty sends no link.",
              ),
            ),
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              label: model.busy ? "Saving…" : "Save",
              pending: model.busy,
            }).disabled(!edited || model.busy),
            edited && Button(h, { kind: "quiet", label: "Revert" }).on("click", M.ClickedRevert()),
          ),
        ),
    )

    const draft = model.draft
    const draftKind = draft ? data.kinds.find((k) => k.id === draft.kind) : undefined
    const saved = draft?.id != null ? data.channels.find((c) => c.id === draft.id) : undefined
    const form =
      draft && draftKind
        ? h.form
            .class("flex flex-col gap-3 border-t border-line pt-3")
            .attr("novalidate", "")
            .attr(
              "aria-label",
              draft.id === null ? `Add a ${draftKind.label} channel` : `Edit ${draft.name}`,
            )
            .on("submit", M.SubmittedChannel(), { preventDefault: true })
            .children(
              h.p.class("text-13 text-muted").children(draftKind.help),
              Form(
                h,
                FormRow(
                  h,
                  { label: "Name", for: h.id("ch-name"), key: "name" },
                  input(h.id("ch-name"))
                    .attr("placeholder", draftKind.label)
                    .value(draft.name)
                    .on("input", ({ value }) => M.EditedName({ value })),
                ),
                ...draftKind.fields.map((f) => {
                  const id = h.id(`ch-${f.key}`)
                  const set = saved?.secrets_set.includes(f.key) === true
                  const control =
                    f.options && f.options.length > 0
                      ? h.select
                          .id(id)
                          .class(fieldClass("max-w-field"))
                          .value(draft.values[f.key] ?? f.default ?? f.options[0] ?? "")
                          .on("change", ({ value }) => M.EditedField({ key: f.key, value }))
                          .children(
                            f.options.map((o) => h.option.key(o).attr("value", o).children(o)),
                          )
                      : input(id, f.secret ? "max-w-field font-mono" : "max-w-field")
                          .attr("type", f.secret ? "password" : "text")
                          .attr(
                            "placeholder",
                            f.secret && set ? "set: leave empty to keep it" : (f.default ?? ""),
                          )
                          .value(draft.values[f.key] ?? "")
                          .on("input", ({ value }) => M.EditedField({ key: f.key, value }))
                  return FormRow(
                    h,
                    { label: `${f.label}${f.required ? "" : " (optional)"}`, for: id, key: f.key },
                    control,
                    f.help ? Hint(h, f.help) : false,
                  )
                }),
                FormRow(
                  h,
                  { label: "Enabled", key: "enabled" },
                  SwitchBare(h, { on: draft.enabled, label: "Enabled", message: M.ToggledDraft() }),
                ),
              ),
              h.div.class("flex flex-wrap items-center gap-2").children(
                Button(h, {
                  kind: "primary",
                  type: "submit",
                  label: draft.id === null ? "Add channel" : "Save",
                }),
                Button(h, { label: "Send a test" }).on("click", M.ClickedTestDraft()),
                Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
              ),
            )
        : false

    const channels = Panel(
      h,
      {
        title: "Channels",
        description: "Secrets go in and never come back out.",
        hook: "alerts-channels",
      },
      model.tested !== null &&
        h.p.class("text-13 text-ink").attr("role", "status").children(model.tested),
      data.channels.length === 0
        ? Empty(h, "No channels yet. Your devices get pushes without one.")
        : Table(h, {
            hook: "alert-channels",
            label: "Alert channels",
            rowHeader: true,
            stack: true,
            columns: [
              { label: "Name" },
              { label: "Kind" },
              { label: "State", wrap: true },
              { label: "On" },
              { label: "Actions", hidden: true },
            ],
            rows: data.channels.map((c) => ({
              key: String(c.id),
              muted: !c.enabled,
              cells: [
                h.div
                  .class("flex flex-col")
                  .children(
                    h.span.class("text-13 text-strong").children(c.name),
                    Trunc(h, c.target, "font-mono text-12 text-muted"),
                  ),
                kindLabel(data.kinds, c.kind),
                c.last_error
                  ? State(h, "error", c.last_error)
                  : State(
                      h,
                      c.enabled ? "running" : "stopped",
                      c.last_test_at ? "Tested" : c.enabled ? "Ready" : "Off",
                    ),
                SwitchBare(h, {
                  on: c.enabled,
                  label: `${c.name} enabled`,
                  message: M.ToggledChannel({ id: c.id }),
                }),
                model.confirming === c.id
                  ? Confirm(h, {
                      question: `Delete ${c.name}?`,
                      yes: "Delete",
                      confirm: M.ClickedConfirmDelete({ id: c.id }),
                      no: "Keep",
                      cancel: M.ClickedKeep(),
                    })
                  : h.span.class("flex items-center gap-3").children(
                      Button(h, {
                        kind: "link",
                        label: "Test",
                        ariaLabel: `Send a test to ${c.name}`,
                      }).on("click", M.ClickedTest({ id: c.id })),
                      Button(h, { kind: "link", label: "Edit", ariaLabel: `Edit ${c.name}` }).on(
                        "click",
                        M.ClickedEdit({ id: c.id }),
                      ),
                      Button(h, {
                        kind: "link",
                        label: "Delete",
                        ariaLabel: `Delete ${c.name}`,
                      }).on("click", M.ClickedDelete({ id: c.id })),
                    ),
              ],
            })),
          }),
      form ||
        h.div.class("flex flex-wrap items-center gap-2 border-t border-line pt-3").children(
          h.span.class("text-12 text-muted").children("Add"),
          data.kinds.map((k) =>
            Button(h, { label: k.label })
              .key(k.id)
              .on("click", M.ClickedAdd({ kind: k.id })),
          ),
        ),
    )

    const holdWords = (row: BotRow) =>
      row.hold.held
        ? `Held${row.hold.until ? ` until ${new Date(row.hold.until).toLocaleString()}` : ""}${row.hold.reason ? `: ${row.hold.reason}` : ""}`
        : ""

    const bots = Panel(
      h,
      {
        title: "Bots",
        description:
          "Each bot's health as lasso last judged it, where its alerts go, and its hold.",
        hook: "alerts-bots",
      },
      data.bots.length === 0
        ? Empty(h, "No bots.")
        : Table(h, {
            hook: "alert-bots",
            label: "Bot health",
            rowHeader: true,
            stack: true,
            columns: [
              { label: "Bot" },
              { label: "Health", wrap: true },
              { label: "Alerts go to", wrap: true },
              { label: "Hold", wrap: true },
            ],
            rows: data.bots.map((row) => {
              const state = row.health?.state
              const mark = markOf(state, row.alert.down)
              return {
                key: row.bot,
                cells: [
                  h.span.class("font-mono text-13 text-strong").children(row.bot),
                  h.div
                    .class("flex flex-col gap-1")
                    .attr("data-state", state ?? "")
                    .children(
                      State(
                        h,
                        mark,
                        row.alert.down ? `Down: ${state}` : (state ?? "not judged yet"),
                      ),
                      row.health?.reason
                        ? h.span.class("text-12 text-muted").children(row.health.reason)
                        : false,
                    ),
                  h.div.class("flex flex-col gap-2").children(
                    h.select
                      .class(fieldClass("max-w-40"))
                      .attr("aria-label", `Where ${row.bot}'s alerts go`)
                      .value(row.mode)
                      .on("change", ({ value }) => M.ChangedMode({ bot: row.bot, mode: value }))
                      .children(
                        h.option.key("inherit").attr("value", "inherit").children("The defaults"),
                        h.option.key("custom").attr("value", "custom").children("Chosen channels"),
                        h.option.key("off").attr("value", "off").children("Nowhere"),
                      ),
                    row.mode === "custom" &&
                      (routable.length === 0
                        ? h.span.class("text-12 text-muted").children("No channels to choose.")
                        : h.div.class("flex flex-col gap-1").children(
                            routable.map((c) =>
                              Switch(h, {
                                on: (row.alerts.channels ?? []).includes(c.id),
                                label: c.name,
                                message: M.ToggledBotChannel({ bot: row.bot, id: c.id }),
                              }),
                            ),
                          )),
                    data.channels
                      .filter((c) => c.kind === "heartbeat" && c.config.bot === row.bot)
                      .map((c) =>
                        h.span
                          .key(`hb${c.id}`)
                          .class("text-12 text-muted")
                          .children(`Heartbeat: ${c.name}`),
                      ),
                  ),
                  h.div.class("flex flex-col items-start gap-1").children(
                    row.hold.held
                      ? h.span.class("text-12 text-ink").children(holdWords(row))
                      : false,
                    row.hold.held
                      ? Button(h, {
                          kind: "link",
                          label: "Release",
                          ariaLabel: `Release ${row.bot}`,
                        }).on("click", M.ClickedRelease({ bot: row.bot }))
                      : Button(h, {
                          kind: "link",
                          label: "Hold",
                          ariaLabel: `Hold ${row.bot}`,
                        }).on("click", M.ClickedHold({ bot: row.bot })),
                  ),
                ],
              }
            }),
          }),
      Hint(
        h,
        "A hold is a deliberate outage: lasso does not bring the bot back and its being gone alerts nobody, but a bot that is up and deaf still alerts. hold_bot can hold for minutes or until a time.",
      ),
    )

    const recent = Panel(
      h,
      { title: "Recent alerts", hook: "alerts-deliveries" },
      data.deliveries.length === 0
        ? Empty(h, "Nothing sent yet.")
        : Table(h, {
            hook: "alert-deliveries",
            label: "Recent alerts",
            stack: true,
            columns: [
              { label: "When" },
              { label: "Bot" },
              { label: "Event" },
              { label: "Channel" },
              { label: "Result", wrap: true },
            ],
            rows: data.deliveries.slice(0, 20).map((d) => ({
              key: String(d.id),
              cells: [
                new Date(d.at).toLocaleString(),
                d.bot || "—",
                d.event,
                d.channel_name,
                d.status === "sent"
                  ? State(h, "running", "Sent")
                  : State(h, "error", d.error || "Failed"),
              ],
            })),
          }),
    )
    return PanelStack(h, defaults, channels, bots, recent)
  },
})
