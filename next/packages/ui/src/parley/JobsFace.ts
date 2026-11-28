import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { JobForm, JobRow } from "../bot/JobForm.ts"
import { clockIn } from "../domain/parley.ts"
import { agoLong, describeCron } from "../domain/time.ts"

export const JobsFaceMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededListJobs: { jobs: Schema.Array(JobRow) },
  FailedListJobs: { reason: Schema.String },
  ToggledEnabled: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRun: { id: Schema.String },
  ClickedDelete: { id: Schema.String },
  ClickedKeep: {},
  ClickedConfirmDelete: { id: Schema.String },
  SucceededChangeJob: { job: JobRow },
  SucceededRunJob: { job: JobRow },
  SucceededDeleteJob: { id: Schema.String },
  FailedJob: { reason: Schema.String },
  CreatedJobForm: { job: JobRow },
})

export const JobsFaceEvents = UiSchema.TaggedEnum({
  /** A line for the shell's notice: a job added, handed over or deleted. */
  Noticed: { text: Schema.String },
})

const decodeJobs = Schema.decodeUnknownSync(Schema.Struct({ jobs: Schema.Array(JobRow) }))
const decodeJob = Schema.decodeUnknownSync(Schema.Struct({ job: JobRow }))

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

const JobsFaceProps = Schema.Struct({
  bot: Schema.String,
  /** Whether the bot runs: a stopped bot's jobs do not fire. */
  running: Schema.Boolean,
  now: Schema.Number,
})

