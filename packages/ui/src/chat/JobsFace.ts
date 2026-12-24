import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { JobForm, JobRow } from "../bot/JobForm.ts"
import { clockIn } from "../domain/chat.ts"
import { agoLong, describeCron } from "../domain/time.ts"
import { Badge, Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { cx } from "../ui/cx.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { SwitchBare } from "../ui/Switch.ts"
import { Table, type TableRow } from "../ui/Table.ts"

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
  ClickedEdit: { id: Schema.String },
  SavedJobForm: { job: JobRow },
  ClosedJobForm: {},
})

type JobsFaceMessage = typeof JobsFaceMessage.Type

export const JobsFaceEvents = UiSchema.TaggedEnum({
  /** A line for the shell's notice: a job added, handed over or deleted. */
  Noticed: { text: Schema.String },
})

const decodeJobs = Schema.decodeUnknownSync(Schema.Struct({ jobs: Schema.Array(JobRow) }))
const decodeJob = Schema.decodeUnknownSync(Schema.Struct({ job: JobRow }))

const nonsense = "throne's answer made no sense"

/** A bot's job in throne's Jobs API (bot-jobs). */
const jobPath = (bot: string, id: string) =>
  `/api/bot-jobs/${encodeURIComponent(bot)}/${encodeURIComponent(id)}`

export const ListJobs = Command.make("jobs/ListJobs", { args: { bot: Schema.String } }, ({ bot }) =>
  Effect.promise(async () => {
    const answer = await request("GET", `/api/bot-jobs/${encodeURIComponent(bot)}`)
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
  { args: { bot: Schema.String, id: Schema.String, enabled: Schema.Boolean } },
  ({ bot, id, enabled }) =>
    Effect.promise(async () => {
      const answer = await request("PATCH", jobPath(bot, id), { enabled })
      if (!answer.ok) return JobsFaceMessage.FailedJob({ reason: answer.reason })
      try {
        return JobsFaceMessage.SucceededChangeJob(decodeJob(answer.body))
      } catch {
        return JobsFaceMessage.FailedJob({ reason: nonsense })
      }
    }),
)

/** Fires a job now, whatever its schedule says. */
export const RunJob = Command.make(
  "jobs/RunJob",
  { args: { bot: Schema.String, id: Schema.String } },
  ({ bot, id }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `${jobPath(bot, id)}/run`)
      if (!answer.ok) return JobsFaceMessage.FailedJob({ reason: answer.reason })
      try {
        return JobsFaceMessage.SucceededRunJob(decodeJob(answer.body))
      } catch {
        return JobsFaceMessage.FailedJob({ reason: nonsense })
      }
    }),
)

export const DeleteJob = Command.make(
  "jobs/DeleteJob",
  { args: { bot: Schema.String, id: Schema.String } },
  ({ bot, id }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", jobPath(bot, id))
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
  /** Null until chat has listed them. */
  jobs: Schema.NullOr(Schema.Array(JobRow)),
  error: Schema.NullOr(Schema.String),
  /** The job whose deleting waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
  /** The job open in the editor. */
  editing: Schema.NullOr(Schema.String),
})

const upsert = (jobs: ReadonlyArray<JobRow> | null, job: JobRow): ReadonlyArray<JobRow> =>
  jobs === null
    ? [job]
    : jobs.some((one) => one.id === job.id)
      ? jobs.map((one) => (one.id === job.id ? job : one))
      : [...jobs, job]

const failedStatus = (status: string | undefined) =>
  status !== undefined && (status.startsWith("failed") || status === "timed_out")

