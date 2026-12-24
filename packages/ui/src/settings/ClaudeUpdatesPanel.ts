import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import type { MarkKind } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Intro } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"
import { Table } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine, State } from "./parts.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

// ---- what the server answers (api-claude-updates.ts) ----

const Check = Schema.Struct({
  name: Schema.String,
  machine: Schema.NullOr(Schema.String),
  running: Schema.NullOr(Schema.String),
  installed: Schema.NullOr(Schema.String),
  latest: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  would: Schema.String,
  reason: Schema.String,
  updated: Schema.NullOr(
    Schema.Struct({ from: Schema.String, to: Schema.String, at: Schema.String }),
  ),
})
type Check = typeof Check.Type

const View = Schema.Struct({
  enabled: Schema.Boolean,
  time: Schema.String,
  timezone: Schema.String,
  nextRun: Schema.NullOr(Schema.String),
  inWindow: Schema.Boolean,
  windowMinutes: Schema.Number,
  latest: Schema.NullOr(Schema.String),
  bots: Schema.Array(Check),
})
type View = typeof View.Type

const decodeView = Schema.decodeUnknownSync(View)

export const ClaudeUpdatesMessage = UiSchema.TaggedEnum({
  Loaded: { view: View, withBots: Schema.Boolean },
  FailedLoad: { reason: Schema.String },
  ToggledEnabled: {},
  EditedTime: { value: Schema.String },
  EditedZone: { value: Schema.String },
  Submitted: {},
  Saved: { view: View, text: Schema.String },
  Failed: { reason: Schema.String },
  ClickedCheck: {},
})
const M = ClaudeUpdatesMessage

const viewOf = (body: unknown): View => decodeView((body as { updates?: unknown }).updates)

/** The setting and, with `bots`, every bot read now: what the next run would do. */
export const LoadClaudeUpdates = Command.make(
  "settings/LoadClaudeUpdates",
  { args: { bots: Schema.Boolean } },
  ({ bots }) =>
    Effect.promise(async () => {
      const answer = await request("GET", `/api/claude-updates${bots ? "" : "?bots=false"}`)
      if (!answer.ok) return M.FailedLoad({ reason: answer.reason })
      try {
        return M.Loaded({ view: viewOf(answer.body), withBots: bots })
      } catch {
        return M.FailedLoad({ reason: "throne's answer made no sense" })
      }
    }),
)

export const SaveClaudeUpdates = Command.make(
  "settings/SaveClaudeUpdates",
  { args: { body: Schema.String, text: Schema.String } },
  ({ body, text }) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", "/api/claude-updates", JSON.parse(body))
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      try {
        return M.Saved({ view: viewOf(answer.body), text })
      } catch {
        return M.Failed({ reason: "throne's answer made no sense" })
      }
    }),
)

const save = (change: Record<string, unknown>, text: string) =>
  SaveClaudeUpdates.make({ body: JSON.stringify(change), text })

const verdictMark: Record<string, MarkKind> = {
  restart: "starting",
  busy: "working",
  current: "running",
  stopped: "stopped",
  unknown: "error",
}

const verdictWords: Record<string, string> = {
  restart: "Would restart",
  busy: "Behind, busy",
  current: "Up to date",
  stopped: "Not running",
  unknown: "Can't tell",
}

/** "updated from 2.1.326 on Nov 29 at 04:00", as this table says it. */
export const updatedWords = (updated: { from: string; to: string; at: string } | null): string => {
  if (!updated) return ""
  const at = new Date(updated.at)
  const day = at.toLocaleDateString([], { month: "short", day: "numeric" })
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
  return `updated from ${updated.from} on ${day} at ${time}`
}

/**
 * Settings › Agents › Claude Code updates: once a day at the chosen time, in
 * the chosen zone, every claude bot whose machine has a newer Claude Code
 * installed than it runs is restarted onto it, on its own session, when
 * herdr-core says it is between turns. The table is a dry run read now: what
 * the next run would do with each bot.
 */
