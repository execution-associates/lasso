import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Meeting } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { meetingSpan } from "../domain/meeting.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Calendar, loadCalendar, loadNextMeeting, saveCalendar } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

/** What reading the calendar gave: its next meeting, none coming, or why it could not be read. */
const Check = Schema.Union([
  Schema.Struct({ state: Schema.Literal("reading") }),
  Schema.Struct({ state: Schema.Literal("read"), meeting: Schema.NullOr(Meeting) }),
  Schema.Struct({ state: Schema.Literal("failed"), reason: Schema.String }),
])

export const CalendarPanelMessage = UiSchema.TaggedEnum({
  Loaded: { calendar: Calendar },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { field: Schema.Literals(["url", "user", "password"]), value: Schema.String },
  Saved: {},
  SucceededSave: { calendar: Calendar },
  FailedSave: { reason: Schema.String },
  Checked: { check: Check },
})
const M = CalendarPanelMessage

export const LoadCalendar = Command.make("settings/LoadCalendar", {}, () =>
  Effect.promise(async () => {
    const answer = await loadCalendar()
    return answer.ok
      ? M.Loaded({ calendar: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

/** The address and the login; the password only when one was typed ("" keeps the saved one). */
export const SaveCalendar = Command.make(
  "settings/SaveCalendar",
  {
    args: { url: Schema.String, user: Schema.String, password: Schema.String },
    mode: "queue",
  },
  ({ url, user, password }) =>
    Effect.promise(async () => {
      const answer = await saveCalendar(password === "" ? { url, user } : { url, user, password })
      return answer.ok
        ? M.SucceededSave({ calendar: answer.value })
        : M.FailedSave({ reason: answer.reason })
    }),
)

/** The calendar read as Now reads it, so the panel says whether what is set works. */
export const CheckCalendar = Command.make("settings/CheckCalendar", {}, () =>
  Effect.promise(async () => {
    const answer = await loadNextMeeting()
    return M.Checked({
      check: answer.ok
        ? { state: "read", meeting: answer.value }
        : { state: "failed", reason: answer.reason },
    })
  }),
)

const Draft = Schema.Struct({ url: Schema.String, user: Schema.String, password: Schema.String })
const draftOf = (calendar: Calendar) => ({ url: calendar.url, user: calendar.user, password: "" })
const isSet = (calendar: Calendar) =>
  calendar.url !== "" && calendar.user !== "" && calendar.passwordSet

/**
 * Settings › Connections › Calendar: the CalDAV calendar whose next meeting Now shows. The
 * password is typed into a masked field and kept in lasso's database, never
 * shown again: the field says only that one is saved, and a new one replaces
 * it. Saved, the calendar is read at once and the panel says what came back:
 * the next meeting, none coming, or why it could not be read.
 */
export const CalendarPanel = Html.component({
  name: "CalendarPanel",
  props: Schema.Struct({ open: OpenRow, now: Schema.Number }),
  model: Schema.Struct({
    calendar: Schema.NullOr(Calendar),
    draft: Draft,
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    check: Schema.NullOr(Check),
  }),
  message: CalendarPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      calendar: null,
      draft: { url: "", user: "", password: "" },
      absent: false,
      error: null,
      saving: false,
      check: null,
    }).run(LoadCalendar.make()),
  update: {
    Loaded: ($, { calendar }) => {
      const loaded = $.evolve({ calendar, draft: draftOf(calendar), error: null })
      return isSet(calendar)
        ? loaded.evolve({ check: { state: "reading" } }).run(CheckCalendar.make())
        : loaded
    },
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    Saved: ($) => {
      if ($.model.saving) return $.model
      const { url, user, password } = $.model.draft
      return $.evolve({ error: null, saving: true }).run(
        SaveCalendar.make({ url: url.trim(), user: user.trim(), password }),
      )
    },
    SucceededSave: ($, { calendar }) => {
      const saved = $.evolve({ calendar, draft: draftOf(calendar), saving: false })
        .emit(SettingsSectionEvents.Noticed({ text: "Saved the calendar." }))
        .emit(SettingsSectionEvents.Changed({ what: "calendar" }))
      return isSet(calendar)
        ? saved.evolve({ check: { state: "reading" } }).run(CheckCalendar.make())
        : saved.evolve({ check: null })
    },
    FailedSave: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    Checked: ($, { check }) => $.evolve({ check }),
  },
  view: (h, model) => {
    const panel = {
      section: "connections" as const,
      row: "calendar",
      open: h.props.open,
      summary: model.absent
        ? "Not available"
        : model.calendar === null
          ? unread(model.error)
          : model.calendar.url === ""
            ? "Not set up"
            : model.calendar.user || model.calendar.url,
      title: "Calendar",
      hook: "calendar",
      description:
        "Now shows the next meeting from this CalDAV calendar, with the way to join it. Without one, Now counts what needs you.",
    }
    const error =
      model.error !== null &&
      h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.error)
    if (model.absent)
      return Setting(
        h,
        panel,
        h.p.class("empty text-13 text-muted").children("Not available on this lasso."),
      )
    if (model.calendar === null)
      return Setting(h, panel, error, model.error === null && Loading(h, "Loading the calendar…"))
    const draft = model.draft
    const saved = model.calendar
    const changed = draft.url !== saved.url || draft.user !== saved.user || draft.password !== ""
    const row = (
      field: "url" | "user" | "password",
      label: string,
      input: { readonly type: "url" | "email" | "password"; readonly placeholder: string },
      hint: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`calendar-${field}`) },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(h.id(`calendar-${field}`))
            .class(fieldClass("max-w-field min-w-0 flex-1 font-mono"))
            .attr("type", input.type)
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            // Not lasso's own login: a browser's password manager is not to fill it.
            .attr("autocomplete", input.type === "password" ? "new-password" : "off")
            .attr("placeholder", input.placeholder)
            .value(draft[field])
            .on("input", ({ value }) => M.Edited({ field, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    const check = model.check
    return Setting(
      h,
      panel,
      error,
      Form(
        h,
        row(
          "url",
          "Address",
          { type: "url", placeholder: "https://mail.example.com/dav/cal/me@example.com/default/" },
          "The calendar's CalDAV address (its collection, not the server's root), from your mail provider's settings.",
        ),
        row(
          "user",
          "Login",
          { type: "email", placeholder: "me@example.com" },
          "The name you sign in to it with.",
        ),
        row(
          "password",
          "Password",
          {
            type: "password",
            placeholder: saved.passwordSet ? "Saved · type a new one to replace it" : "",
          },
          "Kept in lasso's database and never shown again. An app password is best.",
        ),
      ),
      h.div.class("flex flex-wrap items-center gap-3").children(
        Button(h, {
          kind: "primary",
          label: model.saving ? "Saving…" : "Save",
          pending: model.saving,
        })
          .attr("disabled", changed && !model.saving ? undefined : "")
          .on("click", M.Saved()),
        check !== null &&
          (check.state === "reading"
            ? Loading(h, "Reading the calendar…", { hook: "calendar-check" })
            : check.state === "failed"
              ? h.p
                  .class("calendar-check text-12 text-bad")
                  .attr("role", "alert")
                  .children(check.reason)
              : h.p
                  .class("calendar-check text-12 text-muted")
                  .attr("role", "status")
                  .children(
                    check.meeting === null
                      ? "It works: no meetings in the next 7 days."
                      : `It works. Next: ${check.meeting.title}, ${meetingSpan(h.props.now, check.meeting)}.`,
                  )),
      ),
    )
  },
})