const JobsFaceModel = Schema.Struct({
  /** Null until parley has listed them. */
  jobs: Schema.NullOr(Schema.Array(JobRow)),
  error: Schema.NullOr(Schema.String),
  /** The job whose deleting waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
})

const upsert = (jobs: ReadonlyArray<JobRow> | null, job: JobRow): ReadonlyArray<JobRow> =>
  jobs === null
    ? [job]
    : jobs.some((one) => one.id === job.id)
      ? jobs.map((one) => (one.id === job.id ? job : one))
      : [...jobs, job]

const failedStatus = (status: string | undefined) =>
  status !== undefined && (status.startsWith("failed") || status === "error")

/** A job's last result, in words. */
const resultOf = (status: string | undefined): string => {
  switch (status) {
    case undefined:
      return "Never run"
    case "dropped_offline":
      return "Dropped: the bot was away"
    case "missed":
      return "Missed"
    case "delivered":
      return "Handed over"
    default:
      return status
  }
}

/**
 * A bot's jobs: prompts and watches it is handed on a schedule. Each row
 * says when it runs in words, when it next fires on its own clock, and how
 * its last run went; the form under them adds one.
 */
export const JobsFace = Html.component({
  name: "JobsFace",
  props: JobsFaceProps,
  model: JobsFaceModel,
  message: JobsFaceMessage,
  events: JobsFaceEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ jobs: null, error: null, deleting: null }).run(ListJobs.make({ bot: $.props.bot })),
  update: {
    Ticked: ($) => $.run(ListJobs.make({ bot: $.props.bot })),
    SucceededListJobs: ($, { jobs }) => $.evolve({ jobs, error: null }),
    FailedListJobs: ($, { reason }) => $.evolve({ error: reason }),
    ToggledEnabled: ($, { id, enabled }) =>
      $.evolve({ error: null }).run(SetJobEnabled.make({ id, enabled })),
    ClickedRun: ($, { id }) => $.evolve({ error: null }).run(RunJob.make({ id })),
    ClickedDelete: ($, { id }) => $.evolve({ deleting: id }),
    ClickedKeep: ($) => $.evolve({ deleting: null }),
    ClickedConfirmDelete: ($, { id }) =>
      $.evolve({ deleting: null, error: null }).run(DeleteJob.make({ id })),
    SucceededChangeJob: ($, { job }) => $.evolve({ jobs: (jobs) => upsert(jobs, job) }),
    SucceededRunJob: ($, { job }) =>
      $.evolve({ jobs: (jobs) => upsert(jobs, job) }).emit(
        JobsFaceEvents.Noticed({
          text:
            job.last_status === "dropped_offline"
              ? `${job.name} was not handed over: ${$.props.bot}'s channel is away.`
              : `${job.name} was handed to ${$.props.bot}.`,
        }),
      ),
    SucceededDeleteJob: ($, { id }) => {
      const gone = $.model.jobs?.find((one) => one.id === id)
      return $.evolve({
        jobs: (jobs) => (jobs === null ? null : jobs.filter((one) => one.id !== id)),
      }).emit(JobsFaceEvents.Noticed({ text: `Deleted job ${gone?.name ?? id}.` }))
    },
    FailedJob: ($, { reason }) => $.evolve({ error: reason }),
    CreatedJobForm: ($, { job }) =>
      $.evolve({ jobs: (jobs) => upsert(jobs, job) }).emit(
        JobsFaceEvents.Noticed({ text: `Added job ${job.name}.` }),
      ),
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
    const { bot, running, now } = h.props
    const jobs = model.jobs
    const row = (job: JobRow) => {
      const failed = failedStatus(job.last_status)
      const watch = job.command !== undefined && job.command !== ""
      return h.tr
        .key(job.id)
        .class(!job.enabled && "row-off")
        .children(
          h.td.children(
            h.label.class("switch switch-bare").children(
              h.input
                .attr("type", "checkbox")
                .attr("role", "switch")
                .attr("aria-label", `${job.name} on`)
                .class("switch-input")
                .checked(job.enabled)
                .on("change", ({ checked }) =>
                  JobsFaceMessage.ToggledEnabled({ id: job.id, enabled: checked }),
                ),
              h.span.class("switch-track").attr("aria-hidden", "true"),
            ),
          ),
          h.td.children(
            h.div
              .class("job-name")
              .children(job.name, watch && h.span.class("tag").children("Watch")),
            h.div
              .class("job-message")
              .children(watch ? h.span.class("mono").children(job.command ?? "") : job.message),
          ),
          h.td.children(
            h.div.children(describeCron(job.cron)),
            h.div.class("mono muted small").children(`${job.cron} · ${job.time_zone}`),
          ),
          h.td
            .class("nowrap")
            .children(
              !job.enabled
                ? h.span.class("muted").children("Off")
                : !running
                  ? h.span.class("muted").children("Bot stopped")
                  : job.next_run === undefined
                    ? h.span.class("muted").children("No next run")
                    : clockIn(job.next_run, job.time_zone),
            ),
          h.td.children(
            h.div.class("job-result", failed && "text-error").children(
              resultOf(job.last_status),
              failed &&
                h.button
                  .class("link-button job-retry")
                  .attr("type", "button")
                  .disabled(!running)
                  .on("click", JobsFaceMessage.ClickedRun({ id: job.id }))
                  .children("Retry"),
            ),
            job.last_run !== undefined &&
              h.div.class("muted small").children(agoLong(now, Date.parse(job.last_run))),
          ),
          h.td.class("cell-action").children(
            model.deleting === job.id
              ? h.span.class("inline-confirm").children(
                  `Delete ${job.name}?`,
                  h.button
                    .class("button button-small button-primary")
                    .attr("type", "button")
                    .on("click", JobsFaceMessage.ClickedConfirmDelete({ id: job.id }))
                    .children("Delete"),
                  h.button
                    .class("button button-small button-quiet")
                    .attr("type", "button")
                    .on("click", JobsFaceMessage.ClickedKeep())
                    .children("Keep"),
                )
              : [
                  h.button
                    .class("button button-small button-quiet job-run")
                    .attr("type", "button")
                    .attr("aria-label", `Run ${job.name} now`)
                    .disabled(!running || job.last_status === "running")
                    .on("click", JobsFaceMessage.ClickedRun({ id: job.id }))
                    .children(job.last_status === "running" ? "Running…" : "Run now"),
                  h.button
                    .class("link-button job-delete")
                    .attr("type", "button")
                    .attr("aria-label", `Delete ${job.name}`)
                    .on("click", JobsFaceMessage.ClickedDelete({ id: job.id }))
                    .children("Delete"),
                ],
          ),
        )
    }
    return h.div.class("jobs").children(
      h.div
        .class("list-head")
        .children(
          h.h2
            .class("list-title")
            .children(
              "Jobs",
              jobs !== null && h.span.class("list-count").children(String(jobs.length)),
            ),
        ),
      model.error !== null && h.p.class("text-error").attr("role", "alert").children(model.error),
      jobs === null
        ? h.p.class("empty").children("Reading the jobs…")
        : jobs.length === 0
          ? h.p
              .class("empty")
              .children(
                `No jobs yet. A job hands ${bot} a prompt on a schedule, on the clock of the zone you name.`,
              )
          : h.div.class("table-wrap").children(
              h.table
                .class("table jobs-table")
                .attr("aria-label", "Jobs")
                .children(
                  h.thead.children(
                    h.tr.children(
                      h.th
                        .attr("scope", "col")
                        .children(h.span.class("visually-hidden").children("On")),
                      h.th.attr("scope", "col").children("Job"),
                      h.th.attr("scope", "col").children("When"),
                      h.th.attr("scope", "col").children("Next run"),
                      h.th.attr("scope", "col").children("Last result"),
                      h.th
                        .attr("scope", "col")
                        .children(h.span.class("visually-hidden").children("Run")),
                    ),
                  ),
                  h.tbody.children(jobs.map(row)),
                ),
            ),
      JobForm(h, {
        key: bot,
        props: { bot },
        onEmit: { Created: ({ job }) => JobsFaceMessage.CreatedJobForm({ job }) },
      }),
    )
  },
})
