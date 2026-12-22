// Runs: how the last day went (counts, the share that succeeded, the middle
// duration, a bar per hour), then every run by day, newest first, each one
// opening in place to its steps and the tail of its log, and a few at once
// retried or cancelled. Every job's on the Jobs page; one job's on its own.
import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { clock, when } from "../domain/time.ts"
import { href, runRoute } from "../routes.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { cx } from "../ui/cx.ts"
import { Tip } from "../ui/Tip.ts"
import {
  cancelRun,
  getRun,
  listRuns,
  readRunLog,
  retryRun,
  RunDetail,
  RunStatus,
  RunSummary,
} from "./client.ts"
import { Problem, RunLine } from "./parts.ts"
import { byDay, kindWord, runStats, statusWords, took } from "./spec.ts"

const Since = Schema.Literals(["24h", "7d", "30d"])
type Since = typeof Since.Type
const sinceMs: Record<Since, number> = {
  "24h": 86400_000,
  "7d": 7 * 86400_000,
  "30d": 30 * 86400_000,
}
const StatusFilter = Schema.Literals(["any", ...RunStatus.literals])
type StatusFilter = typeof StatusFilter.Type

export const RunsListMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ShowedHour: { id: Schema.String },
  HidHour: {},
  Loaded: { runs: Schema.Array(RunSummary), recent: Schema.Array(RunSummary) },
  Failed: { reason: Schema.String },
  PickedStatus: { status: StatusFilter },
  PickedJob: { job: Schema.String },
  PickedTrigger: { trigger: Schema.String },
  PickedSince: { since: Since },
  Toggled: { id: Schema.String },
  LoadedDetail: { id: Schema.String, detail: RunDetail, log: Schema.String },
  Selected: { id: Schema.String },
  ClickedRetry: { ids: Schema.Array(Schema.String) },
  ClickedCancel: { ids: Schema.Array(Schema.String) },
  Done: { reason: Schema.NullOr(Schema.String) },
})
type RunsListMessage = typeof RunsListMessage.Type

const Load = Command.make(
  "runs/Load",
  {
    args: {
      job: Schema.NullOr(Schema.String),
      status: StatusFilter,
      since: Since,
      now: Schema.Number,
    },
  },
  ({ job, status, since, now }) =>
    Effect.promise(async () => {
      const scope = job === null ? {} : { job }
      // The tiles want two days, to tell whether failures rose; the list its window.
      const [list, recent] = await Promise.all([
        listRuns({
          ...scope,
          ...(status === "any" ? {} : { status }),
          since: now - sinceMs[since],
          limit: 300,
        }),
        listRuns({ ...scope, since: now - 2 * 86400_000, limit: 500 }),
      ])
      if (!list.ok) return RunsListMessage.Failed({ reason: list.reason })
      return RunsListMessage.Loaded({
        runs: list.value.runs,
        recent: recent.ok ? recent.value.runs : [],
      })
    }),
)

const LoadDetail = Command.make("runs/LoadDetail", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const [detail, log] = await Promise.all([getRun(id), readRunLog(id)])
    return detail.ok
      ? RunsListMessage.LoadedDetail({ id, detail: detail.value, log: log.ok ? log.value.log : "" })
      : RunsListMessage.Failed({ reason: detail.reason })
  }),
)

const Many = Command.make(
  "runs/Many",
  { args: { ids: Schema.Array(Schema.String), cancel: Schema.Boolean } },
  ({ ids, cancel }) =>
    Effect.promise(async () => {
      const results = await Promise.all(ids.map((id) => (cancel ? cancelRun(id) : retryRun(id))))
      const failed = results.find((one) => !one.ok)
      return RunsListMessage.Done({ reason: failed && !failed.ok ? failed.reason : null })
    }),
)

const tail = (text: string, lines = 12) => text.trimEnd().split("\n").slice(-lines).join("\n")

const live = (run: RunSummary) => run.ended_at === null

