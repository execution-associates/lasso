import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { href, settingsRoute } from "../routes.ts"
import type { MarkKind } from "../ui.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"
import { State } from "../settings/parts.ts"

// ---- what the server answers (api-alerts.ts: GET /api/alerts?bot=, GET /api/alerts/channels) ----

const Row = Schema.Struct({
  bot: Schema.String,
  health: Schema.NullOr(
    Schema.Struct({
      state: Schema.String,
      reason: Schema.optional(Schema.String),
      since: Schema.optional(Schema.String),
    }),
  ),
  alert: Schema.Struct({ down: Schema.Boolean, down_since: Schema.optional(Schema.String) }),
  hold: Schema.Struct({
    held: Schema.Boolean,
    until: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  mode: Schema.String,
  /** The bot's whole stored alert settings: sent back whole, so a change keeps its overrides. */
  alerts: Schema.Record(Schema.String, Schema.Unknown),
})
type Row = typeof Row.Type

const Channel = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  kind: Schema.String,
  enabled: Schema.Boolean,
  config: Schema.Record(Schema.String, Schema.String),
})

const Delivery = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  channel_name: Schema.String,
  event: Schema.String,
  status: Schema.String,
  error: Schema.String,
})

const Data = Schema.Struct({
  row: Schema.NullOr(Row),
  channels: Schema.Array(Channel),
  deliveries: Schema.Array(Delivery),
})
type Data = typeof Data.Type

export const BotAlertsMessage = UiSchema.TaggedEnum({
  Loaded: { data: Data },
  FailedLoad: { reason: Schema.String },
  Saved: { text: Schema.String },
  Failed: { reason: Schema.String },
  ChangedMode: { mode: Schema.String },
  ToggledChannel: { id: Schema.Number },
  ClickedHold: {},
  ClickedRelease: {},
})
export type BotAlertsMessage = typeof BotAlertsMessage.Type
const M = BotAlertsMessage

export const BotAlertsEvents = UiSchema.TaggedEnum({ Noticed: { text: Schema.String } })

export const LoadBotAlerts = Command.make(
  "bot/LoadAlerts",
  { args: { bot: Schema.String } },
  ({ bot }) =>
    Effect.promise(async () => {
      const [overview, channels] = await Promise.all([
        request("GET", `/api/alerts?bot=${encodeURIComponent(bot)}`),
        request("GET", "/api/alerts/channels"),
      ])
      if (!overview.ok) return M.FailedLoad({ reason: overview.reason })
      if (!channels.ok) return M.FailedLoad({ reason: channels.reason })
      try {
        const o = overview.body as { bots?: ReadonlyArray<{ bot?: string }>; deliveries?: unknown }
        const c = channels.body as { channels?: unknown }
        return M.Loaded({
          data: Schema.decodeUnknownSync(Data)({
            row: o.bots?.find((one) => one.bot === bot) ?? null,
            channels: c.channels ?? [],
            deliveries: o.deliveries ?? [],
          }),
        })
      } catch {
        return M.FailedLoad({ reason: "throne's answer made no sense" })
      }
    }),
)

export const SendBotAlerts = Command.make(
  "bot/SendAlerts",
  {
    args: { method: Schema.String, path: Schema.String, body: Schema.String, done: Schema.String },
  },
  ({ method, path, body, done }) =>
    Effect.promise(async () => {
      const answer = await request(method, path, body === "" ? undefined : JSON.parse(body))
      return answer.ok ? M.Saved({ text: done }) : M.Failed({ reason: answer.reason })
    }),
)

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

/** The bot's stored alert settings with a new mode and channels; everything else it had is kept. */
const withRouting = (row: Row, mode: string, channels: ReadonlyArray<number>) => {
  const { channels: _old, mode: _mode, ...rest } = row.alerts
  return { ...rest, mode, ...(mode === "custom" ? { channels } : {}) }
}

/**
 * A bot's Alerts tab: its health as throne last judged it, where its down
 * alerts go (the defaults in Settings › Notifications, channels chosen for it,
 * or nowhere), its heartbeats, its hold, and what was last sent about it.
 */
