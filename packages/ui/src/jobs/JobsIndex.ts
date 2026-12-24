import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { when } from "../domain/time.ts"
import { href, jobNewRoute, jobRoute, jobsRoute, type JobsTab } from "../routes.ts"
import { Bar, Mark } from "../ui.ts"
import { ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { JobView, listJobs } from "./client.ts"
import { bodyClass, Health, pageClass, Problem } from "./parts.ts"
import { RunsList } from "./RunsList.ts"
import { type CardFilter, cardMatches, cardState, sortCards, triggerLine } from "./spec.ts"

const StateFilter = Schema.Literals(["any", "attention", "running", "off"])
const TriggerFilter = Schema.Literals(["any", "schedule", "webhook", "event", "hand"])

export const JobsIndexMessage = UiSchema.TaggedEnum({
  Ticked: {},
  LoadedJobs: { jobs: Schema.Array(JobView) },
  Failed: { reason: Schema.String },
  Searched: { text: Schema.String },
  PickedState: { state: StateFilter },
  PickedTrigger: { trigger: TriggerFilter },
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

const Tab = Schema.Literals(["jobs", "runs"])

const tabWords = { jobs: "Jobs", runs: "Runs", webhooks: "Webhooks" } as const
/** Jobs' three faces: the jobs, their runs, and the webhooks. */
export const JobsTabs = <N>(h: Html.H<N>, tab: JobsTab) =>
  Segmented(h, {
    label: "Jobs",
    hook: "jobs-tabs",
    items: (["jobs", "runs", "webhooks"] as const).map((one) => ({
      label: tabWords[one],
      on: tab === one,
      href: href(jobsRoute(one)),
    })),
  })

/**
 * Jobs: every job as a card, those needing a look first; and every run.
 * A card opens its job; New job, in the bar, starts one from a starter.
 */
export const JobsIndex = Html.component({
  name: "JobsIndex",
  props: Schema.Struct({ tab: Tab, now: Schema.Number }),
  model: Schema.Struct({
    jobs: Schema.NullOr(Schema.Array(JobView)),
    error: Schema.NullOr(Schema.String),
    text: Schema.String,
    state: StateFilter,
    trigger: TriggerFilter,
  }),
  message: JobsIndexMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ jobs: null, error: null, text: "", state: "any", trigger: "any" }).run(LoadJobs.make()),
  update: {
    Ticked: ($) => $.run(LoadJobs.make()),
    LoadedJobs: ($, { jobs }) => $.evolve({ jobs, error: null }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    Searched: ($, { text }) => $.evolve({ text }),
    PickedState: ($, { state }) => $.evolve({ state }),
    PickedTrigger: ($, { trigger }) => $.evolve({ trigger }),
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
    const at = (time: number) =>
      when(now, time).replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())
    const tabs = JobsTabs(h, tab)

    const card = (job: JobView) => {
      const state = cardState(job, now, at)
      const steps = job.shape?.length ?? 0
      return h.a
        .key(job.id)
        .class(
          "job-card group relative flex min-h-row-2 min-w-0 flex-col gap-2 overflow-hidden rounded-surface border border-line bg-plate px-4 py-3 no-underline hover:border-faint hover:bg-hover",
          !job.enabled && "opacity-70",
        )
        .attr("href", href(jobRoute(job.name)))
        .attr("data-edge", state.edge ?? undefined)
        .attr("aria-label", `${job.name}: ${state.line}`)
        .children(
          state.edge !== null &&
            h.span
              .class(
                "job-card-edge absolute inset-y-0 left-0 w-1",
                state.edge === "bad" ? "bg-bad" : "bg-warn",
              )
              .attr("aria-hidden", "true"),
          h.div
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.span
                .class("min-w-0 flex-1 truncate-1 text-14 font-medium text-strong")
                .children(job.name),
              !job.enabled && h.span.class("flex-none text-11 text-muted").children("off"),
              Mark(h, state.mark, false),
            ),
          h.p
            .class("truncate-1 text-12 text-muted")
            .children(
              job.description !== ""
                ? job.description
                : steps === 0
                  ? "No steps named yet"
                  : (job.shape ?? []).map((one) => one.description ?? one.name).join(" → "),
            ),
          h.div.class("flex min-w-0 flex-col gap-1 text-12 text-ink").children(
            job.triggers.length === 0
              ? h.span.class("text-muted").children("By hand")
              : job.triggers.slice(0, 2).map((one) =>
                  h.span
                    .key(one.id)
                    .class("truncate-1", !one.enabled && "text-muted line-through")
                    .children(triggerLine(one)),
                ),
            job.triggers.length > 2 &&
              h.span.class("text-muted").children(`+${job.triggers.length - 2} more`),
          ),
          h.div.class("mt-auto flex min-w-0 items-center gap-3 pt-1").children(
            Health(h, job.recent, false),
            h.span
              .class(
                "min-w-0 flex-1 truncate-1 text-12",
                state.tone === "bad"
                  ? "text-bad"
                  : state.tone === "warn"
                    ? "text-warn"
                    : "text-muted",
              )
              .attr("title", state.line)
              .children(state.line),
          ),
        )
    }

    const filters = () =>
      h.div.class("jobs-filters flex flex-wrap items-center gap-2").children(
        h.input
          .class(fieldClass("jobs-search max-w-field flex-auto"))
          .attr("type", "search")
          .attr("aria-label", "Search jobs")
          .attr("placeholder", "Search…")
          .value(model.text)
          .on("input", ({ value }) => JobsIndexMessage.Searched({ text: value })),
        Segmented(h, {
          label: "State",
          hook: "jobs-state",
          items: (
            [
              ["any", "All"],
              ["attention", "Needs a look"],
              ["running", "Running"],
              ["off", "Off"],
            ] as const
          ).map(([state, label]) => ({
            label,
            on: model.state === state,
            message: JobsIndexMessage.PickedState({ state }),
          })),
        }),
        h.select
          .class(fieldClass("max-w-trunc flex-none"))
          .attr("aria-label", "Trigger")
          .value(model.trigger)
          .on("change", ({ value }) =>
            JobsIndexMessage.PickedTrigger({ trigger: value as typeof TriggerFilter.Type }),
          )
          .children(
            ...(
              [
                ["any", "Any trigger"],
                ["schedule", "Schedule"],
                ["webhook", "Webhook"],
                ["event", "Event"],
                ["hand", "By hand only"],
              ] as const
            ).map(([value, label]) => h.option.key(value).attr("value", value).children(label)),
          ),
      )

    const cards = () => {
      if (jobs === null) return Skeleton(h, { label: "Loading the jobs…", rows: 3 })
      const shown = sortCards(jobs, now, at).filter((job) =>
        cardMatches(
          job,
          { state: model.state as CardFilter, trigger: model.trigger, text: model.text },
          now,
        ),
      )
      const filtered = shown.length < jobs.length
      return h.div
        .class("flex flex-col gap-3")
        .children(
          jobs.length > 0 && filters(),
          jobs.length === 0 &&
            h.p
              .class("max-w-prose text-13 text-muted")
              .children(
                "No jobs yet. A job is a Bun script throne runs by hand, on a schedule, from a webhook or when something happens: its steps are kept, so a run picks up where it left off.",
              ),
          filtered &&
            shown.length === 0 &&
            h.p.class("text-13 text-muted").children("No jobs like that."),
          h.div.class("job-cards grid grid-cols-cards gap-3").children(...shown.map(card)),
        )
    }

    const off = jobs?.filter((one) => !one.enabled).length ?? 0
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
          ButtonLink(h, href(jobNewRoute()), {
            kind: "primary",
            label: "New job",
            icon: "plus",
            hook: "jobs-new",
          }),
        ],
      }),
      h.div.class(bodyClass).children(
        Problem(h, model.error),
        tab === "jobs"
          ? cards()
          : RunsList(h, {
              key: "all-runs",
              props: { job: null, now, jobs: (jobs ?? []).map((one) => one.name) },
            }),
      ),
    )
  },
})