export const RunsList = Html.component({
  name: "RunsList",
  props: Schema.Struct({
    /** One job's runs, or every job's. */
    job: Schema.NullOr(Schema.String),
    now: Schema.Number,
    /** The jobs to pick from, for every job's runs. */
    jobs: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    runs: Schema.NullOr(Schema.Array(RunSummary)),
    recent: Schema.Array(RunSummary),
    error: Schema.NullOr(Schema.String),
    status: StatusFilter,
    job: Schema.String,
    trigger: Schema.String,
    since: Since,
    open: Schema.NullOr(Schema.String),
    detail: Schema.NullOr(
      Schema.Struct({ id: Schema.String, detail: RunDetail, log: Schema.String }),
    ),
    selected: Schema.Array(Schema.String),
    busy: Schema.Boolean,
    /** The hour whose details show. */
    tip: Schema.NullOr(Schema.String),
  }),
  message: RunsListMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      runs: null,
      recent: [],
      error: null,
      status: "any",
      job: "",
      trigger: "",
      since: "24h",
      open: null,
      detail: null,
      selected: [],
      busy: false,
      tip: null,
    }).run(Load.make({ job: $.props.job, status: "any", since: "24h", now: $.props.now })),
  update: {
    Ticked: ($) => {
      const next = $.run(
        Load.make({
          job: $.props.job ?? ($.model.job === "" ? null : $.model.job),
          status: $.model.status,
          since: $.model.since,
          now: $.props.now,
        }),
      )
      return $.model.open === null ? next : next.run(LoadDetail.make({ id: $.model.open }))
    },
    ShowedHour: ($, { id }) => $.evolve({ tip: id }),
    HidHour: ($) => $.evolve({ tip: null }),
    Loaded: ($, { runs, recent }) => $.evolve({ runs, recent, error: null }),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
    PickedStatus: ($, { status }) =>
      $.evolve({ status, runs: null }).run(
        Load.make({
          job: $.props.job ?? ($.model.job === "" ? null : $.model.job),
          status,
          since: $.model.since,
          now: $.props.now,
        }),
      ),
    PickedJob: ($, { job }) =>
      $.evolve({ job, runs: null }).run(
        Load.make({
          job: job === "" ? null : job,
          status: $.model.status,
          since: $.model.since,
          now: $.props.now,
        }),
      ),
    PickedTrigger: ($, { trigger }) => $.evolve({ trigger }),
    PickedSince: ($, { since }) =>
      $.evolve({ since, runs: null }).run(
        Load.make({
          job: $.props.job ?? ($.model.job === "" ? null : $.model.job),
          status: $.model.status,
          since,
          now: $.props.now,
        }),
      ),
    Toggled: ($, { id }) =>
      $.model.open === id
        ? $.evolve({ open: null, detail: null })
        : $.evolve({ open: id, detail: null }).run(LoadDetail.make({ id })),
    LoadedDetail: ($, { id, detail, log }) =>
      $.model.open === id ? $.evolve({ detail: { id, detail, log } }) : $,
    Selected: ($, { id }) =>
      $.evolve({
        selected: (all) => (all.includes(id) ? all.filter((one) => one !== id) : [...all, id]),
      }),
    ClickedRetry: ($, { ids }) =>
      $.evolve({ busy: true, error: null }).run(Many.make({ ids, cancel: false })),
    ClickedCancel: ($, { ids }) =>
      $.evolve({ busy: true, error: null }).run(Many.make({ ids, cancel: true })),
    Done: ($, { reason }) =>
      $.evolve({ busy: false, selected: [], error: reason }).run(
        Load.make({
          job: $.props.job ?? ($.model.job === "" ? null : $.model.job),
          status: $.model.status,
          since: $.model.since,
          now: $.props.now,
        }),
      ),
  },
  subscriptions: () => [
    Subscription.make("runs-list", "3 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => RunsListMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { now, job } = h.props
    const stats = runStats(model.recent, now)
    const triggers = [...new Set((model.runs ?? []).map((one) => one.trigger_kind))].sort()
    const runs = (model.runs ?? []).filter(
      (one) => model.trigger === "" || one.trigger_kind === model.trigger,
    )

    const tile = (
      label: string,
      value: string,
      extra?: { tone?: "bad" | "warn"; delta?: string },
    ) =>
      h.div
        .key(label)
        .class(
          "runs-tile flex min-w-0 flex-col gap-1 rounded-surface border border-line bg-plate px-4 py-3",
        )
        .children(
          h.span
            .class("font-label text-11 font-bold uppercase tracking-label text-muted")
            .children(label),
          h.span
            .class(
              "font-mono text-18 tabular",
              extra?.tone === "bad"
                ? "text-bad"
                : extra?.tone === "warn"
                  ? "text-warn"
                  : "text-strong",
            )
            .children(
              value,
              extra?.delta !== undefined &&
                h.span.class("ml-2 text-12 text-muted").children(extra.delta),
            ),
        )

    const most = Math.max(1, ...stats.hours.map((one) => one.runs))
    // Each hour a bar, an hour with no run a low tick, framed as the tiles are,
    // with its ends named, so a single busy hour reads as one bar of a day.
    const bars = h.div
      .class("runs-spark flex h-spark gap-1")
      .attr("aria-label", `Runs per hour over the last day, ${stats.total} in all`)
      .children(
        stats.hours.map((hour, index) => {
          const id = `runs-hour-${index}`
          const from = now - (24 - index) * 3600_000
          const range = `${when(now, from)} – ${clock(from + 3600_000)}`
          const rest = hour.runs - hour.ok - hour.failed
          const words = [
            `${hour.runs} run${hour.runs === 1 ? "" : "s"}`,
            hour.ok > 0 && `${hour.ok} ok`,
            hour.failed > 0 && `${hour.failed} failed`,
            rest > 0 && `${rest} other`,
          ]
            .filter(Boolean)
            .join(" · ")
          // The whole column answers the pointer, so an hour's low tick is no
          // harder to hover than a full bar.
          return h.div
            .key(String(index))
            .class("runs-hour flex h-full flex-1")
            .children(
              Tip(h, {
                id,
                shown: model.tip,
                onOpen: RunsListMessage.ShowedHour({ id }),
                onClose: RunsListMessage.HidHour(),
                tap: true,
                popupClass: "runs-hour-tip flex-col items-start gap-0",
                trigger: (tooltip) =>
                  tooltip.trigger(
                    h.button
                      .class("flex h-full w-full flex-col justify-end hover:bg-hover")
                      .attr("type", "button")
                      .attr("aria-label", `${range}: ${words}`)
                      .children(
                        h.span
                          .class(
                            "flex w-full flex-col justify-end overflow-hidden",
                            hour.runs > 0 ? "bg-working" : "bg-line",
                          )
                          .style({
                            height:
                              hour.runs === 0
                                ? "2px"
                                : `${Math.max(15, (hour.runs / most) * 100)}%`,
                          })
                          .children(
                            hour.failed > 0 &&
                              h.span
                                .class("block w-full bg-bad")
                                .style({ height: `${(hour.failed / hour.runs) * 100}%` }),
                          ),
                      ),
                  ),
                content: h.div.class("flex flex-col").children(
                  h.span.class("text-muted").children(range),
                  h.span.class("tabular text-strong").children(words),
                  ...(job === null
                    ? hour.failedJobs.map(([name, count]) =>
                        h.span
                          .key(name)
                          .class("text-bad")
                          .children(count === 1 ? `${name} failed` : `${name} failed ×${count}`),
                      )
                    : []),
                ),
              }),
            )
        }),
      )

    const spark = h.div
      .class("runs-chart flex flex-col gap-2 rounded-surface border border-line bg-plate px-4 py-3")
      .children(
        h.div
          .class("flex items-baseline justify-between gap-3")
          .children(
            h.span
              .class("font-label text-11 font-bold uppercase tracking-label text-muted")
              .children("Runs per hour"),
            h.span
              .class("text-11 text-muted")
              .children(stats.total === 0 ? "none in the last day" : "red: failed"),
          ),
        bars,
        h.div
          .class("flex justify-between text-11 text-muted")
          .attr("aria-hidden", "true")
          .children(h.span.children("24h ago"), h.span.children("12h"), h.span.children("now")),
      )

    const delta = stats.failed - stats.failedBefore
    const tiles = h.div.class("flex flex-col gap-3").children(
      h.div
        .class("runs-tiles grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-md:grid-cols-2")
        .children(
          tile("24h", `${stats.total} run${stats.total === 1 ? "" : "s"}`),
          tile("ok", stats.ok === null ? "—" : `${Math.round(stats.ok * 1000) / 10}%`),
          tile("failed", String(stats.failed), {
            ...(stats.failed > 0 ? { tone: "bad" as const } : {}),
            ...(delta !== 0 ? { delta: `${delta > 0 ? "▲" : "▼"}${Math.abs(delta)}` } : {}),
          }),
          tile("p50", stats.p50 === null ? "—" : took(stats.p50)),
          tile("waiting", String(stats.waiting), stats.waiting > 0 ? { tone: "warn" } : {}),
        ),
      spark,
    )

    const select = (
      label: string,
      value: string,
      options: ReadonlyArray<readonly [string, string]>,
      message: (value: string) => RunsListMessage,
    ) =>
      h.select
        .class(fieldClass("max-w-trunc flex-none"))
        .attr("aria-label", label)
        .value(value)
        .on("change", ({ value: picked }) => message(picked))
        .children(
          ...options.map(([key, text]) => h.option.key(key).attr("value", key).children(text)),
        )

    const filters = h.div.class("runs-filters flex flex-wrap items-center gap-2").children(
      select(
        "Status",
        model.status,
        [
          ["any", "Any status"],
          ...RunStatus.literals.map((one) => [one, statusWords[one]] as const),
        ],
        (value) => RunsListMessage.PickedStatus({ status: value as StatusFilter }),
      ),
      job === null &&
        select(
          "Job",
          model.job,
          [["", "Any job"], ...h.props.jobs.map((one) => [one, one] as const)],
          (value) => RunsListMessage.PickedJob({ job: value }),
        ),
      select(
        "Trigger",
        model.trigger,
        [["", "Any trigger"], ...triggers.map((one) => [one, one] as const)],
        (value) => RunsListMessage.PickedTrigger({ trigger: value }),
      ),
      select(
        "Since",
        model.since,
        [
          ["24h", "Last 24 hours"],
          ["7d", "Last 7 days"],
          ["30d", "Last 30 days"],
        ],
        (value) => RunsListMessage.PickedSince({ since: value as Since }),
      ),
    )

    const expanded = (run: RunSummary) => {
      const detail = model.detail?.id === run.id ? model.detail : null
      return h.div
        .key(`${run.id}-open`)
        .class("run-inline flex flex-col gap-2 border-b border-line bg-fill px-panel py-3")
        .children(
          detail === null
            ? Skeleton(h, { label: "Loading the run…", rows: 2 })
            : [
                h.div.class("flex flex-wrap gap-x-3 gap-y-1 text-12").children(
                  detail.detail.steps.length === 0
                    ? h.span.class("text-muted").children("No steps yet.")
                    : detail.detail.steps
                        .filter(
                          (step, index, all) =>
                            !all.some((other, at) => at > index && other.step === step.step),
                        )
                        .map((step) =>
                          h.span
                            .key(`${step.step}:${step.attempt}`)
                            .class(
                              step.status === "failed"
                                ? "text-bad"
                                : step.status === "waiting" || step.status === "running"
                                  ? "text-warn"
                                  : "text-ink",
                            )
                            .children(
                              `${step.status === "succeeded" ? "✓" : step.status === "failed" ? "✕" : "◐"} ${step.step}`,
                              kindWord(step.kind) !== "" && ` (${kindWord(step.kind)})`,
                              step.ended_at !== null &&
                                h.span
                                  .class("ml-1 text-muted")
                                  .children(took(step.ended_at - step.started_at)),
                              step.attempt > 1 &&
                                h.span.class("ml-1 text-muted").children(`· ${step.attempt} tries`),
                            ),
                        ),
                ),
                detail.log.trim() !== "" &&
                  h.pre
                    .class(
                      "run-tail max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
                    )
                    .children(tail(detail.log)),
                h.div
                  .class("flex gap-3")
                  .children(
                    ButtonLink(h, href(runRoute(run.id)), { kind: "link", label: "Open run" }),
                  ),
              ],
        )
    }

    const row = (run: RunSummary) => {
      const on = model.selected.includes(run.id)
      return [
        h.div
          .key(run.id)
          .class(
            "runs-row flex min-h-row min-w-0 items-center gap-3 border-b border-line px-panel py-2",
            model.open === run.id && "bg-here",
          )
          .children(
            h.label.class("flex flex-none items-center").children(
              h.input
                .attr("type", "checkbox")
                .attr("aria-label", `Select ${run.job} #${run.n}`)
                .attr("checked", on ? "" : undefined)
                .on("change", RunsListMessage.Selected({ id: run.id })),
            ),
            h.div.class("min-w-0 flex-1").children(
              RunLine(h, run, now, {
                bare: true,
                showJob: job === null,
                actions: [
                  Button(h, {
                    kind: "link",
                    label: model.open === run.id ? "Close" : "Steps",
                    hook: "runs-row-toggle",
                  }).on("click", RunsListMessage.Toggled({ id: run.id })),
                ],
              }),
            ),
          ),
        model.open === run.id && expanded(run),
      ]
    }

    const chosen = (model.runs ?? []).filter((one) => model.selected.includes(one.id))
    const ended = chosen.filter((one) => !live(one)).map((one) => one.id)
    const going = chosen.filter(live).map((one) => one.id)

    return h.div.class("runs-list flex flex-col gap-4").children(
      tiles,
      Problem(h, model.error),
      Panel(
        h,
        {
          title: job === null ? "Runs" : `${job}'s runs`,
          hook: "runs-panel",
          flush: true,
          actions: [
            chosen.length > 0 &&
              h.span.class("text-12 text-muted").children(`${chosen.length} selected`),
            ended.length > 0 &&
              Button(h, {
                kind: "quiet",
                label: `Retry ${ended.length}`,
                pending: model.busy,
                hook: "runs-retry-selected",
              }).on("click", RunsListMessage.ClickedRetry({ ids: ended })),
            going.length > 0 &&
              Button(h, {
                kind: "danger",
                label: `Cancel ${going.length}`,
                pending: model.busy,
                hook: "runs-cancel-selected",
              }).on("click", RunsListMessage.ClickedCancel({ ids: going })),
          ],
        },
        h.div.class("border-b border-line px-panel py-3").children(filters),
        model.runs === null
          ? h.div.class("p-panel").children(Skeleton(h, { label: "Loading the runs…", rows: 4 }))
          : runs.length === 0
            ? h.p
                .class("p-panel text-13 text-muted")
                .children(
                  model.status === "any" && model.trigger === ""
                    ? "No runs in this window."
                    : "No runs like that.",
                )
            : h.div.class("flex flex-col").children(
                byDay(runs, now).map((group) =>
                  h.section
                    .key(group.day)
                    .class("flex flex-col")
                    .children(
                      h.h3
                        .class(
                          cx(
                            "sticky top-0 z-1 border-b border-line bg-plate px-panel py-1 font-label text-11 font-bold uppercase tracking-label text-muted",
                          ),
                        )
                        .children(group.day),
                      ...group.runs.flatMap(row),
                    ),
                ),
              ),
      ),
    )
  },
})
