import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { clockIn, PreviewAnswer } from "../domain/chat.ts"
import { browserZone, tomorrowAtNine, wallInput, wallValid, zoneKnown } from "../domain/schedule.ts"
import { cronOfWords, describeCron } from "../domain/time.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Switch } from "../ui/Switch.ts"

/** A job as chat lists it, with the command a watch runs when chat keeps one. */
export const JobRow = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  name: Schema.String,
  message: Schema.String,
  /** Five cron fields; "" for a one-off. */
  cron: Schema.String,
  /** A one-off's instant: it fires once then. */
  once_at: Schema.optionalKey(Schema.String),
  /** A one-off whose time has come: it fired, or was missed, and never fires again. */
  done: Schema.optionalKey(Schema.Boolean),
  time_zone: Schema.String,
  enabled: Schema.Boolean,
  next_run: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.String),
  last_status: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
})
export type JobRow = typeof JobRow.Type

const Field = Schema.Literals(["name", "schedule", "onceAt", "zone", "message", "command"])

export const JobFormMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  ClickedCancel: {},
  UpdatedField: { field: Field, value: Schema.String },
  ToggledWatch: { on: Schema.Boolean },
  PickedOnce: { once: Schema.Boolean },
  SucceededPreviewSchedule: { key: Schema.String, times: Schema.Array(Schema.String) },
  FailedPreviewSchedule: { key: Schema.String, reason: Schema.String },
  SubmittedForm: {},
  SucceededCreateJob: { job: JobRow },
  FailedCreateJob: { reason: Schema.String },
  SucceededUpdateJob: { job: JobRow },
})

export const JobFormEvents = UiSchema.TaggedEnum({
  /** Chat has the job. */
  Created: { job: JobRow },
  /** Chat has the job as edited. */
  Saved: { job: JobRow },
  /** The editor was put away unsaved. */
  Closed: {},
})

const nonsense = "throne's answer made no sense"
const decodePreview = Schema.decodeUnknownSync(PreviewAnswer)
const decodeJob = Schema.decodeUnknownSync(Schema.Struct({ job: JobRow }))

/** A schedule's preview key: five cron fields, or `once:` and a one-off's wall-clock time. */
export const previewKey = (cron: string, zone: string) => `${cron}\n${zone}`
const onceKey = (at: string) => `once:${at}`

/** Asks chat when a schedule would next fire, before anything is saved. */
export const PreviewSchedule = Command.make(
  "jobs/PreviewSchedule",
  { args: { cron: Schema.String, zone: Schema.String } },
  ({ cron, zone }) =>
    Effect.promise(async () => {
      const key = previewKey(cron, zone)
      const once = cron.startsWith("once:") ? cron.slice(5) : null
      const answer = await request(
        "POST",
        "/api/bot-job-schedule",
        once === null ? { cron, time_zone: zone, count: 5 } : { once_at: once, time_zone: zone },
      )
      if (!answer.ok) return JobFormMessage.FailedPreviewSchedule({ key, reason: answer.reason })
      try {
        return JobFormMessage.SucceededPreviewSchedule({
          key,
          times: decodePreview(answer.body).times,
        })
      } catch {
        return JobFormMessage.FailedPreviewSchedule({ key, reason: nonsense })
      }
    }),
)

