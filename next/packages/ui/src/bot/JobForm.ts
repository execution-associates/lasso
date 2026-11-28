import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { clockIn, PreviewAnswer } from "../domain/parley.ts"
import { browserZone, zoneKnown } from "../domain/schedule.ts"
import { cronOfWords, describeCron } from "../domain/time.ts"

/** A job as parley lists it, with the command a watch runs when parley keeps one. */
export const JobRow = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  name: Schema.String,
  message: Schema.String,
  cron: Schema.String,
  time_zone: Schema.String,
  enabled: Schema.Boolean,
  next_run: Schema.optionalKey(Schema.String),
  last_run: Schema.optionalKey(Schema.String),
  last_status: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
})
export type JobRow = typeof JobRow.Type

const Field = Schema.Literals(["name", "schedule", "zone", "message", "command"])

export const JobFormMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  ClickedCancel: {},
  UpdatedField: { field: Field, value: Schema.String },
  ToggledWatch: { on: Schema.Boolean },
  SucceededPreviewSchedule: { key: Schema.String, times: Schema.Array(Schema.String) },
  FailedPreviewSchedule: { key: Schema.String, reason: Schema.String },
  SubmittedForm: {},
  SucceededCreateJob: { job: JobRow },
  FailedCreateJob: { reason: Schema.String },
})

export const JobFormEvents = UiSchema.TaggedEnum({
  /** Parley has the job. */
  Created: { job: JobRow },
})

const nonsense = "parley's answer made no sense"
const decodePreview = Schema.decodeUnknownSync(PreviewAnswer)
const decodeJob = Schema.decodeUnknownSync(Schema.Struct({ job: JobRow }))

export const previewKey = (cron: string, zone: string) => `${cron}\n${zone}`

