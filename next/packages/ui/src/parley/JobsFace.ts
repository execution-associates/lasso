import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { clockIn, Job, JobAnswer, JobsAnswer, PreviewAnswer } from "../domain/parley.ts"
import {
  browserZone,
  checkJob,
  cronOf,
  describeCron,
  emptySchedule,
  type JobDraft,
  scheduleKinds,
  zoneKnown,
} from "../domain/schedule.ts"

const Kind = Schema.Literals(["minutes", "hours", "daily", "weekdays", "cron"])
const TextField = Schema.Literals(["name", "message", "every", "at", "cron", "zone"])

export const JobsFaceMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededListJobs: { jobs: Schema.Array(Job) },
  FailedListJobs: { reason: Schema.String },
  ClickedNew: {},
  ClickedCancel: {},
  UpdatedText: { field: TextField, value: Schema.String },
  PickedKind: { kind: Kind },
  SucceededPreviewSchedule: { key: Schema.String, times: Schema.Array(Schema.String) },
  FailedPreviewSchedule: { key: Schema.String, reason: Schema.String },
  SubmittedJob: {},
  SucceededCreateJob: { job: Job },
  FailedCreateJob: { reason: Schema.String },
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRun: { id: Schema.String },
  ClickedDelete: { id: Schema.String },
  ClickedKeep: {},
  ClickedConfirmDelete: { id: Schema.String },
  SucceededChangeJob: { job: Job },
  SucceededRunJob: { job: Job },
  SucceededDeleteJob: { id: Schema.String },
  FailedJob: { reason: Schema.String },
})

const decodeJobs = Schema.decodeUnknownSync(JobsAnswer)
const decodeJob = Schema.decodeUnknownSync(JobAnswer)
const decodePreview = Schema.decodeUnknownSync(PreviewAnswer)

const nonsense = "parley's answer made no sense"

export const ListJobs = Command.make("jobs/ListJobs", { args: { bot: Schema.String } }, ({ bot }) =>
  Effect.promise(async () => {
    const answer = await request("GET", `/api/parley/bots/${encodeURIComponent(bot)}/jobs`)
    if (!answer.ok) return JobsFaceMessage.FailedListJobs({ reason: answer.reason })
    try {
      return JobsFaceMessage.SucceededListJobs(decodeJobs(answer.body))
    } catch {
      return JobsFaceMessage.FailedListJobs({ reason: nonsense })
    }
  }),
)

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
      if (!answer.ok) return JobsFaceMessage.FailedPreviewSchedule({ key, reason: answer.reason })
      try {
        return JobsFaceMessage.SucceededPreviewSchedule({
          key,
          times: decodePreview(answer.body).times,
        })
      } catch {
        return JobsFaceMessage.FailedPreviewSchedule({ key, reason: nonsense })
      }
    }),
)

