import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { agoLong, when } from "../domain/time.ts"
import { href, jobEditRoute, jobsRoute, type JobsTab } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Badge } from "../ui/Badge.ts"
import { ButtonLink } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SwitchBare } from "../ui/Switch.ts"
import { Table, type TableRow } from "../ui/Table.ts"
import {
  JobView,
  listJobs,
  listRuns,
  RunStatus,
  RunSummary,
  type Trigger,
  updateJob,
  updateTrigger,
} from "./client.ts"
import { bodyClass, Health, JobLink, pageClass, Problem, RunLine, RunState } from "./parts.ts"
import { kindLabels, leavesOf, specFrom, triggerLine } from "./spec.ts"

const Filter = Schema.Literals(["any", "running", "waiting", "failed", "succeeded"])
type Filter = typeof Filter.Type

export const JobsIndexMessage = UiSchema.TaggedEnum({
  Ticked: {},
  LoadedJobs: { jobs: Schema.Array(JobView) },
  LoadedRuns: { runs: Schema.Array(RunSummary) },
  Failed: { reason: Schema.String },
  ToggledJob: { name: Schema.String, enabled: Schema.Boolean },
  ToggledTrigger: { id: Schema.String, enabled: Schema.Boolean },
  Changed: {},
  PickedFilter: { filter: Filter },
})
type JobsIndexMessage = typeof JobsIndexMessage.Type

const LoadJobs = Command.make("jobs/LoadJobs", {}, () =>
  Effect.promise(async () => {
    const got = await listJobs()
    return got.ok
      ? JobsIndexMessage.LoadedJobs({ jobs: got.value.jobs })
      : JobsIndexMessage.Failed({ reason: got.reason })
  }),
)

const LoadRuns = Command.make("jobs/LoadRuns", { args: { filter: Filter } }, ({ filter }) =>
  Effect.promise(async () => {
    const got = await listRuns(
      filter === "any" ? { limit: 100 } : { status: filter as RunStatus, limit: 100 },
    )
    return got.ok
      ? JobsIndexMessage.LoadedRuns({ runs: got.value.runs })
      : JobsIndexMessage.Failed({ reason: got.reason })
  }),
)

const SetJob = Command.make(
  "jobs/SetJob",
  { args: { name: Schema.String, enabled: Schema.Boolean } },
  ({ name, enabled }) =>
    Effect.promise(async () => {
      const got = await updateJob(name, { enabled })
      return got.ok ? JobsIndexMessage.Changed() : JobsIndexMessage.Failed({ reason: got.reason })
    }),
)

const SetTrigger = Command.make(
  "jobs/SetTrigger",
  { args: { id: Schema.String, enabled: Schema.Boolean } },
  ({ id, enabled }) =>
    Effect.promise(async () => {
      const got = await updateTrigger(id, { enabled })
      return got.ok ? JobsIndexMessage.Changed() : JobsIndexMessage.Failed({ reason: got.reason })
    }),
)

const Tab = Schema.Literals(["jobs", "runs", "triggers"])

/** What a job runs, in a few words: its steps' kinds, or a bot's name. */
const runsAs = (job: JobView): string => {
  const leaves = leavesOf(specFrom(job.spec))
  const bot = leaves.find((one) => one.kind === "bot")
  const kinds = [...new Set(leaves.map((one) => one.kind))]
  if (kinds.length === 1 && bot) return `bot: ${String(bot.bot)}`
  if (kinds.length === 1) return kindLabels[kinds[0]!]
  return `${leaves.length} steps`
}

/**
 * Jobs: every job with what fires it and how its last runs went; every run,
 * newest first; and what fires in the next day, the webhooks and the events.
 */
