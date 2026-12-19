import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { AppRoute, href, jobRoute, runRoute } from "../routes.ts"
import { Bar, Mark } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { areaClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import {
  cancelRun,
  getRun,
  readRunLog,
  retryRun,
  RunDetail,
  sendRunEvent,
  type StepRow,
} from "./client.ts"
import { bodyClass, pageClass, pretty, Problem, RunState } from "./parts.ts"
import {
  inputOf,
  kindLabels,
  type LeafStep,
  leavesOf,
  markOfStatus,
  specFrom,
  stepLine,
  tookOf,
  triggerWord,
} from "./spec.ts"

const Pane = Schema.Literals(["output", "log", "input"])
type Pane = typeof Pane.Type

export const RunPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { detail: RunDetail },
  Gone: {},
  Failed: { reason: Schema.String },
  Picked: { step: Schema.String, attempt: Schema.NullOr(Schema.Number) },
  PickedPane: { pane: Pane },
  LoadedLog: { step: Schema.String, log: Schema.String },
  ClickedCancel: {},
  ClickedRetry: { from: Schema.NullOr(Schema.String) },
  Started: { run: Schema.String },
  Changed: {},
  TypedEvent: { value: Schema.String },
  SubmittedEvent: { topic: Schema.String },
})
type RunPageMessage = typeof RunPageMessage.Type

const Load = Command.make("run/Load", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await getRun(id)
    return got.ok
      ? RunPageMessage.Loaded({ detail: got.value })
      : got.status === 404
        ? RunPageMessage.Gone()
        : RunPageMessage.Failed({ reason: got.reason })
  }),
)

const LoadLog = Command.make(
  "run/LoadLog",
  { args: { id: Schema.String, step: Schema.String, attempt: Schema.NullOr(Schema.Number) } },
  ({ id, step, attempt }) =>
    Effect.promise(async () => {
      const got = await readRunLog(id, step, attempt ?? undefined)
      return got.ok
        ? RunPageMessage.LoadedLog({ step, log: got.value.log })
        : RunPageMessage.Failed({ reason: got.reason })
    }),
)

const Cancel = Command.make("run/Cancel", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await cancelRun(id)
    return got.ok ? RunPageMessage.Changed() : RunPageMessage.Failed({ reason: got.reason })
  }),
)

const Retry = Command.make(
  "run/Retry",
  { args: { id: Schema.String, from: Schema.NullOr(Schema.String) } },
  ({ id, from }) =>
    Effect.promise(async () => {
      const got = await retryRun(id, from ?? undefined)
      return got.ok
        ? RunPageMessage.Started({ run: got.value.run.id })
        : RunPageMessage.Failed({ reason: got.reason })
    }),
)