/** Adds a job to the bot. A watch's command goes along; a chat that has no watches ignores it. */
export const CreateJob = Command.make(
  "jobs/CreateJob",
  {
    args: {
      bot: Schema.String,
      name: Schema.String,
      message: Schema.String,
      /** Five cron fields, or "" for a one-off. */
      cron: Schema.String,
      /** A one-off's wall-clock time in time_zone, or "" for a cron. */
      once_at: Schema.String,
      time_zone: Schema.String,
      command: Schema.NullOr(Schema.String),
    },
  },
  ({ bot, command, cron, once_at, ...job }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/bot-jobs/${encodeURIComponent(bot)}`, {
        ...job,
        ...(once_at === "" ? { cron } : { once_at }),
        ...(command === null ? {} : { command }),
      })
      if (!answer.ok) return JobFormMessage.FailedCreateJob({ reason: answer.reason })
      try {
        return JobFormMessage.SucceededCreateJob(decodeJob(answer.body))
      } catch {
        return JobFormMessage.FailedCreateJob({ reason: nonsense })
      }
    }),
)

/** Changes a job: only what the form changed is sent, so a fired one-off left alone stays done. */
export const UpdateJob = Command.make(
  "jobs/UpdateJob",
  {
    args: {
      bot: Schema.String,
      id: Schema.String,
      patch: Schema.Record(Schema.String, Schema.String),
    },
  },
  ({ bot, id, patch }) =>
    Effect.promise(async () => {
      const answer = await request(
        "PATCH",
        `/api/bot-jobs/${encodeURIComponent(bot)}/${encodeURIComponent(id)}`,
        patch,
      )
      if (!answer.ok) return JobFormMessage.FailedCreateJob({ reason: answer.reason })
      try {
        return JobFormMessage.SucceededUpdateJob(decodeJob(answer.body))
      } catch {
        return JobFormMessage.FailedCreateJob({ reason: nonsense })
      }
    }),
)

const JobFormModel = Schema.Struct({
  open: Schema.Boolean,
  name: Schema.String,
  /** Once at a date and time, or repeating on a cron. */
  once: Schema.Boolean,
  /** A one-off's date and time on the zone's clock, as a datetime-local input holds it. */
  onceAt: Schema.String,
  /** When it runs, in plain words or five cron fields. */
  schedule: Schema.String,
  /** The IANA zone the schedule is read on. Required: chat reads nothing in UTC by default. */
  zone: Schema.String,
  message: Schema.String,
  watch: Schema.Boolean,
  command: Schema.String,
  /** The next fire times chat gave for one schedule and zone, or why it gave none. */
  preview: Schema.NullOr(
    Schema.Struct({
      key: Schema.String,
      times: Schema.Array(Schema.String),
      reason: Schema.NullOr(Schema.String),
    }),
  ),
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})
type JobFormModel = typeof JobFormModel.Type

/**
 * The schedule and zone to ask chat about, when both make sense so far. A
 * one-off is asked about as `once:<time>` in the cron's place.
 */
const wanted = (model: Pick<JobFormModel, "schedule" | "zone" | "once" | "onceAt">) => {
  const zone = model.zone.trim()
  if (!zoneKnown(zone)) return null
  if (model.once)
    return wallValid(model.onceAt) ? { cron: onceKey(model.onceAt.trim()), zone } : null
  const cron = cronOfWords(model.schedule)
  return cron !== null ? { cron, zone } : null
}

/** The job being edited, when the form is its editor. */
type Editing = JobRow | undefined

/** A one-off being edited whose time has not been touched: saving leaves it as it is. */
const onceUntouched = (model: JobFormModel, job: Editing) =>
  job?.once_at !== undefined &&
  model.once &&
  model.onceAt.trim() === wallInput(Date.parse(job.once_at), job.time_zone) &&
  model.zone.trim() === job.time_zone

const ready = (model: JobFormModel) =>
  wanted(model) !== null &&
  model.name.trim() !== "" &&
  model.message.trim() !== "" &&
  (!model.watch || model.command.trim() !== "")

const blank = {
  name: "",
  once: false,
  onceAt: "",
  schedule: "every weekday at 8:30",
  message: "",
  watch: false,
  command: "",
  preview: null,
  saving: false,
  error: null,
}

const JobFormProps = Schema.Struct({
  bot: Schema.String,
  /** The job this form edits; without it the form adds one. */
  job: Schema.optionalKey(JobRow),
})

/** The form's fields for a job being edited. */
const fieldsOf = (job: JobRow) => ({
  name: job.name,
  once: job.once_at !== undefined,
  onceAt: job.once_at === undefined ? "" : wallInput(Date.parse(job.once_at), job.time_zone),
  schedule: job.cron === "" ? blank.schedule : job.cron,
  zone: job.time_zone,
  message: job.message,
  watch: job.command !== undefined && job.command !== "",
  command: job.command ?? "",
})

/** What an edit changed, as chat's PATCH takes it. */
const patchOf = (model: JobFormModel, job: JobRow, cron: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const name = model.name.trim()
  if (name !== job.name) out.name = name
  if (model.message.trim() !== job.message) out.message = model.message.trim()
  if (model.zone.trim() !== job.time_zone) out.time_zone = model.zone.trim()
  if (model.once) {
    if (!onceUntouched(model, job)) out.once_at = model.onceAt.trim()
  } else if (cron !== job.cron) {
    out.cron = cron
  }
  const command = model.watch ? model.command.trim() : ""
  if (command !== (job.command ?? "")) out.command = command
  return out
}

/**
 * The form that adds a job: a name, when it runs in plain words or cron and
 * on which clock, what the bot is told, and for a watch, the command whose
 * output it reads. Chat says back when the schedule fires next.
 */
export const JobForm = Html.component({
  name: "JobForm",
  props: JobFormProps,
  model: JobFormModel,
  message: JobFormMessage,
  events: JobFormEvents,
  restore: false,
}).make({
  init: ($) => {
    const job = $.props.job
    if (job === undefined) return $.set({ ...blank, open: false, zone: browserZone() })
    const opened = $.set({ ...blank, ...fieldsOf(job), open: true })
    const ask = wanted(opened.model)
    return ask ? opened.run(PreviewSchedule.make(ask)) : opened
  },
  update: {
    ClickedOpen: ($) => {
      const opened = $.evolve({ open: true, error: null })
      const ask = wanted($.model)
      return ask ? opened.run(PreviewSchedule.make(ask)) : opened
    },
    ClickedCancel: ($) =>
      $.props.job === undefined
        ? $.evolve({ open: false, error: null })
        : $.evolve({ error: null }).emit(JobFormEvents.Closed()),
    PickedOnce: ($, { once }) => {
      const onceAt =
        once && $.model.onceAt === ""
          ? tomorrowAtNine(Date.now(), $.model.zone.trim() || browserZone())
          : $.model.onceAt
      const next = { ...$.model, once, onceAt, error: null }
      const ask = wanted(next)
      return ask ? $.set(next).run(PreviewSchedule.make(ask)) : $.set(next)
    },
    UpdatedField: ($, { field, value }) => {
      const next = { ...$.model, [field]: value }
      const typed = $.set({ ...next, error: null })
      const before = wanted($.model)
      const ask = wanted(next)
      // Only a change to when it fires is worth asking chat again.
      return ask && (before?.cron !== ask.cron || before.zone !== ask.zone)
        ? typed.run(PreviewSchedule.make(ask))
        : typed
    },
    ToggledWatch: ($, { on }) => $.evolve({ watch: on }),
    SucceededPreviewSchedule: ($, { key, times }) =>
      $.evolve({ preview: { key, times, reason: null } }),
    FailedPreviewSchedule: ($, { key, reason }) =>
      $.evolve({ preview: { key, times: [], reason } }),
    SubmittedForm: ($) => {
      const ask = wanted($.model)
      if ($.model.saving || ask === null || !ready($.model)) return $.model
      const cron = $.model.once ? "" : ask.cron
      const job = $.props.job
      if (job !== undefined) {
        const patch = patchOf($.model, job, cron)
        if (Object.keys(patch).length === 0) return $.emit(JobFormEvents.Closed())
        return $.evolve({ saving: true, error: null }).run(
          UpdateJob.make({ bot: job.bot, id: job.id, patch }),
        )
      }
      return $.evolve({ saving: true, error: null }).run(
        CreateJob.make({
          bot: $.props.bot,
          name: $.model.name.trim(),
          message: $.model.message.trim(),
          cron,
          once_at: $.model.once ? $.model.onceAt.trim() : "",
          time_zone: ask.zone,
          command: $.model.watch ? $.model.command.trim() : null,
        }),
      )
    },
    SucceededCreateJob: ($, { job }) =>
      $.evolve({ ...blank, open: false }).emit(JobFormEvents.Created({ job })),
    SucceededUpdateJob: ($, { job }) =>
      $.evolve({ saving: false }).emit(JobFormEvents.Saved({ job })),
    FailedCreateJob: ($, { reason }) => $.evolve({ saving: false, error: reason }),
  },
  view: (h, model) => {
    if (!model.open) {
      return h.div
        .class("jobform-closed")
        .children(
          Button(h, { label: "Add a job", hook: "bg-plate" }).on(
            "click",
            JobFormMessage.ClickedOpen(),
          ),
        )
    }
    const job = h.props.job
    const title = job === undefined ? "Add a job" : `Edit ${job.name}`
    const cron = cronOfWords(model.schedule)
    const ask = wanted(model)
    const preview =
      ask !== null && model.preview?.key === previewKey(ask.cron, ask.zone) ? model.preview : null
    const zoneBad = model.zone.trim() !== "" && !zoneKnown(model.zone.trim())
    // A fired one-off left as it was: its time has passed, and that is no fault.
    const kept = onceUntouched(model, job)
    const onceBad = !wallValid(model.onceAt) || (!kept && (preview?.reason ?? null) !== null)
    const bad = model.once ? onceBad : cron === null || (preview?.reason ?? null) !== null
    const onceStatus = () =>
      !wallValid(model.onceAt)
        ? "Pick a date and a time."
        : ask === null
          ? "Once, when the time zone is one this browser knows."
          : kept && job?.done
            ? `Done: it was due ${clockIn(job.once_at ?? "", job.time_zone)}${job.last_run ? `, ran ${clockIn(job.last_run, job.time_zone)}` : ""}.`
            : kept && job?.once_at
              ? `Once, ${clockIn(job.once_at, job.time_zone)}, then never again.`
              : preview === null
                ? "Once, asking throne…"
                : preview.reason !== null
                  ? `Once: ${preview.reason}`
                  : preview.times[0] === undefined
                    ? "Never fires"
                    : `Once, ${clockIn(preview.times[0], ask.zone)}, then never again.`
    const when = model.once
      ? FormRow(
          h,
          { label: "On", for: h.id("once"), key: "once" },
          h.input
            .id(h.id("once"))
            .class(fieldClass("max-w-field font-mono"))
            .attr("type", "datetime-local")
            .attr("aria-describedby", h.id("preview"))
            .attr("aria-invalid", onceBad ? "true" : undefined)
            .value(model.onceAt)
            .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "onceAt", value })),
          h.p
            .id(h.id("preview"))
            .class(
              "jobform-preview basis-full text-12",
              onceBad ? "jobform-preview-bad text-muted" : "text-ink",
            )
            .attr("role", "status")
            .children(onceStatus()),
        )
      : null
    return Panel(
      h,
      { title, hook: "jobform-panel" },
      h.form
        .class("jobform flex flex-col gap-3")
        .attr("aria-label", title)
        .attr("novalidate", "")
        .on("submit", JobFormMessage.SubmittedForm(), { preventDefault: true })
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Name", for: h.id("name"), key: "name" },
              h.input
                .id(h.id("name"))
                .class(fieldClass("max-w-field"))
                .attr("autocomplete", "off")
                .attr("placeholder", "Morning brief")
                .value(model.name)
                .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "name", value })),
            ),
            FormRow(
              h,
              { label: "Runs", key: "runs" },
              Segmented(h, {
                label: "Runs",
                hook: "jobform-runs",
                items: [
                  {
                    label: "Repeat (cron)",
                    on: !model.once,
                    message: JobFormMessage.PickedOnce({ once: false }),
                  },
                  {
                    label: "Once at",
                    on: model.once,
                    message: JobFormMessage.PickedOnce({ once: true }),
                  },
                ],
              }),
            ),
            when ??
              FormRow(
                h,
                { label: "When", for: h.id("schedule"), key: "schedule" },
                h.input
                  .id(h.id("schedule"))
                  .class(fieldClass("max-w-field font-mono"))
                  .attr("autocomplete", "off")
                  .attr("placeholder", "every weekday at 8:30, or 30 8 * * 1-5")
                  .attr("aria-describedby", h.id("preview"))
                  .attr("aria-invalid", cron === null ? "true" : undefined)
                  .value(model.schedule)
                  .on("input", ({ value }) =>
                    JobFormMessage.UpdatedField({ field: "schedule", value }),
                  ),
                h.p
                  .id(h.id("preview"))
                  .class(
                    "jobform-preview basis-full text-12",
                    bad ? "jobform-preview-bad text-muted" : "text-ink",
                  )
                  .attr("role", "status")
                  .children(
                    cron === null
                      ? "Try “every 15 minutes”, “fridays at 4pm”, or five cron fields."
                      : [
                          h.span.class("font-mono text-accent").children(cron),
                          h.span
                            .class("sep mx-2 text-muted")
                            .attr("aria-hidden", "true")
                            .children("·"),
                          describeCron(cron),
                          ask === null
                            ? ", once the time zone is one this browser knows"
                            : preview === null
                              ? ", asking throne…"
                              : preview.reason !== null
                                ? `: ${preview.reason}`
                                : preview.times[0] === undefined
                                  ? ", never fires"
                                  : `, next ${clockIn(preview.times[0], ask.zone)}`,
                        ],
                  ),
              ),
            FormRow(
              h,
              { label: "Time zone", for: h.id("zone"), key: "zone" },
              h.input
                .id(h.id("zone"))
                .class(fieldClass("max-w-field font-mono"))
                .attr("autocomplete", "off")
                .attr("spellcheck", "false")
                .attr("placeholder", "America/Los_Angeles")
                .attr("aria-invalid", zoneBad || model.zone.trim() === "" ? "true" : undefined)
                .value(model.zone)
                .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "zone", value })),
            ),
            FormRow(
              h,
              { label: "Tell the bot", for: h.id("message"), key: "message" },
              h.textarea
                .id(h.id("message"))
                .class(areaClass())
                .attr("rows", "2")
                .attr("placeholder", "Read my inboxes and send me a brief in Week of.")
                .value(model.message)
                .on("input", ({ value }) =>
                  JobFormMessage.UpdatedField({ field: "message", value }),
                ),
            ),
            FormRow(
              h,
              { label: "Watch", key: "watch" },
              Switch(h, {
                on: model.watch,
                label:
                  "A watch: run a command first, and tell the bot only when it prints something",
                message: JobFormMessage.ToggledWatch({ on: !model.watch }),
              }),
            ),
            model.watch &&
              FormRow(
                h,
                { label: "Command, in the bot's folder", for: h.id("command"), key: "command" },
                h.input
                  .id(h.id("command"))
                  .class(fieldClass("max-w-field font-mono"))
                  .attr("autocomplete", "off")
                  .attr("placeholder", "bin/invoices --new --since 1h")
                  .value(model.command)
                  .on("input", ({ value }) =>
                    JobFormMessage.UpdatedField({ field: "command", value }),
                  ),
              ),
          ),
          model.error !== null &&
            h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
          h.div.class("form-actions flex gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              label:
                job === undefined
                  ? model.saving
                    ? "Adding…"
                    : "Add job"
                  : model.saving
                    ? "Saving…"
                    : "Save",
              pending: model.saving,
            }).disabled(!ready(model) || model.saving || (model.once && onceBad)),
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              JobFormMessage.ClickedCancel(),
            ),
          ),
        ),
    )
  },
})