export const CreateJob = Command.make(
  "jobs/CreateJob",
  {
    args: {
      bot: Schema.String,
      name: Schema.String,
      message: Schema.String,
      cron: Schema.String,
      time_zone: Schema.String,
    },
  },
  ({ bot, ...job }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/parley/bots/${encodeURIComponent(bot)}/jobs`, job)
      if (!answer.ok) return JobsFaceMessage.FailedCreateJob({ reason: answer.reason })
      try {
        return JobsFaceMessage.SucceededCreateJob(decodeJob(answer.body))
      } catch {
        return JobsFaceMessage.FailedCreateJob({ reason: nonsense })
      }
    }),
)

export const SetJobEnabled = Command.make(
  "jobs/SetJobEnabled",
  { args: { id: Schema.String, enabled: Schema.Boolean } },
  ({ id, enabled }) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", `/api/parley/jobs/${encodeURIComponent(id)}`, {
        enabled,
      })
      if (!answer.ok) return JobsFaceMessage.FailedJob({ reason: answer.reason })
      try {
        return JobsFaceMessage.SucceededChangeJob(decodeJob(answer.body))
      } catch {
        return JobsFaceMessage.FailedJob({ reason: nonsense })
      }
    }),
)

/** Fires a job now, whatever its schedule says. */
export const RunJob = Command.make("jobs/RunJob", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const answer = await request("POST", `/api/parley/jobs/${encodeURIComponent(id)}/run`)
    if (!answer.ok) return JobsFaceMessage.FailedJob({ reason: answer.reason })
    try {
      return JobsFaceMessage.SucceededRunJob(decodeJob(answer.body))
    } catch {
      return JobsFaceMessage.FailedJob({ reason: nonsense })
    }
  }),
)

export const DeleteJob = Command.make("jobs/DeleteJob", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const answer = await request("DELETE", `/api/parley/jobs/${encodeURIComponent(id)}`)
    return answer.ok
      ? JobsFaceMessage.SucceededDeleteJob({ id })
      : JobsFaceMessage.FailedJob({ reason: answer.reason })
  }),
)

/** How often the list is read again: a job's next run moves as it fires. */
export const jobsEvery = "30 seconds"

const previewKey = (cron: string, zone: string) => `${cron}\n${zone}`

const JobsFaceProps = Schema.Struct({ bot: Schema.String })

const JobsFaceModel = Schema.Struct({
  /** Null until parley has listed them. */
  jobs: Schema.NullOr(Schema.Array(Job)),
  error: Schema.NullOr(Schema.String),
  /** One line about what just happened, such as a job handed to the bot. */
  notice: Schema.NullOr(Schema.String),
  /** Whether the form for a new job is open. */
  open: Schema.Boolean,
  name: Schema.String,
  message: Schema.String,
  kind: Kind,
  every: Schema.String,
  at: Schema.String,
  cron: Schema.String,
  /** The IANA zone the schedule's clock is read in. Required. */
  zone: Schema.String,
  /** The next fire times parley gave for one schedule and zone, or why it gave none. */
  preview: Schema.NullOr(
    Schema.Struct({
      key: Schema.String,
      times: Schema.Array(Schema.String),
      reason: Schema.NullOr(Schema.String),
    }),
  ),
  saving: Schema.Boolean,
  /** The field that stopped a save, and why. */
  wrong: Schema.NullOr(Schema.Struct({ field: Schema.String, reason: Schema.String })),
  /** The job whose deleting waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
})
type JobsFaceModel = typeof JobsFaceModel.Type

const draftOf = (model: JobsFaceModel): JobDraft => ({
  name: model.name,
  message: model.message,
  schedule: { kind: model.kind, every: model.every, at: model.at, cron: model.cron },
  zone: model.zone,
})

/** The schedule and zone to preview, when both make sense so far. */
const previewOf = (model: JobsFaceModel): { cron: string; zone: string } | null => {
  const built = cronOf(draftOf(model).schedule)
  const zone = model.zone.trim()
  return built.ok && zoneKnown(zone) ? { cron: built.cron, zone } : null
}

const upsert = (jobs: ReadonlyArray<Job> | null, job: Job): ReadonlyArray<Job> =>
  jobs === null
    ? [job]
    : jobs.some((one) => one.id === job.id)
      ? jobs.map((one) => (one.id === job.id ? job : one))
      : [...jobs, job]

/**
 * A bot's jobs: prompts it is handed on a schedule. Each row says when it
 * next fires on the job's own clock, and the form shows the next five fire
 * times before anything is saved.
 */
export const JobsFace = Html.component({
  name: "JobsFace",
  props: JobsFaceProps,
  model: JobsFaceModel,
  message: JobsFaceMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      jobs: null,
      error: null,
      notice: null,
      open: false,
      name: "",
      message: "",
      ...emptySchedule,
      zone: browserZone(),
      preview: null,
      saving: false,
      wrong: null,
      deleting: null,
    }).run(ListJobs.make({ bot: $.props.bot })),
  update: {
    Ticked: ($) => $.run(ListJobs.make({ bot: $.props.bot })),
    SucceededListJobs: ($, { jobs }) => $.evolve({ jobs, error: null }),
    FailedListJobs: ($, { reason }) => $.evolve({ error: reason }),
    ClickedNew: ($) => {
      const opened = $.evolve({ open: true, notice: null, wrong: null })
      const preview = previewOf($.model)
      return preview ? opened.run(PreviewSchedule.make(preview)) : opened
    },
    ClickedCancel: ($) => $.evolve({ open: false, wrong: null }),
    UpdatedText: ($, { field, value }) => {
      const next = { ...$.model, [field]: value }
      const typed = $.set({
        ...next,
        wrong:
          $.model.wrong?.field === field ||
          ($.model.wrong?.field === "schedule" && field !== "name" && field !== "message")
            ? null
            : $.model.wrong,
      })
      const before = previewOf($.model)
      const preview = previewOf(next)
      // Only a change to when it fires is worth asking parley again.
      return preview && (before?.cron !== preview.cron || before.zone !== preview.zone)
        ? typed.run(PreviewSchedule.make(preview))
        : typed
    },
    PickedKind: ($, { kind }) => {
      const next = { ...$.model, kind }
      const picked = $.evolve({
        kind,
        wrong: (wrong) => (wrong?.field === "schedule" ? null : wrong),
      })
      const preview = previewOf(next)
      return preview ? picked.run(PreviewSchedule.make(preview)) : picked
    },
    SucceededPreviewSchedule: ($, { key, times }) =>
      $.evolve({ preview: { key, times, reason: null } }),
    FailedPreviewSchedule: ($, { key, reason }) =>
      $.evolve({ preview: { key, times: [], reason } }),
    SubmittedJob: ($) => {
      if ($.model.saving) return $.model
      const checked = checkJob(draftOf($.model))
      return checked.ok
        ? $.evolve({ saving: true, wrong: null }).run(
            CreateJob.make({ bot: $.props.bot, ...checked.job }),
          )
        : $.evolve({ wrong: { field: checked.field, reason: checked.reason } })
    },
    SucceededCreateJob: ($, { job }) =>
      $.evolve({
        saving: false,
        open: false,
        name: "",
        message: "",
        preview: null,
        jobs: (jobs) => upsert(jobs, job),
        notice: `${job.name} is scheduled.`,
      }),
    FailedCreateJob: ($, { reason }) => $.evolve({ saving: false, wrong: { field: "", reason } }),
    ToggledEnabled: ($, { id, enabled }) =>
      $.evolve({ error: null, notice: null }).run(SetJobEnabled.make({ id, enabled })),
    ClickedRun: ($, { id }) => $.evolve({ error: null, notice: null }).run(RunJob.make({ id })),
    ClickedDelete: ($, { id }) => $.evolve({ deleting: id }),
    ClickedKeep: ($) => $.evolve({ deleting: null }),
    ClickedConfirmDelete: ($, { id }) =>
      $.evolve({ deleting: null, error: null, notice: null }).run(DeleteJob.make({ id })),
    SucceededChangeJob: ($, { job }) => $.evolve({ jobs: (jobs) => upsert(jobs, job) }),
    SucceededRunJob: ($, { job }) =>
      $.evolve({
        jobs: (jobs) => upsert(jobs, job),
        notice:
          job.last_status === "dropped_offline"
            ? `${job.name} was not handed over: the bot's channel is away.`
            : `${job.name} was handed to the bot.`,
      }),
    SucceededDeleteJob: ($, { id }) =>
      $.evolve({ jobs: (jobs) => (jobs === null ? null : jobs.filter((one) => one.id !== id)) }),
    FailedJob: ($, { reason }) => $.evolve({ error: reason }),
  },
  subscriptions: () => [
    Subscription.make("refresh", jobsEvery, (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => JobsFaceMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { bot } = h.props
    const jobs = model.jobs
    const built = cronOf(draftOf(model).schedule)
    const wanted = previewOf(model)
    const preview =
      wanted !== null && model.preview?.key === previewKey(wanted.cron, wanted.zone)
        ? model.preview
        : null
    const text = (
      field: typeof TextField.Type,
      label: string,
      options: {
        readonly placeholder?: string
        readonly hint?: string
        readonly mono?: boolean
        readonly wrongWhen?: string
      } = {},
    ) =>
      h.div.class("field").children(
        h.label.class("field-label").attr("for", h.id(field)).children(label),
        h.input
          .class(options.mono ? "field-input field-mono" : "field-input")
          .id(h.id(field))
          .attr("name", field)
          .attr("autocomplete", "off")
          .attr("autocapitalize", "none")
          .attr("spellcheck", "false")
          .attr("placeholder", options.placeholder)
          .attr(
            "aria-invalid",
            model.wrong?.field === (options.wrongWhen ?? field) ? "true" : undefined,
          )
          .attr("aria-describedby", options.hint === undefined ? undefined : h.id(`${field}-hint`))
          .value(model[field])
          .on("input", ({ value }) => JobsFaceMessage.UpdatedText({ field, value })),
        options.hint !== undefined &&
          h.span
            .class("field-hint")
            .id(h.id(`${field}-hint`))
            .children(options.hint),
      )
    const row = (job: Job) =>
      h.li
        .key(job.id)
        .class(job.enabled ? "job" : "job job-paused")
        .children(
          h.div
            .class("job-what")
            .children(
              h.span.class("job-name").children(job.name),
              h.span.class("job-when").children(`${describeCron(job.cron)} · ${job.time_zone}`),
              h.span
                .class("job-next")
                .children(
                  !job.enabled
                    ? "Paused"
                    : job.next_run === undefined
                      ? "No next run"
                      : `Next ${clockIn(job.next_run, job.time_zone)}`,
                  job.last_status === "dropped_offline" && " · last run dropped: the bot was away",
                  job.last_status === "missed" && " · last run missed",
                ),
            ),
          model.deleting === job.id
            ? h.div.class("job-actions").children(
                h.span.class("bot-confirm").children(`Delete ${job.name}?`),
                h.button
                  .class("action action-danger")
                  .on("click", JobsFaceMessage.ClickedConfirmDelete({ id: job.id }))
                  .children("Delete"),
                h.button
                  .class("action")
                  .on("click", JobsFaceMessage.ClickedKeep())
                  .children("Keep"),
              )
            : h.div.class("job-actions").children(
                h.label.class("field-check job-enabled").children(
                  h.input
                    .attr("type", "checkbox")
                    .attr("aria-label", `${job.name} is on`)
                    .checked(job.enabled)
                    .on("change", ({ checked }) =>
                      JobsFaceMessage.ToggledEnabled({ id: job.id, enabled: checked }),
                    ),
                  "On",
                ),
                h.button
                  .class("action")
                  .attr("aria-label", `Run ${job.name} now`)
                  .on("click", JobsFaceMessage.ClickedRun({ id: job.id }))
                  .children("Run now"),
                h.button
                  .class("action action-quiet")
                  .attr("aria-label", `Delete ${job.name}`)
                  .on("click", JobsFaceMessage.ClickedDelete({ id: job.id }))
                  .children("Delete…"),
              ),
        )
    return h.div.class("page jobs").children(
      h.header
        .class("page-head")
        .children(
          h.h3.class("page-title").children(jobs === null ? "Jobs" : `Jobs · ${jobs.length}`),
          !model.open &&
            h.button
              .class("action action-primary")
              .on("click", JobsFaceMessage.ClickedNew())
              .children("New job"),
        ),
      model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
      model.notice !== null &&
        h.p.class("now-notice").attr("role", "status").children(model.notice),
      model.open &&
        h.section.class("panel").children(
          h.h4.class("panel-title").children("New job"),
          h.form
            .class("form")
            .attr("novalidate", "")
            .attr("aria-label", "New job")
            .on("submit", JobsFaceMessage.SubmittedJob(), { preventDefault: true })
            .children(
              text("name", "Name", { placeholder: "morning-brief" }),
              h.div.class("field").children(
                h.label.class("field-label").attr("for", h.id("kind")).children("Schedule"),
                h.select
                  .class("field-input")
                  .id(h.id("kind"))
                  .attr("name", "kind")
                  .value(model.kind)
                  .on("change", ({ value }) =>
                    JobsFaceMessage.PickedKind({ kind: value as typeof Kind.Type }),
                  )
                  .children(
                    scheduleKinds.map((one) =>
                      h.option.key(one.kind).attr("value", one.kind).children(one.label),
                    ),
                  ),
              ),
              h.div.class("field field-wide").children(
                h.label.class("field-label").attr("for", h.id("message")).children("Prompt"),
                h.textarea
                  .class("field-input")
                  .id(h.id("message"))
                  .attr("name", "message")
                  .attr("rows", "3")
                  .attr("placeholder", `What ${bot} is handed each time the job fires`)
                  .attr("aria-invalid", model.wrong?.field === "message" ? "true" : undefined)
                  .value(model.message)
                  .on("input", ({ value }) =>
                    JobsFaceMessage.UpdatedText({ field: "message", value }),
                  ),
              ),
              model.kind === "minutes" &&
                text("every", "Minutes apart", { placeholder: "15", wrongWhen: "schedule" }),
              model.kind === "hours" &&
                text("every", "Hours apart", { placeholder: "4", wrongWhen: "schedule" }),
              (model.kind === "daily" || model.kind === "weekdays") &&
                text("at", "At", {
                  placeholder: "08:30",
                  hint: "HH:MM on the job's own clock.",
                  wrongWhen: "schedule",
                }),
              model.kind === "cron" &&
                text("cron", "Cron", {
                  placeholder: "30 8 * * 1-5",
                  mono: true,
                  hint: "minute hour day-of-month month day-of-week",
                  wrongWhen: "schedule",
                }),
              text("zone", "Time zone", {
                placeholder: "America/Los_Angeles",
                hint: "Required: the clock the schedule is read on. An IANA name.",
              }),
              h.div
                .class("field field-wide job-preview")
                .attr("aria-live", "polite")
                .children(
                  h.span.class("field-label").children("Next runs"),
                  !built.ok
                    ? h.span.class("field-hint").children(built.reason)
                    : wanted === null
                      ? h.span
                          .class("field-hint")
                          .children("Name a time zone to see when it fires.")
                      : preview === null
                        ? h.span.class("field-hint").children("Asking parley…")
                        : preview.reason !== null
                          ? h.span.class("field-hint job-preview-error").children(preview.reason)
                          : h.ol
                              .class("job-times")
                              .attr("aria-label", "The next five runs")
                              .children(
                                preview.times.map((time) =>
                                  h.li.key(time).children(clockIn(time, wanted.zone)),
                                ),
                              ),
                  built.ok && h.span.class("field-hint field-mono").children(built.cron),
                ),
              model.wrong !== null &&
                h.p.class("form-error").attr("role", "alert").children(model.wrong.reason),
              h.div.class("form-actions").children(
                h.button
                  .class("action action-primary")
                  .attr("type", "submit")
                  // No zone, no job: there is nothing to send until one is named.
                  .disabled(model.saving || model.zone.trim() === "")
                  .children(model.saving ? "Saving…" : "Create job"),
                h.button
                  .class("action")
                  .attr("type", "button")
                  .on("click", JobsFaceMessage.ClickedCancel())
                  .children("Cancel"),
              ),
            ),
        ),
      jobs !== null &&
        jobs.length === 0 &&
        !model.open &&
        h.p
          .class("page-note")
          .children(
            `No jobs yet. A job hands ${bot} a prompt on a schedule, on the clock of the zone you name.`,
          ),
      jobs !== null &&
        jobs.length > 0 &&
        h.ul.class("jobs-list").attr("aria-label", "Jobs").children(jobs.map(row)),
    )
  },
})
