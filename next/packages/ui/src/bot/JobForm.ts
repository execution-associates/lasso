import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { clockIn, PreviewAnswer } from "../domain/chat.ts"
import { browserZone, zoneKnown } from "../domain/schedule.ts"
import { cronOfWords, describeCron } from "../domain/time.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"

/** A job as chat lists it, with the command a watch runs when chat keeps one. */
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
  /** Chat has the job. */
  Created: { job: JobRow },
})

const nonsense = "lasso's answer made no sense"
const decodePreview = Schema.decodeUnknownSync(PreviewAnswer)
const decodeJob = Schema.decodeUnknownSync(Schema.Struct({ job: JobRow }))

export const previewKey = (cron: string, zone: string) => `${cron}\n${zone}`

/** Asks chat when a schedule would next fire, before anything is saved. */
export const PreviewSchedule = Command.make(
  "jobs/PreviewSchedule",
  { args: { cron: Schema.String, zone: Schema.String } },
  ({ cron, zone }) =>
    Effect.promise(async () => {
      const key = previewKey(cron, zone)
      const answer = await request("POST", "/api/chat/jobs/preview", {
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

/** Adds a job to the bot. A watch's command goes along; a chat that has no watches ignores it. */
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
        `/api/chat/bots/${encodeURIComponent(bot)}/jobs`,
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

/** The schedule and zone to ask chat about, when both make sense so far. */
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
          Button(h, { label: "Add a job", hook: "bg-plate" }).on(
            "click",
            JobFormMessage.ClickedOpen(),
          ),
        )
    }
    const cron = cronOfWords(model.schedule)
    const ask = wanted(model)
    const preview =
      ask !== null && model.preview?.key === previewKey(ask.cron, ask.zone) ? model.preview : null
    const zoneBad = model.zone.trim() !== "" && !zoneKnown(model.zone.trim())
    const bad = cron === null || (preview?.reason ?? null) !== null
    return Panel(
      h,
      { title: "Add a job", hook: "jobform-panel" },
      h.form
        .class("jobform flex flex-col gap-3")
        .attr("aria-label", "Add a job")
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
                            ? ", asking lasso…"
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
              label: model.saving ? "Adding…" : "Add job",
              pending: model.saving,
            }).disabled(!ready(model) || model.saving),
            Button(h, { kind: "quiet", label: "Cancel" }).on(
              "click",
              JobFormMessage.ClickedCancel(),
            ),
          ),
        ),
    )
  },
})