/** A job's last result, in words. */
const resultOf = (status: string | undefined): string => {
  switch (status) {
    case undefined:
      return "Never run"
    case "dropped_offline":
      return "Dropped: the bot was away"
    case "queued":
      return "Handed over"
    case "running":
      return "Running"
    case "timed_out":
      return "Timed out"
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
    $.set({ jobs: null, error: null, deleting: null, editing: null }).run(
      ListJobs.make({ bot: $.props.bot }),
    ),
  update: {
    Ticked: ($) => $.run(ListJobs.make({ bot: $.props.bot })),
    SucceededListJobs: ($, { jobs }) => $.evolve({ jobs, error: null }),
    FailedListJobs: ($, { reason }) => $.evolve({ error: reason }),
    ToggledEnabled: ($, { id, enabled }) =>
      $.evolve({ error: null }).run(SetJobEnabled.make({ bot: $.props.bot, id, enabled })),
    ClickedRun: ($, { id }) => $.evolve({ error: null }).run(RunJob.make({ bot: $.props.bot, id })),
    ClickedDelete: ($, { id }) => $.evolve({ deleting: id }),
    ClickedKeep: ($) => $.evolve({ deleting: null }),
    ClickedConfirmDelete: ($, { id }) =>
      $.evolve({ deleting: null, error: null }).run(DeleteJob.make({ bot: $.props.bot, id })),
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
    ClickedEdit: ($, { id }) => $.evolve({ editing: id, deleting: null, error: null }),
    SavedJobForm: ($, { job }) =>
      $.evolve({ editing: null, jobs: (jobs) => upsert(jobs, job) }).emit(
        JobsFaceEvents.Noticed({ text: `Saved job ${job.name}.` }),
      ),
    ClosedJobForm: ($) => $.evolve({ editing: null }),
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
    const editingJob = jobs?.find((one) => one.id === model.editing)
    const sep = () => h.span.class("sep mx-2").attr("aria-hidden", "true").children("·")
    const row = (job: JobRow): TableRow<JobsFaceMessage> => {
      const failed = failedStatus(job.last_status)
      const watch = job.command !== undefined && job.command !== ""
      const once = job.once_at !== undefined
      const next = job.done
        ? h.span.class("job-done text-muted").children("Done")
        : !job.enabled
          ? h.span.class("text-muted").children("Off")
          : !running
            ? h.span.class("text-muted").children("Bot stopped")
            : job.next_run === undefined
              ? h.span.class("text-muted").children("No next run")
              : h.span.children(`next ${clockIn(job.next_run, job.time_zone)}`)
      const result = () =>
        h.div.class("job-result flex flex-wrap items-center gap-2", failed && "text-bad").children(
          resultOf(job.last_status),
          failed &&
            Button(h, { kind: "link", label: "Retry", hook: "job-retry" })
              .disabled(!running)
              .on("click", JobsFaceMessage.ClickedRun({ id: job.id })),
        )
      const ran = () =>
        job.last_run !== undefined &&
        h.span.class("text-12 text-muted").children(agoLong(now, Date.parse(job.last_run)))
      return {
        key: job.id,
        hook: cx(!job.enabled && "row-off"),
        muted: !job.enabled,
        cells: [
          SwitchBare(h, {
            on: job.enabled,
            label: `${job.name} on`,
            message: JobsFaceMessage.ToggledEnabled({ id: job.id, enabled: !job.enabled }),
          }),
          h.div.class("flex min-w-0 flex-col gap-1").children(
            h.div
              .class(
                "job-name flex items-center gap-2 font-medium",
                job.enabled ? "text-strong" : "text-muted",
              )
              .children(job.name, watch && Tag(h, "Watch"), once && Tag(h, "Once")),
            h.div
              .class("job-message max-w-prose text-12 text-muted")
              .children(
                watch ? h.span.class("font-mono").children(job.command ?? "") : job.message,
              ),
            h.div
              .class("job-when text-12 text-ink")
              .children(
                once
                  ? `Once, ${clockIn(job.once_at ?? "", job.time_zone)}`
                  : [
                      describeCron(job.cron),
                      sep(),
                      h.span.class("font-mono whitespace-nowrap text-muted").children(job.cron),
                    ],
                sep(),
                h.span.class("font-mono whitespace-nowrap text-muted").children(job.time_zone),
                sep(),
                next,
              ),
            // The Last result column, where the panel is too narrow for it.
            h.div
              .class("hidden flex-col gap-1 text-12 @max-narrow/panel:flex")
              .children(result(), ran()),
          ),
          h.div.class("flex flex-col gap-1").children(result(), ran()),
          model.deleting === job.id
            ? h.span
                .class("inline-confirm flex flex-wrap items-center justify-end gap-2")
                .children(
                  h.span.class("text-13 text-ink").children(`Delete ${job.name}?`),
                  Button(h, { kind: "primary", label: "Delete" }).on(
                    "click",
                    JobsFaceMessage.ClickedConfirmDelete({ id: job.id }),
                  ),
                  Button(h, { kind: "quiet", label: "Keep" }).on(
                    "click",
                    JobsFaceMessage.ClickedKeep(),
                  ),
                )
            : h.span
                .class("cell-action flex flex-wrap items-center justify-end gap-x-3 gap-y-1")
                .children(
                  Button(h, {
                    label: job.last_status === "running" ? "Running…" : "Run now",
                    hook: "job-run",
                    ariaLabel: `Run ${job.name} now`,
                  })
                    .disabled(!running || job.last_status === "running")
                    .on("click", JobsFaceMessage.ClickedRun({ id: job.id })),
                  Button(h, {
                    kind: "link",
                    label: "Edit",
                    hook: "job-edit",
                    ariaLabel: `Edit ${job.name}`,
                  }).on("click", JobsFaceMessage.ClickedEdit({ id: job.id })),
                  Button(h, {
                    kind: "link",
                    label: "Delete",
                    hook: "job-delete",
                    ariaLabel: `Delete ${job.name}`,
                  }).on("click", JobsFaceMessage.ClickedDelete({ id: job.id })),
                ),
        ],
      }
    }
    return PanelStack(
      h,
      Panel(
        h,
        {
          title: h.span
            .class("flex items-center gap-2")
            .children(
              h.span.children("Jobs"),
              jobs !== null && Badge(h, String(jobs.length), "neutral", "list-count"),
            ),
          label: "Jobs",
          hook: "jobs",
        },
        model.error !== null &&
          h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
        jobs === null
          ? Skeleton(h, { label: "Loading the jobs…", rows: 2 })
          : jobs.length === 0
            ? h.p
                .class("empty text-13 text-muted")
                .children(
                  `No jobs yet. A job hands ${bot} a prompt on a schedule, on the clock of the zone you name.`,
                )
            : Table(h, {
                hook: "jobs-table",
                label: "Jobs",
                columns: [
                  { label: "On", hidden: true },
                  { label: "Job", wrap: true },
                  { label: "Last result", narrow: false },
                  { label: "Run", hidden: true, num: true },
                ],
                rows: jobs.map(row),
              }),
      ),
      editingJob !== undefined
        ? JobForm(h, {
            key: `edit:${editingJob.id}`,
            props: { bot, job: editingJob },
            onEmit: {
              Created: ({ job }) => JobsFaceMessage.CreatedJobForm({ job }),
              Saved: ({ job }) => JobsFaceMessage.SavedJobForm({ job }),
              Closed: () => JobsFaceMessage.ClosedJobForm(),
            },
          })
        : JobForm(h, {
            key: bot,
            props: { bot },
            onEmit: {
              Created: ({ job }) => JobsFaceMessage.CreatedJobForm({ job }),
              Saved: ({ job }) => JobsFaceMessage.SavedJobForm({ job }),
              Closed: () => JobsFaceMessage.ClosedJobForm(),
            },
          }),
    )
  },
})