export const ClaudeUpdatesPanel = Html.component({
  name: "ClaudeUpdatesPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    view: Schema.NullOr(View),
    /** Whether `view.bots` was read (a save answers without them). */
    read: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    time: Schema.String,
    zone: Schema.String,
    busy: Schema.Boolean,
    checking: Schema.Boolean,
  }),
  message: ClaudeUpdatesMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      view: null,
      read: false,
      error: null,
      time: "",
      zone: "",
      busy: false,
      checking: true,
    }).run(LoadClaudeUpdates.make({ bots: false })),
  update: {
    Loaded: ($, { view, withBots }) => {
      const loaded = $.evolve({
        // The bots' answer read its settings before it looked at every bot: a
        // change made meanwhile is newer, so only what it found is taken.
        view:
          $.model.view === null
            ? view
            : withBots
              ? { ...$.model.view, bots: view.bots, latest: view.latest }
              : { ...view, bots: $.model.view.bots },
        read: $.model.read || withBots,
        error: null,
        checking: false,
        // The bots' answer comes later: what was typed meanwhile stays.
        ...($.model.view === null ? { time: view.time, zone: view.timezone } : {}),
      })
      // What it is set to first; each bot's version takes longer to read.
      return withBots || $.model.read ? loaded : loaded.run(LoadClaudeUpdates.make({ bots: true }))
    },
    FailedLoad: ($, { reason }) => $.evolve({ error: reason, checking: false }),
    ToggledEnabled: ($) => {
      const view = $.model.view
      return view
        ? $.evolve({ busy: true }).run(
            save(
              { enabled: !view.enabled },
              view.enabled ? "Daily Claude Code updates off" : "Daily Claude Code updates on",
            ),
          )
        : $.model
    },
    EditedTime: ($, { value }) => $.evolve({ time: value }),
    EditedZone: ($, { value }) => $.evolve({ zone: value }),
    Submitted: ($) =>
      $.evolve({ busy: true }).run(
        save(
          { time: $.model.time.trim(), timezone: $.model.zone.trim() },
          `Claude Code updates at ${$.model.time.trim()} ${$.model.zone.trim()}`,
        ),
      ),
    Saved: ($, { view, text }) =>
      $.evolve({
        busy: false,
        error: null,
        view: { ...view, bots: $.model.view?.bots ?? [] },
        time: view.time,
        zone: view.timezone,
      }).emit(SettingsSectionEvents.Noticed({ text })),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedCheck: ($) => $.evolve({ checking: true }).run(LoadClaudeUpdates.make({ bots: true })),
  },
  view: (h, model) => {
    const view = model.view
    const setting = {
      section: "agents" as const,
      row: "updates",
      open: h.props.open,
      summary: view === null ? unread(model.error) : view.enabled ? `Daily at ${view.time}` : "Off",
      title: "Claude Code updates",
      hook: "claude-updates",
    }
    if (view === null) {
      return Setting(
        h,
        setting,
        model.error !== null
          ? ErrorLine(h, model.error)
          : Skeleton(h, { label: "Reading each bot's Claude Code…", rows: 3 }),
      )
    }
    const edited = model.time.trim() !== view.time || model.zone.trim() !== view.timezone
    const next =
      view.enabled && view.nextRun
        ? `Next run ${new Date(view.nextRun).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })} here${view.inWindow ? "; today's is under way" : ""}.`
        : "Off: no bot is restarted for an update."
    const versions = (row: Check) =>
      row.running === null
        ? "—"
        : row.installed !== null && row.installed !== row.running
          ? `${row.running} → ${row.installed}`
          : row.running
    return Setting(
      h,
      setting,
      Intro(
        h,
        `Claude Code installs its updates in the background, but a running bot keeps the version it started with. Once a day, every bot whose machine has a newer Claude Code installed than it runs is restarted onto it, on the same conversation, when it is between turns. A busy bot is tried every minute for ${Math.round(view.windowMinutes / 60)} hours, then waits for the next day.`,
      ),
      model.error !== null && ErrorLine(h, model.error),
      Switch(h, {
        on: view.enabled,
        label: "Restart bots onto a newer Claude Code once a day",
        hint: next,
        message: M.ToggledEnabled(),
        disabled: model.busy,
      }),
      h.form
        .class("flex flex-col gap-3 border-t border-line pt-3")
        .attr("novalidate", "")
        .attr("aria-label", "When Claude Code updates run")
        .on("submit", M.Submitted(), { preventDefault: true })
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Time of day", for: h.id("time"), key: "time" },
              h.input
                .id(h.id("time"))
                .class(fieldClass("max-w-24"))
                .attr("type", "time")
                .value(model.time)
                .on("input", ({ value }) => M.EditedTime({ value })),
              Hint(h, "On a 24-hour clock, in the timezone below."),
            ),
            FormRow(
              h,
              { label: "Timezone", for: h.id("zone"), key: "zone" },
              h.input
                .id(h.id("zone"))
                .class(fieldClass("max-w-field font-mono"))
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "America/Los_Angeles")
                .value(model.zone)
                .on("input", ({ value }) => M.EditedZone({ value })),
              Hint(h, "An IANA name, such as America/Los_Angeles, Europe/Berlin or UTC."),
            ),
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              label: model.busy ? "Saving…" : "Save",
              pending: model.busy,
            }).disabled(!edited || model.busy),
          ),
        ),
      h.div.class("flex flex-col gap-2 border-t border-line pt-3").children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.span
            .class("text-13 text-muted")
            .children(
              view.latest
                ? `What the next run would do now. Newest released: ${view.latest}.`
                : "What the next run would do now.",
            ),
          Button(h, {
            label: model.checking ? "Checking…" : "Check now",
            pending: model.checking,
          })
            .disabled(model.checking)
            .on("click", M.ClickedCheck()),
        ),
        !model.read
          ? Skeleton(h, { label: "Reading each bot's Claude Code…", rows: 2 })
          : view.bots.length === 0
            ? Empty(h, "No bots.")
            : Table(h, {
                hook: "claude-updates-bots",
                label: "Each bot's Claude Code",
                rowHeader: true,
                stack: true,
                columns: [
                  { label: "Bot" },
                  { label: "Claude Code" },
                  { label: "Next run", wrap: true },
                  { label: "Last update", wrap: true },
                ],
                rows: view.bots.map((row) => ({
                  key: row.name,
                  muted: row.would === "stopped",
                  cells: [
                    h.span.class("font-mono text-13 text-strong").children(row.name),
                    h.span.class("font-mono text-13").children(versions(row)),
                    h.span
                      .attr("title", row.reason)
                      .children(
                        State(
                          h,
                          verdictMark[row.would] ?? null,
                          verdictWords[row.would] ?? row.would,
                        ),
                      ),
                    h.span
                      .class("text-13 text-muted")
                      .children(
                        row.updated ? `${row.updated.to}, ${updatedWords(row.updated)}` : "—",
                      ),
                  ],
                })),
              }),
      ),
    )
  },
})