const Send = Command.make(
  "run/Send",
  { args: { id: Schema.String, topic: Schema.String, value: Schema.Unknown } },
  ({ id, topic, value }) =>
    Effect.promise(async () => {
      const got = await sendRunEvent(id, topic, value)
      return got.ok ? RunPageMessage.Changed() : RunPageMessage.Failed({ reason: got.reason })
    }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

const Model = Schema.Struct({
  detail: Schema.NullOr(RunDetail),
  gone: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The step shown below the timeline; null for the one the run is at. */
  step: Schema.NullOr(Schema.String),
  attempt: Schema.NullOr(Schema.Number),
  pane: Pane,
  log: Schema.NullOr(Schema.Struct({ step: Schema.String, text: Schema.String })),
  eventValue: Schema.String,
  busy: Schema.Boolean,
})
type Model = typeof Model.Type

const live = (model: Model) => model.detail === null || model.detail.run.ended_at === null

/**
 * The step on screen: the one picked; else, while the run goes, the step it is
 * at, and once it has ended the step it failed at, or its first.
 */
const shownStep = (model: Model): string | undefined => {
  const detail = model.detail
  if (!detail) return undefined
  if (model.step !== null) return model.step
  const { run } = detail
  const leaves = leavesOf(specFrom(detail.spec))
  const first = leaves[0]?.name
  if (run.ended_at !== null && run.status !== "failed") return first
  // A parallel group's run names the group: show the step in it that failed,
  // else the latest one that started.
  if (run.step !== null && leaves.some((one) => one.name === run.step)) return run.step
  const started = detail.steps.toSorted((a, b) => b.started_at - a.started_at)
  return (started.find((one) => one.status === "failed") ?? started[0])?.step ?? first
}

/** Its tries, by attempt; a step that waits has one row. */
const triesOf = (steps: ReadonlyArray<StepRow>, name: string) =>
  steps.filter((one) => one.step === name).sort((a, b) => a.attempt - b.attempt)

const logFor = (model: Model, id: string) => {
  const step = shownStep(model)
  return step === undefined ? [] : [LoadLog.make({ id, step, attempt: model.attempt })]
}

/**
 * A run: how it started and stands, a timeline row per step with its tries,
 * and the step picked below: its output, its log (read again while the run
 * goes), the run's input. Retry from a step, retry all, cancel; a run waiting
 * on an event can be sent one here.
 */
export const RunPage = Html.component({
  name: "RunPage",
  props: Schema.Struct({ id: Schema.String, now: Schema.Number }),
  model: Model,
  message: RunPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      detail: null,
      gone: false,
      error: null,
      step: null,
      attempt: null,
      pane: "log",
      log: null,
      eventValue: "",
      busy: false,
    }).run(Load.make({ id: $.props.id })),
  update: {
    Ticked: ($) => {
      const next = $.run(Load.make({ id: $.props.id }))
      return $.model.pane === "log"
        ? logFor($.model, $.props.id).reduce((acc, one) => acc.run(one), next)
        : next
    },
    Loaded: ($, { detail }) => {
      const before = $.model
      const after = { ...before, detail }
      const next = $.evolve({ detail, error: null })
      // Read the log again when the step on screen changes, or as the run ends
      // (its last lines, and no more ticks after).
      const reread =
        before.pane === "log" &&
        (before.detail === null ||
          shownStep(after) !== shownStep(before) ||
          (before.detail.run.ended_at === null && detail.run.ended_at !== null))
      return reread ? logFor(after, $.props.id).reduce((acc, one) => acc.run(one), next) : next
    },
    Gone: ($) => $.evolve({ gone: true }),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
    Picked: ($, { step, attempt }) => {
      const model = { ...$.model, step, attempt }
      const next = $.evolve({ step, attempt, log: null })
      return $.model.pane === "log"
        ? logFor(model, $.props.id).reduce((acc, one) => acc.run(one), next)
        : next
    },
    PickedPane: ($, { pane }) => {
      const next = $.evolve({ pane })
      return pane === "log"
        ? logFor($.model, $.props.id).reduce((acc, one) => acc.run(one), next)
        : next
    },
    LoadedLog: ($, { step, log }) => $.evolve({ log: { step, text: log } }),
    ClickedCancel: ($) => $.evolve({ busy: true }).run(Cancel.make({ id: $.props.id })),
    ClickedRetry: ($, { from }) =>
      $.evolve({ busy: true, error: null }).run(Retry.make({ id: $.props.id, from })),
    Started: ($, { run }) => $.evolve({ busy: false }).run(go(runRoute(run))),
    Changed: ($) => $.evolve({ busy: false }).run(Load.make({ id: $.props.id })),
    TypedEvent: ($, { value }) => $.evolve({ eventValue: value }),
    SubmittedEvent: ($, { topic }) => {
      const read = inputOf($.model.eventValue)
      if ("error" in read) return $.evolve({ error: "The value is not JSON." })
      return $.evolve({ busy: true, eventValue: "" }).run(
        Send.make({ id: $.props.id, topic, value: read.input ?? null }),
      )
    },
  },
  subscriptions: ({ model }) => [
    live(model) &&
      Subscription.make("run-page", "2 seconds", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => RunPageMessage.Ticked()),
        ),
      ),
  ],
  view: (h, model) => {
    const { id, now } = h.props
    const detail = model.detail
    if (model.gone || detail === null)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title: "Run", back: { href: "/runs", label: "Runs" } }),
          h.div
            .class(bodyClass)
            .children(
              Problem(h, model.error),
              model.gone
                ? h.p
                    .class("text-13 text-muted")
                    .children(`There is no run ${id}: its job was deleted, or it was pruned.`)
                : Skeleton(h, { label: "Loading the run…", rows: 4 }),
            ),
        )
    const run = detail.run
    const leaves = leavesOf(specFrom(detail.spec))
    const ended = run.ended_at !== null
    const end = run.ended_at ?? now
    const span = Math.max(1, end - run.started_at)
    const shown = shownStep(model)
    const shownLeaf = leaves.find((one) => one.name === shown)
    const tries = shown === undefined ? [] : triesOf(detail.steps, shown)
    const pickedTry =
      model.attempt === null
        ? tries[tries.length - 1]
        : tries.find((one) => one.attempt === model.attempt)
    const waitingOn =
      run.status === "waiting" ? leaves.find((one) => one.name === run.step) : undefined

    const row = (leaf: LeafStep, index: number) => {
      const rows = triesOf(detail.steps, leaf.name)
      const last = rows[rows.length - 1]
      const status = last?.status ?? (ended ? "skipped" : "pending")
      const on = leaf.name === shown
      return h.button
        .key(leaf.name)
        .class(
          "run-step grid w-full cursor-pointer grid-cols-2 items-center gap-3 rounded-control px-2 py-1 text-left",
          on ? "bg-here" : "hover:bg-hover",
        )
        .attr("type", "button")
        .attr("aria-pressed", on ? "true" : "false")
        .on("click", RunPageMessage.Picked({ step: leaf.name, attempt: null }))
        .children(
          h.span
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.span.class("font-mono text-11 tabular text-muted").children(String(index + 1)),
              last
                ? Mark(h, markOfStatus(last.status), false)
                : h.span.class("mark").attr("data-kind", "quiet"),
              h.span
                .class("truncate-1 text-13", last ? "text-strong" : "text-muted")
                .children(leaf.name),
              h.span
                .class("truncate-1 text-12 text-muted max-md:hidden")
                .children(kindLabels[leaf.kind] ?? leaf.kind),
              rows.length > 1 &&
                h.span.class("flex-none text-11 text-muted").children(`${rows.length} tries`),
              status === "pending" || status === "skipped"
                ? h.span
                    .class("ml-auto flex-none text-11 text-muted")
                    .children(status === "pending" ? "not yet" : "not reached")
                : last &&
                    h.span
                      .class("ml-auto flex-none font-mono text-11 tabular text-muted")
                      .children(tookOf(last.started_at, last.ended_at, now)),
            ),
          h.span
            .class("run-track relative block h-3 min-w-0 rounded-none bg-surface-deep")
            .children(
              rows.map((one) =>
                h.span
                  .key(String(one.attempt))
                  .class(
                    "absolute inset-y-0 block min-w-1 rounded-none",
                    one.status === "succeeded"
                      ? "bg-good"
                      : one.status === "failed"
                        ? "bg-bad"
                        : one.status === "waiting"
                          ? "bg-warn"
                          : "bg-working",
                  )
                  .style({
                    left: `${((one.started_at - run.started_at) / span) * 100}%`,
                    width: `${(((one.ended_at ?? end) - one.started_at) / span) * 100}%`,
                  })
                  .attr("title", `try ${one.attempt}: ${one.status}`),
              ),
            ),
        )
    }

    const box = (text: string, empty: string) =>
      text === ""
        ? h.p.class("text-13 text-muted").children(empty)
        : h.pre
            .class(
              "run-pre max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
            )
            .children(text)

    const output = () => {
      if (!pickedTry) return box("", "Not run yet.")
      const out = pickedTry.output as { stdout?: unknown } | null
      return h.div
        .class("flex flex-col gap-2")
        .children(
          pickedTry.error !== null && h.p.class("text-13 text-bad").children(pickedTry.error),
          pickedTry.exit_code !== null &&
            h.span.class("font-mono text-12 text-muted").children(`exit ${pickedTry.exit_code}`),
          box(
            out && typeof out === "object" && typeof out.stdout === "string"
              ? out.stdout
              : pretty(pickedTry.output),
            "No output.",
          ),
        )
    }

    const stepPanel = () =>
      shownLeaf &&
      Panel(
        h,
        {
          title: h.span
            .class("flex items-center gap-2")
            .children(
              `Step ${leaves.indexOf(shownLeaf) + 1} · ${shownLeaf.name}`,
              pickedTry &&
                tries.length > 1 &&
                h.span
                  .class("text-12 font-normal text-muted")
                  .children(`try ${pickedTry.attempt} of ${tries.length}`),
            ),
          label: `Step ${shownLeaf.name}`,
          hook: "run-step-panel",
          actions: [
            tries.length > 1 &&
              Segmented(h, {
                label: "Try",
                items: tries.map((one) => ({
                  label: String(one.attempt),
                  on: pickedTry?.attempt === one.attempt,
                  message: RunPageMessage.Picked({ step: shownLeaf.name, attempt: one.attempt }),
                })),
              }),
            Segmented(h, {
              label: "Show",
              hook: "run-panes",
              items: (["output", "log", "input"] as const).map((pane) => ({
                label: pane === "output" ? "Output" : pane === "log" ? "Log" : "Input",
                on: model.pane === pane,
                message: RunPageMessage.PickedPane({ pane }),
              })),
            }),
          ],
        },
        h.code
          .class("truncate-1 font-mono text-12 text-muted")
          .attr("title", stepLine(shownLeaf))
          .children(stepLine(shownLeaf)),
        model.pane === "output"
          ? output()
          : model.pane === "log"
            ? model.log === null || model.log.step !== shownLeaf.name
              ? Skeleton(h, { label: "Reading the log…", rows: 2 })
              : box(model.log.text, pickedTry ? "Nothing written." : "Not run yet.")
            : box(pretty(detail.input), "The run had no input."),
        h.p
          .class("text-12 text-muted")
          .children("Secret values never show here: each one is cut out as ••••."),
      )

    const eventPanel = () =>
      waitingOn?.kind === "wait_event" &&
      Panel(
        h,
        { title: `Waiting for “${String(waitingOn.topic)}”`, hook: "run-event" },
        h.p
          .class("text-13 text-muted")
          .children(
            "Send the event to go on; its value is what later steps read as this step's output.",
          ),
        h.form
          .class("flex flex-col gap-2")
          .on("submit", RunPageMessage.SubmittedEvent({ topic: String(waitingOn.topic) }), {
            preventDefault: true,
          })
          .children(
            h.textarea
              .class(areaClass("font-mono"))
              .attr("rows", "2")
              .attr("aria-label", "Value, as JSON")
              .attr("placeholder", '{"approved": true}')
              .value(model.eventValue)
              .on("input", ({ value }) => RunPageMessage.TypedEvent({ value })),
            h.div.class("flex").children(
              Button(h, {
                kind: "primary",
                type: "submit",
                label: "Send event",
                pending: model.busy,
              }),
            ),
          ),
      )

    const meta = [
      `${triggerWord(run.trigger_kind)}`,
      tookOf(run.started_at, run.ended_at, now),
      new Date(run.started_at).toLocaleString(),
      ...(run.forked_from ? ["retried"] : []),
    ]

    return h.div.class(pageClass, "run-page").children(
      Bar(h, {
        title: `${run.job} #${run.n}`,
        back: { href: href(jobRoute(run.job)), label: run.job },
        meta,
        controls: [
          RunState(h, run.status),
          !ended &&
            Button(h, {
              kind: "danger",
              label: "Cancel",
              hook: "run-cancel",
              pending: model.busy,
            }).on("click", RunPageMessage.ClickedCancel()),
          ended &&
            shownLeaf &&
            tries.length > 0 &&
            Button(h, { label: `Retry from ${shownLeaf.name}`, hook: "run-retry-from" })
              .disabled(model.busy)
              .on("click", RunPageMessage.ClickedRetry({ from: shownLeaf.name })),
          ended &&
            Button(h, { kind: "primary", label: "Retry all", hook: "run-retry" })
              .disabled(model.busy)
              .on("click", RunPageMessage.ClickedRetry({ from: null })),
        ],
      }),
      h.div.class(bodyClass).children(
        Problem(h, model.error),
        run.status === "failed" &&
          run.error !== null &&
          h.p
            .class("run-error text-13 text-bad")
            .children(`Failed at ${run.step ?? "the start"}: ${run.error}`),
        run.forked_from !== null &&
          h.p.class("text-12 text-muted").children(
            "Retried from ",
            h.a
              .class("underline decoration-faint underline-offset-4 hover:text-accent")
              .attr("href", href(runRoute(run.forked_from)))
              .children("an earlier run"),
            "; the steps before it kept their outputs.",
          ),
        eventPanel(),
        Panel(
          h,
          { title: "Timeline", hook: "run-timeline" },
          leaves.length === 0
            ? h.p.class("text-13 text-muted").children("This revision has no steps.")
            : h.div.class("flex flex-col gap-1").children(leaves.map(row)),
        ),
        stepPanel(),
      ),
    )
  },
})