/** Asks parley when a schedule would next fire, before anything is saved. */
export const PreviewSchedule = Command.make(
  "jobs/PreviewSchedule",
  { args: { cron: Schema.String, zone: Schema.String } },
  ({ cron, zone }) =>
    Effect.promise(async () => {
      const key = previewKey(cron, zone)
      const answer = await request("POST", "/api/parley/jobs/preview", {
        cron,
        time_zone: zone,
        count: 5,
      })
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

/** Adds a job to the bot. A watch's command goes along; a parley that has no watches ignores it. */
export const CreateJob = Command.make(
  "jobs/CreateJob",
  {
    args: {
      bot: Schema.String,
      name: Schema.String,
      message: Schema.String,
      cron: Schema.String,
      time_zone: Schema.String,
      command: Schema.NullOr(Schema.String),
    },
  },
  ({ bot, command, ...job }) =>
    Effect.promise(async () => {
      const answer = await request(
        "POST",
        `/api/parley/bots/${encodeURIComponent(bot)}/jobs`,
        command === null ? job : { ...job, command },
      )
      if (!answer.ok) return JobFormMessage.FailedCreateJob({ reason: answer.reason })
      try {
        return JobFormMessage.SucceededCreateJob(decodeJob(answer.body))
      } catch {
        return JobFormMessage.FailedCreateJob({ reason: nonsense })
      }
    }),
)

const JobFormModel = Schema.Struct({
  open: Schema.Boolean,
  name: Schema.String,
  /** When it runs, in plain words or five cron fields. */
  schedule: Schema.String,
  /** The IANA zone the schedule is read on. Required: parley reads nothing in UTC by default. */
  zone: Schema.String,
  message: Schema.String,
  watch: Schema.Boolean,
  command: Schema.String,
  /** The next fire times parley gave for one schedule and zone, or why it gave none. */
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

/** The schedule and zone to ask parley about, when both make sense so far. */
const wanted = (model: Pick<JobFormModel, "schedule" | "zone">) => {
  const cron = cronOfWords(model.schedule)
  const zone = model.zone.trim()
  return cron !== null && zoneKnown(zone) ? { cron, zone } : null
}

const ready = (model: JobFormModel) =>
  wanted(model) !== null &&
  model.name.trim() !== "" &&
  model.message.trim() !== "" &&
  (!model.watch || model.command.trim() !== "")

const blank = {
  name: "",
  schedule: "every weekday at 8:30",
  message: "",
  watch: false,
  command: "",
  preview: null,
  saving: false,
  error: null,
}

const JobFormProps = Schema.Struct({ bot: Schema.String })

/**
 * The form that adds a job: a name, when it runs in plain words or cron and
 * on which clock, what the bot is told, and for a watch, the command whose
 * output it reads. Parley says back when the schedule fires next.
 */
export const JobForm = Html.component({
  name: "JobForm",
  props: JobFormProps,
  model: JobFormModel,
  message: JobFormMessage,
  events: JobFormEvents,
  restore: false,
}).make({
  init: ($) => $.set({ ...blank, open: false, zone: browserZone() }),
  update: {
    ClickedOpen: ($) => {
      const opened = $.evolve({ open: true, error: null })
      const ask = wanted($.model)
      return ask ? opened.run(PreviewSchedule.make(ask)) : opened
    },
    ClickedCancel: ($) => $.evolve({ open: false, error: null }),
    UpdatedField: ($, { field, value }) => {
      const next = { ...$.model, [field]: value }
      const typed = $.set({ ...next, error: null })
      const before = wanted($.model)
      const ask = wanted(next)
      // Only a change to when it fires is worth asking parley again.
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
      return $.evolve({ saving: true, error: null }).run(
        CreateJob.make({
          bot: $.props.bot,
          name: $.model.name.trim(),
          message: $.model.message.trim(),
          cron: ask.cron,
          time_zone: ask.zone,
          command: $.model.watch ? $.model.command.trim() : null,
        }),
      )
    },
    SucceededCreateJob: ($, { job }) =>
      $.evolve({ ...blank, open: false }).emit(JobFormEvents.Created({ job })),
    FailedCreateJob: ($, { reason }) => $.evolve({ saving: false, error: reason }),
  },
  view: (h, model) => {
    if (!model.open) {
      return h.div
        .class("jobform-closed")
        .children(
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", JobFormMessage.ClickedOpen())
            .children("Add a job"),
        )
    }
    const cron = cronOfWords(model.schedule)
    const ask = wanted(model)
    const preview =
      ask !== null && model.preview?.key === previewKey(ask.cron, ask.zone) ? model.preview : null
    const zoneBad = model.zone.trim() !== "" && !zoneKnown(model.zone.trim())
    return h.form
      .class("panel jobform")
      .attr("aria-label", "Add a job")
      .attr("novalidate", "")
      .on("submit", JobFormMessage.SubmittedForm(), { preventDefault: true })
      .children(
        h.div.class("jobform-grid").children(
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("name")).children("Name"),
            h.input
              .id(h.id("name"))
              .class("field")
              .attr("autocomplete", "off")
              .attr("placeholder", "Morning brief")
              .value(model.name)
              .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "name", value })),
          ),
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("schedule")).children("When"),
            h.input
              .id(h.id("schedule"))
              .class("field mono")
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
              .class("jobform-preview", (cron === null || preview?.reason) && "jobform-preview-bad")
              .attr("role", "status")
              .children(
                cron === null
                  ? "Try “every 15 minutes”, “fridays at 4pm”, or five cron fields."
                  : [
                      h.span.class("mono").children(cron),
                      h.span.class("sep").attr("aria-hidden", "true").children("·"),
                      describeCron(cron),
                      ask === null
                        ? ", once the time zone is one this browser knows"
                        : preview === null
                          ? ", asking parley…"
                          : preview.reason !== null
                            ? `: ${preview.reason}`
                            : preview.times[0] === undefined
                              ? ", never fires"
                              : `, next ${clockIn(preview.times[0], ask.zone)}`,
                    ],
              ),
          ),
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("zone")).children("Time zone"),
            h.input
              .id(h.id("zone"))
              .class("field mono")
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "America/Los_Angeles")
              .attr("aria-invalid", zoneBad || model.zone.trim() === "" ? "true" : undefined)
              .value(model.zone)
              .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "zone", value })),
          ),
        ),
        h.div.class("fieldset").children(
          h.label.class("field-label").attr("for", h.id("message")).children("Tell the bot"),
          h.textarea
            .id(h.id("message"))
            .class("field")
            .attr("rows", "2")
            .attr("placeholder", "Read my inboxes and send me a brief in Week of.")
            .value(model.message)
            .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "message", value })),
        ),
        h.label.class("check").children(
          h.input
            .attr("type", "checkbox")
            .class("check-box")
            .checked(model.watch)
            .on("change", ({ checked }) => JobFormMessage.ToggledWatch({ on: checked })),
          h.span.children(
            "A watch: run a command first, and tell the bot only when it prints something",
          ),
        ),
        model.watch &&
          h.div.class("fieldset").children(
            h.label
              .class("field-label")
              .attr("for", h.id("command"))
              .children("Command, in the bot's folder"),
            h.input
              .id(h.id("command"))
              .class("field mono")
              .attr("autocomplete", "off")
              .attr("placeholder", "bin/invoices --new --since 1h")
              .value(model.command)
              .on("input", ({ value }) => JobFormMessage.UpdatedField({ field: "command", value })),
          ),
        model.error !== null && h.p.class("text-error").attr("role", "alert").children(model.error),
        h.div.class("form-actions").children(
          h.button
            .class("button button-primary")
            .attr("type", "submit")
            .disabled(!ready(model) || model.saving)
            .children(model.saving ? "Adding…" : "Add job"),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", JobFormMessage.ClickedCancel())
            .children("Cancel"),
        ),
      )
  },
})