export const BotAlerts = Html.component({
  name: "BotAlerts",
  props: Schema.Struct({ bot: Schema.String }),
  model: Schema.Struct({
    data: Schema.NullOr(Data),
    error: Schema.NullOr(Schema.String),
  }),
  message: BotAlertsMessage,
  events: BotAlertsEvents,
  restore: false,
}).make({
  init: ($) => $.set({ data: null, error: null }).run(LoadBotAlerts.make({ bot: $.props.bot })),
  update: {
    Loaded: ($, { data }) => $.evolve({ data, error: null }),
    FailedLoad: ($, { reason }) => $.evolve({ error: reason }),
    Saved: ($, { text }) =>
      $.evolve({ error: null })
        .run(LoadBotAlerts.make({ bot: $.props.bot }))
        .emit(BotAlertsEvents.Noticed({ text })),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    ChangedMode: ($, { mode }) => {
      const row = $.model.data?.row
      if (!row) return $.model
      const channels = (row.alerts.channels as ReadonlyArray<number> | undefined) ?? []
      return $.run(
        SendBotAlerts.make({
          method: "PUT",
          path: `/api/bots/${encodeURIComponent($.props.bot)}/alerts`,
          body: JSON.stringify(withRouting(row, mode, channels)),
          done: `${$.props.bot}'s alerts: ${mode === "inherit" ? "the defaults" : mode === "custom" ? "chosen channels" : "nowhere"}`,
        }),
      )
    },
    ToggledChannel: ($, { id }) => {
      const row = $.model.data?.row
      if (!row) return $.model
      const now = (row.alerts.channels as ReadonlyArray<number> | undefined) ?? []
      const channels = now.includes(id) ? now.filter((one) => one !== id) : [...now, id]
      return $.run(
        SendBotAlerts.make({
          method: "PUT",
          path: `/api/bots/${encodeURIComponent($.props.bot)}/alerts`,
          body: JSON.stringify(withRouting(row, "custom", channels)),
          done: `${$.props.bot}'s alert channels saved`,
        }),
      )
    },
    ClickedHold: ($) =>
      $.run(
        SendBotAlerts.make({
          method: "POST",
          path: `/api/bots/${encodeURIComponent($.props.bot)}/hold`,
          body: JSON.stringify({ reason: "held in its settings" }),
          done: `${$.props.bot} is held`,
        }),
      ),
    ClickedRelease: ($) =>
      $.run(
        SendBotAlerts.make({
          method: "DELETE",
          path: `/api/bots/${encodeURIComponent($.props.bot)}/hold`,
          body: "",
          done: `${$.props.bot} is released`,
        }),
      ),
  },
  view: (h, model) => {
    const data = model.data
    const error =
      model.error !== null &&
      h.p.class("text-13 text-bad").attr("role", "alert").children(model.error)
    if (data === null) {
      return Panel(h, { title: "Alerts" }, error || Loading(h, "Loading its alerts…"))
    }
    const row = data.row
    if (row === null)
      return Panel(h, { title: "Alerts" }, error, Hint(h, "Throne does not judge this bot yet."))
    const state = row.health?.state
    const routable = data.channels.filter((c) => c.kind !== "heartbeat")
    const chosen = (row.alerts.channels as ReadonlyArray<number> | undefined) ?? []
    const heartbeats = data.channels.filter(
      (c) => c.kind === "heartbeat" && c.config.bot === row.bot,
    )
    const health = Panel(
      h,
      { title: "Health" },
      error,
      h.div
        .class("flex flex-col gap-1")
        .attr("data-state", state ?? "")
        .children(
          State(
            h,
            markOf(state, row.alert.down),
            row.alert.down ? `Down: ${state}` : (state ?? "not judged yet"),
          ),
          row.health?.reason
            ? h.span.class("text-12 text-muted").children(row.health.reason)
            : false,
        ),
    )
    const route = Panel(
      h,
      { title: "Where its alerts go" },
      h.select
        .class(fieldClass("max-w-field"))
        .attr("aria-label", `Where ${row.bot}'s alerts go`)
        .value(row.mode)
        .on("change", ({ value }) => M.ChangedMode({ mode: value }))
        .children(
          h.option.key("inherit").attr("value", "inherit").children("The defaults"),
          h.option.key("custom").attr("value", "custom").children("Chosen channels"),
          h.option.key("off").attr("value", "off").children("Nowhere"),
        ),
      row.mode === "custom" &&
        (routable.length === 0
          ? h.span.class("text-12 text-muted").children("No alert channels to choose.")
          : h.div.class("flex flex-col gap-1").children(
              routable.map((c) =>
                Switch(h, {
                  on: chosen.includes(c.id),
                  label: c.name,
                  ...(c.enabled ? {} : { hint: "disabled" }),
                  message: M.ToggledChannel({ id: c.id }),
                }),
              ),
            )),
      heartbeats.length > 0 &&
        h.div
          .class("flex flex-col gap-1")
          .children(
            heartbeats.map((c) =>
              h.span.key(`hb${c.id}`).class("text-12 text-muted").children(`Heartbeat: ${c.name}`),
            ),
          ),
      Hint(
        h,
        "The defaults, the alert channels and the push to your devices are in Settings › Notifications.",
      ),
      h.div.children(
        ButtonLink(h, href(settingsRoute("notifications")), {
          kind: "link",
          label: "Settings › Notifications",
        }),
      ),
    )
    const hold = Panel(
      h,
      { title: "Hold" },
      row.hold.held
        ? h.p
            .class("text-13 text-ink")
            .children(
              `Held${row.hold.until ? ` until ${new Date(row.hold.until).toLocaleString()}` : ""}${row.hold.reason ? `: ${row.hold.reason}` : ""}`,
            )
        : h.p.class("text-13 text-muted").children("Not held."),
      h.div.children(
        row.hold.held
          ? Button(h, { label: "Release", ariaLabel: `Release ${row.bot}` }).on(
              "click",
              M.ClickedRelease(),
            )
          : Button(h, { label: "Hold", ariaLabel: `Hold ${row.bot}` }).on("click", M.ClickedHold()),
      ),
      Hint(
        h,
        "A hold is a deliberate outage: throne does not bring the bot back and its being gone alerts nobody, but a bot that is up and deaf still alerts. hold_bot can hold for minutes or until a time.",
      ),
    )
    const recent = Panel(
      h,
      { title: "Recent alerts" },
      data.deliveries.length === 0
        ? h.p.class("text-13 text-muted").children("Nothing sent about it yet.")
        : h.ul.class("flex flex-col gap-1").children(
            data.deliveries.slice(0, 10).map((d) =>
              h.li
                .key(String(d.id))
                .class("flex flex-wrap items-center gap-x-3 text-13")
                .children(
                  h.span.class("text-muted").children(new Date(d.at).toLocaleString()),
                  h.span.children(`${d.event} → ${d.channel_name}`),
                  d.status === "sent"
                    ? State(h, "running", "Sent")
                    : State(h, "error", d.error || "Failed"),
                ),
            ),
          ),
    )
    return h.div.class("flex flex-col gap-4").children(health, route, hold, recent)
  },
})