export const JobsIndex = Html.component({
  name: "JobsIndex",
  props: Schema.Struct({ tab: Tab, now: Schema.Number }),
  model: Schema.Struct({
    jobs: Schema.NullOr(Schema.Array(JobView)),
    runs: Schema.NullOr(Schema.Array(RunSummary)),
    filter: Filter,
    error: Schema.NullOr(Schema.String),
  }),
  message: JobsIndexMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ jobs: null, runs: null, filter: "any", error: null })
      .run(LoadJobs.make())
      .run(LoadRuns.make({ filter: "any" })),
  update: {
    Ticked: ($) => $.run(LoadJobs.make()).run(LoadRuns.make({ filter: $.model.filter })),
    LoadedJobs: ($, { jobs }) => $.evolve({ jobs, error: null }),
    LoadedRuns: ($, { runs }) => $.evolve({ runs }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    ToggledJob: ($, { name, enabled }) =>
      $.evolve({
        jobs: (jobs) => jobs?.map((one) => (one.name === name ? { ...one, enabled } : one)) ?? null,
      }).run(SetJob.make({ name, enabled })),
    ToggledTrigger: ($, { id, enabled }) => $.run(SetTrigger.make({ id, enabled })),
    Changed: ($) => $.run(LoadJobs.make()),
    PickedFilter: ($, { filter }) =>
      $.evolve({ filter, runs: null }).run(LoadRuns.make({ filter })),
  },
  subscriptions: () => [
    Subscription.make("jobs-index", "3 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => JobsIndexMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { tab, now } = h.props
    const jobs = model.jobs
    const off = jobs?.filter((one) => !one.enabled).length ?? 0
    const tabs = Segmented(h, {
      label: "Jobs",
      hook: "jobs-tabs",
      items: (["jobs", "runs", "triggers"] as const).map((one: JobsTab) => ({
        label: one === "jobs" ? "Jobs" : one === "runs" ? "Runs" : "Triggers",
        on: tab === one,
        href: href(jobsRoute(one)),
      })),
    })

    const jobRow = (job: JobView): TableRow<JobsIndexMessage> => {
      const last = job.recent[0]
      return {
        key: job.id,
        hook: "job-row",
        muted: !job.enabled,
        cells: [
          SwitchBare(h, {
            on: job.enabled,
            label: `${job.name} on`,
            message: JobsIndexMessage.ToggledJob({ name: job.name, enabled: !job.enabled }),
          }),
          h.div
            .class("flex min-w-0 flex-col gap-1")
            .children(
              JobLink(h, job.name, job.enabled ? "" : "text-muted"),
              job.description !== "" &&
                h.span.class("max-w-prose text-12 text-muted").children(job.description),
            ),
          h.div.class("flex min-w-0 flex-col gap-1 text-12 text-ink").children(
            job.triggers.length === 0
              ? h.span.class("text-muted").children("By hand")
              : job.triggers.map((one) =>
                  h.span
                    .key(one.id)
                    .class("truncate-1", !one.enabled && "text-muted line-through")
                    .children(triggerLine(one)),
                ),
          ),
          h.span.class("text-12 text-muted").children(runsAs(job)),
          last === undefined
            ? h.span.class("text-12 text-muted").children("Never run")
            : h.div
                .class("flex flex-col gap-1")
                .children(
                  RunState(h, last.status),
                  h.span.class("text-12 text-muted").children(agoLong(now, last.started_at)),
                ),
          h.span
            .class("text-12 tabular", job.next_fire === null ? "text-muted" : "text-ink")
            .children(job.next_fire === null ? "—" : when(now, job.next_fire)),
          Health(h, job.recent),
        ],
      }
    }

    const jobsTab = () =>
      Panel(
        h,
        {
          title: h.span
            .class("flex items-center gap-2")
            .children(
              "Jobs",
              jobs !== null && Badge(h, String(jobs.length), "neutral", "list-count"),
            ),
          label: "Jobs",
          hook: "jobs-list",
          description: off > 0 ? `${off} off` : undefined,
        },
        jobs === null
          ? Skeleton(h, { label: "Loading the jobs…", rows: 3 })
          : jobs.length === 0
            ? h.div.class("jobs-empty flex flex-col items-start gap-3 py-2").children(
                h.p
                  .class("max-w-prose text-13 text-muted")
                  .children(
                    "No jobs yet. A job runs steps in order (a shell command, a message to a bot, an agent, an HTTP call) by hand, on a schedule, from a webhook or when something happens in lasso.",
                  ),
                ButtonLink(h, href(jobEditRoute()), {
                  kind: "primary",
                  label: "New job",
                  icon: "plus",
                }),
              )
            : Table(h, {
                hook: "jobs-table",
                label: "Jobs",
                stack: true,
                columns: [
                  { label: "On", hidden: true },
                  { label: "NAME", wrap: true },
                  { label: "TRIGGERS", wrap: true },
                  { label: "RUNS AS", narrow: false },
                  { label: "LAST" },
                  { label: "NEXT", narrow: false },
                  { label: "HEALTH", narrow: false },
                ],
                rows: jobs.map(jobRow),
              }),
      )

    const runsTab = () =>
      Panel(
        h,
        {
          title: "Runs",
          hook: "jobs-runs",
          flush: true,
          actions: [
            Segmented(h, {
              label: "Status",
              hook: "runs-filter",
              items: (["any", "running", "waiting", "failed", "succeeded"] as const).map((one) => ({
                label: one === "any" ? "Any" : one[0]!.toUpperCase() + one.slice(1),
                on: model.filter === one,
                message: JobsIndexMessage.PickedFilter({ filter: one }),
              })),
            }),
          ],
        },
        model.runs === null
          ? h.div.class("p-panel").children(Skeleton(h, { label: "Loading the runs…", rows: 4 }))
          : model.runs.length === 0
            ? h.p
                .class("p-panel text-13 text-muted")
                .children(model.filter === "any" ? "No runs yet." : "No runs like that.")
            : h.div
                .class("runs-list flex flex-col")
                .children(model.runs.map((run) => RunLine(h, run, now))),
      )

    const triggersTab = () => {
      const all = (jobs ?? []).flatMap((job) => job.triggers.map((trigger) => ({ job, trigger })))
      const soon = all
        .filter(
          ({ job, trigger }) =>
            trigger.kind === "schedule" &&
            job.enabled &&
            trigger.enabled &&
            trigger.next_fire !== null &&
            trigger.next_fire - now < 86400_000,
        )
        .sort((a, b) => (a.trigger.next_fire ?? 0) - (b.trigger.next_fire ?? 0))
      const later = all.filter(
        ({ trigger }) =>
          trigger.kind === "schedule" && !soon.some((one) => one.trigger === trigger),
      )
      const line = (job: JobView, trigger: Trigger, first: string, path?: string) =>
        h.div
          .key(trigger.id)
          .class(
            "trigger-line flex min-h-row items-center gap-3 border-b border-line px-panel py-2 last:border-b-0",
            !(trigger.enabled && job.enabled) && "text-muted",
          )
          .children(
            h.span.class("min-w-8 flex-none font-mono text-12 tabular text-ink").children(first),
            JobLink(h, job.name, "flex-none text-13"),
            h.span
              .class("min-w-0 flex-1 truncate-1 text-12 text-muted")
              .children(triggerLine(trigger)),
            path !== undefined &&
              h.code.class("truncate-1 font-mono text-12 text-muted max-md:hidden").children(path),
            trigger.last_fired !== null &&
              h.span
                .class("flex-none text-12 text-muted max-md:hidden")
                .children(`last ${agoLong(now, trigger.last_fired)}`),
            SwitchBare(h, {
              on: trigger.enabled,
              label: `${job.name}'s trigger on`,
              message: JobsIndexMessage.ToggledTrigger({
                id: trigger.id,
                enabled: !trigger.enabled,
              }),
            }),
          )
      const group = (title: string, rows: ReadonlyArray<ReturnType<typeof line>>, empty: string) =>
        Panel(
          h,
          { title, flush: true, hook: `triggers-${title.toLowerCase().replace(/\s+/g, "-")}` },
          rows.length === 0
            ? h.p.class("p-panel text-13 text-muted").children(empty)
            : h.div.class("flex flex-col").children(rows),
        )
      return jobs === null
        ? Panel(h, { title: "Triggers" }, Skeleton(h, { label: "Loading the triggers…", rows: 3 }))
        : PanelStack(
            h,
            group(
              "Next 24 hours",
              soon.map(({ job, trigger }) => line(job, trigger, when(now, trigger.next_fire!))),
              "Nothing is scheduled in the next day.",
            ),
            later.length > 0 &&
              group(
                "Later",
                later.map(({ job, trigger }) =>
                  line(
                    job,
                    trigger,
                    trigger.next_fire === null ? "—" : when(now, trigger.next_fire),
                  ),
                ),
                "",
              ),
            group(
              "Webhooks",
              all
                .filter(({ trigger }) => trigger.kind === "webhook")
                .map(({ job, trigger }) => line(job, trigger, "POST", `/hooks/jobs/${trigger.id}`)),
              "No webhooks. Add one on a job's page; its key shows once.",
            ),
            group(
              "Events",
              all
                .filter(({ trigger }) => trigger.kind === "event")
                .map(({ job, trigger }) => line(job, trigger, "on")),
              "No event triggers.",
            ),
          )
    }

    return h.div.class(pageClass, "jobs-index").children(
      Bar(h, {
        title: "Jobs",
        meta:
          jobs === null
            ? []
            : [
                jobs.length === 1 ? "1 job" : `${jobs.length} jobs`,
                ...(off > 0 ? [`${off} off`] : []),
              ],
        controls: [
          tabs,
          ButtonLink(h, href(jobEditRoute()), {
            kind: "primary",
            label: "New job",
            icon: "plus",
            hook: "jobs-new",
          }),
        ],
      }),
      h.div
        .class(bodyClass)
        .children(
          Problem(h, model.error),
          tab === "jobs" ? jobsTab() : tab === "runs" ? runsTab() : triggersTab(),
        ),
    )
  },
})
