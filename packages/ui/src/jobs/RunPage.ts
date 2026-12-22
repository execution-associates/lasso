// A run: how it stands and where it came from, its steps on a timeline with
// their tries, a step's answer or error, the whole log (polled while it
// goes), its output and input, the runs it started; retry it from a step or
// whole, cancel it, or hand a waiting waitFor its event.
import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { when } from "../domain/time.ts"
import { AppRoute, href, JobTab, jobRoute, runRoute } from "../routes.ts"
import { Bar, Mark } from "../ui.ts"
import { Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { cx } from "../ui/cx.ts"
import {
  cancelRun,
  getRun,
  readRunLog,
  retryRun,
  RunDetail,
  sendRunEvent,
  type StepRow,
} from "./client.ts"
import { highlightLog } from "./logHighlight.ts"
import { bodyClass, pageClass, pretty, Problem, RunLine, RunState } from "./parts.ts"
import {
  inputOf,
  keyOfShape,
  kindWord,
  markOfStatus,
  took,
  topicOf,
  tookOf,
  triggerWord,
} from "./spec.ts"

const Pane = Schema.Literals(["output", "input", "script"])
type Pane = typeof Pane.Type

/** Which try of its run this is, when its job retries failed runs or it is a retry: "try 2 of 4". */
const tryOf = (attempt: number, retries: number): ReadonlyArray<string> =>
  attempt > 1 || retries > 0 ? [`try ${attempt} of ${Math.max(attempt, retries + 1)}`] : []

export const RunPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { detail: RunDetail, log: Schema.String },
  Gone: {},
  Failed: { reason: Schema.String },
  Picked: { step: Schema.String },
  PickedPane: { pane: Pane },
  ClickedCancel: {},
  ClickedRetry: { from: Schema.NullOr(Schema.String) },
  Started: { run: Schema.String },
  Changed: {},
  Typed: { field: Schema.Literals(["topic", "value"]), value: Schema.String },
  SubmittedEvent: {},
  Sent: {},
})
type RunPageMessage = typeof RunPageMessage.Type

const Load = Command.make("run/Load", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const [got, log] = await Promise.all([getRun(id), readRunLog(id)])
    return got.ok
      ? RunPageMessage.Loaded({ detail: got.value, log: log.ok ? log.value.log : "" })
      : got.status === 404
        ? RunPageMessage.Gone()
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
      return got.ok ? RunPageMessage.Sent() : RunPageMessage.Failed({ reason: got.reason })
    }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** A run's steps by key, in the order they began, each with its tries. */
const stepsOf = (steps: ReadonlyArray<StepRow>) => {
  const out = new Map<string, Array<StepRow>>()
  for (const step of [...steps].sort((a, b) => a.started_at - b.started_at)) {
    const tries = out.get(step.step) ?? []
    tries.push(step)
    out.set(step.step, tries)
  }
  return [...out.entries()].map(([key, tries]) => ({
    key,
    tries: tries.sort((a, b) => a.attempt - b.attempt),
    last: tries.at(-1)!,
  }))
}

const barTone = (status: string) =>
  status === "failed"
    ? "bg-bad"
    : status === "succeeded"
      ? "bg-good"
      : status === "waiting"
        ? "bg-warn"
        : "bg-working"

/**
 * The log's lines, coloured, each ended by its newline so the text reads (and
 * copies) as printed. A component of its own: the page renders every second
 * for its clock, and this rebuilds only when the log changes.
 */
const RunLog = Html.component({
  name: "RunLog",
  props: Schema.Struct({ log: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.pre
      .class(
        "run-pre max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
      )
      .children(
        ...highlightLog(h.props.log).flatMap((pieces, at, lines) => [
          ...pieces.map((one) =>
            one.kind === null ? one.text : h.span.class(one.kind).children(one.text),
          ),
          ...(at < lines.length - 1 ? ["\n"] : []),
        ]),
      ),
})

export const RunPage = Html.component({
  name: "RunPage",
  props: Schema.Struct({
    id: Schema.String,
    now: Schema.Number,
    jobTabs: Schema.Record(Schema.String, Schema.Literals(["overview", ...JobTab.literals])),
  }),
  model: Schema.Struct({
    detail: Schema.NullOr(RunDetail),
    log: Schema.String,
    gone: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    step: Schema.NullOr(Schema.String),
    pane: Pane,
    busy: Schema.Boolean,
    topic: Schema.String,
    value: Schema.String,
    sent: Schema.Boolean,
  }),
  message: RunPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      detail: null,
      log: "",
      gone: false,
      error: null,
      step: null,
      pane: "output",
      busy: false,
      topic: "",
      value: "",
      sent: false,
    }).run(Load.make({ id: $.props.id })),
  update: {
    Ticked: ($) =>
      $.model.detail !== null && $.model.detail.run.ended_at !== null
        ? $
        : $.run(Load.make({ id: $.props.id })),
    Loaded: ($, { detail, log }) => {
      const steps = stepsOf(detail.steps)
      // Open on the step that failed, else the one waiting, else the first.
      const pick =
        $.model.step ??
        steps.find((one) => one.last.status === "failed")?.key ??
        steps.find((one) => one.last.status === "waiting")?.key ??
        steps[0]?.key ??
        null
      const waiting = steps.find((one) => one.last.status === "waiting" && one.last.kind === "wait")
      return $.evolve({
        detail,
        log,
        error: null,
        step: pick,
        topic: $.model.topic === "" && waiting ? (topicOf(waiting.key) ?? "") : $.model.topic,
      })
    },
    Gone: ($) => $.evolve({ gone: true }),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
    Picked: ($, { step }) => {
      const found = $.model.detail?.steps.find((one) => one.step === step)
      const topic = found?.kind === "wait" ? topicOf(step) : null
      return $.evolve({ step, ...(topic !== null ? { topic } : {}) })
    },
    PickedPane: ($, { pane }) => $.evolve({ pane }),
    ClickedCancel: ($) => $.evolve({ busy: true }).run(Cancel.make({ id: $.props.id })),
    ClickedRetry: ($, { from }) =>
      $.evolve({ busy: true, error: null }).run(Retry.make({ id: $.props.id, from })),
    Started: ($, { run }) => $.evolve({ busy: false }).run(go(runRoute(run))),
    Changed: ($) => $.evolve({ busy: false }).run(Load.make({ id: $.props.id })),
    Typed: ($, { field, value }) => $.evolve({ [field]: value, sent: false }),
    SubmittedEvent: ($) => {
      const read = inputOf($.model.value)
      if ("error" in read) return $.evolve({ error: `The event's value: ${read.error}` })
      if ($.model.topic.trim() === "") return $.evolve({ error: "An event needs its topic." })
      return $.evolve({ error: null }).run(
        Send.make({ id: $.props.id, topic: $.model.topic.trim(), value: read.input ?? null }),
      )
    },
    Sent: ($) => $.evolve({ sent: true, value: "" }).run(Load.make({ id: $.props.id })),
  },
  subscriptions: () => [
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
    if (model.gone)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title: "Run" }),
          h.div
            .class(bodyClass)
            .children(h.p.class("text-13 text-muted").children(`There is no run ${id}.`)),
        )
    if (detail === null)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title: "Run" }),
          h.div
            .class(bodyClass)
            .children(Problem(h, model.error), Skeleton(h, { label: "Loading the run…", rows: 4 })),
        )
    const run = detail.run
    const ended = run.ended_at !== null
    const steps = stepsOf(detail.steps)
    const descriptions = new Map<string, string>()
    for (const node of detail.shape) {
      if (node.description && (node.kind !== "stage" || node.step))
        descriptions.set(keyOfShape(node), node.description)
    }
    const label = (key: string) => descriptions.get(key.replace(/#\d+$/, "")) ?? key
    const chosen = steps.find((one) => one.key === model.step) ?? null
    const start = run.started_at
    const span = Math.max(1, (run.ended_at ?? now) - start)

    const timeline = () =>
      steps.length === 0
        ? h.p
            .class("text-13 text-muted")
            .children(ended ? "It ran no steps." : "Its script is starting…")
        : h.div.class("run-timeline flex flex-col").children(
            steps.map((one) => {
              const last = one.last
              // A retry from a step keeps the steps before it as they ran before.
              const kept = one.tries[0]!.started_at < start
              return h.button
                .key(one.key)
                .class(
                  cx(
                    "run-step grid min-h-row grid-cols-2 items-center gap-3 rounded-control px-2 text-left max-md:grid-cols-1",
                    one.key === model.step ? "bg-here" : "hover:bg-hover",
                  ),
                )
                .attr("type", "button")
                .attr("aria-pressed", one.key === model.step ? "true" : "false")
                .attr("data-status", last.status)
                .on("click", RunPageMessage.Picked({ step: one.key }))
                .children(
                  h.span
                    .class("flex min-w-0 items-center gap-2")
                    .children(
                      Mark(h, markOfStatus(last.status), false),
                      h.span
                        .class("truncate-1 text-13 text-strong")
                        .attr("title", one.key)
                        .children(label(one.key)),
                      kindWord(last.kind) !== "" && Tag(h, kindWord(last.kind)),
                      one.tries.length > 1 &&
                        h.span
                          .class("flex-none text-11 text-muted")
                          .children(`${one.tries.length} tries`),
                      kept && h.span.class("flex-none text-11 text-muted").children("kept"),
                      h.span
                        .class("ml-auto flex-none font-mono text-11 tabular text-muted")
                        .children(
                          last.status === "waiting" && last.wake_at !== null
                            ? `until ${when(now, last.wake_at)}`
                            : tookOf(one.tries[0]!.started_at, last.ended_at, now),
                        ),
                    ),
                  kept
                    ? h.span
                        .class("truncate-1 text-11 text-muted max-md:hidden")
                        .children("from the run this one retried")
                    : h.span
                        .class(
                          "relative block h-2 min-w-0 overflow-hidden rounded-none bg-line max-md:hidden",
                        )
                        .attr("aria-hidden", "true")
                        .children(
                          one.tries.map((attempt) => {
                            const left = Math.min(
                              99.4,
                              Math.max(0, ((attempt.started_at - start) / span) * 100),
                            )
                            const width = Math.min(
                              100 - left,
                              Math.max(
                                0.6,
                                (((attempt.ended_at ?? now) - attempt.started_at) / span) * 100,
                              ),
                            )
                            return h.span
                              .key(String(attempt.attempt))
                              .class(
                                cx(
                                  "absolute inset-y-0 block rounded-none",
                                  barTone(attempt.status),
                                ),
                              )
                              .style({ left: `${left}%`, width: `${width}%` })
                          }),
                        ),
                )
            }),
          )

    const stepPane = () => {
      if (chosen === null) return false
      const last = chosen.last
      const topic = last.kind === "wait" ? topicOf(chosen.key) : null
      return Panel(
        h,
        {
          title: label(chosen.key),
          description: [
            label(chosen.key) !== chosen.key ? chosen.key : "",
            kindWord(last.kind) || "step",
            chosen.tries.length > 1 ? `try ${last.attempt} of ${chosen.tries.length}` : "",
            last.status,
          ]
            .filter(Boolean)
            .join(" · "),
          hook: "run-step-pane",
          actions: [
            ended &&
              Button(h, {
                kind: "secondary",
                label: `Retry from ${chosen.key}`,
                pending: model.busy,
                hook: "run-retry-from",
              }).on("click", RunPageMessage.ClickedRetry({ from: chosen.key })),
          ],
        },
        last.error !== null &&
          h.pre
            .class(
              "max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-bad",
            )
            .children(last.error),
        last.status === "succeeded" &&
          (last.output === null || last.output === undefined
            ? h.p.class("text-12 text-muted").children("It answered nothing.")
            : h.pre
                .class(
                  "max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
                )
                .children(pretty(last.output))),
        last.status === "waiting" &&
          last.kind === "sleep" &&
          h.p
            .class("text-13 text-ink")
            .children(
              last.wake_at === null ? "Sleeping." : `Sleeping until ${when(now, last.wake_at)}.`,
            ),
        last.status === "waiting" &&
          last.kind === "child" &&
          h.p.class("text-13 text-ink").children("Waiting for the job it started (below)."),
        last.status === "waiting" &&
          last.kind === "wait" &&
          h.form
            .class("run-event flex flex-col gap-2 border-t border-line pt-3")
            .attr("novalidate", "")
            .on("submit", RunPageMessage.SubmittedEvent(), { preventDefault: true })
            .children(
              h.span
                .class("text-13 text-ink")
                .children(
                  `Waiting for an event on ${topic ?? "its topic"}${last.wake_at === null ? "" : `, until ${when(now, last.wake_at)}`}.`,
                ),
              h.input
                .class(fieldClass("max-w-field font-mono"))
                .attr("aria-label", "Topic")
                .value(model.topic)
                .on("input", ({ value }) => RunPageMessage.Typed({ field: "topic", value })),
              h.textarea
                .class(areaClass("font-mono"))
                .attr("rows", "3")
                .attr("aria-label", "Its value, as JSON")
                .attr("placeholder", '{"approved": true}')
                .value(model.value)
                .on("input", ({ value }) => RunPageMessage.Typed({ field: "value", value })),
              h.div.class("flex items-center gap-2").children(
                Button(h, {
                  kind: "primary",
                  type: "submit",
                  label: "Send event",
                  hook: "run-send-event",
                }),
                model.sent && h.span.class("text-12 text-good").children("Sent."),
              ),
            ),
      )
    }

    const lineage = [
      run.forked_from !== null &&
        h.a
          .class(
            "text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent",
          )
          .attr("href", href(runRoute(run.forked_from)))
          .children("retried from an earlier run"),
      run.parent_id !== null &&
        run.parent_id !== undefined &&
        h.a
          .class(
            "text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent",
          )
          .attr("href", href(runRoute(run.parent_id)))
          .children("started by another run"),
      run.retry_at !== null &&
        run.retry_at !== undefined &&
        h.span
          .class("run-retry-due text-12 text-muted")
          .children(`runs again by itself ${when(now, run.retry_at)}`),
    ].filter(Boolean)

    return h.div.class(pageClass, "run-page").children(
      Bar(h, {
        title: `${run.job} #${run.n}`,
        back: { href: href(jobRoute(run.job, h.props.jobTabs[run.job])), label: run.job },
        meta: [
          triggerWord(run.trigger_kind),
          tookOf(run.started_at, run.ended_at, now),
          `rev ${run.revision}`,
          ...tryOf(run.attempt ?? 1, detail.retries ?? 0),
          new Date(run.started_at).toLocaleString(),
        ],
        controls: [
          RunState(h, run.status),
          !ended &&
            Button(h, {
              kind: "danger",
              label: "Cancel",
              pending: model.busy,
              hook: "run-cancel",
            }).on("click", RunPageMessage.ClickedCancel()),
          ended &&
            run.retry_at !== null &&
            run.retry_at !== undefined &&
            Button(h, {
              kind: "secondary",
              label: "Don't retry",
              pending: model.busy,
              hook: "run-drop-retry",
            }).on("click", RunPageMessage.ClickedCancel()),
          ended &&
            Button(h, {
              kind: "primary",
              label: "Retry all",
              pending: model.busy,
              hook: "run-retry-all",
            }).on("click", RunPageMessage.ClickedRetry({ from: null })),
        ],
      }),
      h.div.class(bodyClass).children(
        Problem(h, model.error),
        run.status === "failed" &&
          run.error !== null &&
          h.p
            .class(
              "rounded-surface border border-bad bg-plate p-3 font-mono text-12 text-bad whitespace-pre-wrap wrap-anywhere",
            )
            .attr("role", "alert")
            .children(
              `${run.step ? `${run.step}: ` : ""}${run.error.split("\n").slice(0, 6).join("\n")}`,
            ),
        lineage.length > 0 && h.div.class("flex flex-wrap gap-3").children(...lineage),
        Panel(
          h,
          {
            title: "Timeline",
            description: `${took(span)} · ${steps.length} step${steps.length === 1 ? "" : "s"}`,
            hook: "run-timeline-panel",
          },
          timeline(),
        ),
        stepPane(),
        Panel(
          h,
          {
            title: "Log",
            description: ended ? "Everything its script printed" : "Live",
            hook: "run-log",
          },
          model.log.trim() === ""
            ? h.p
                .class("text-12 text-muted")
                .children(ended ? "It printed nothing." : "Nothing yet.")
            : RunLog(h, { key: "run-log", props: { log: model.log } }),
          h.p
            .class("text-12 text-muted")
            .children("Secret values never show here: each is cut out as ••••."),
        ),
        Panel(
          h,
          {
            title: Segmented(h, {
              label: "Show",
              items: (
                [
                  ["output", "Output"],
                  ["input", "Input"],
                  ["script", "Script"],
                ] as const
              ).map(([pane, label]) => ({
                label,
                on: model.pane === pane,
                message: RunPageMessage.PickedPane({ pane }),
              })),
            }),
            hook: "run-io",
          },
          h.pre
            .class(
              "max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
            )
            .children(
              model.pane === "output"
                ? pretty(detail.output) || (ended ? "No output." : "Not yet.")
                : model.pane === "input"
                  ? pretty(detail.input) || "No input."
                  : detail.code,
            ),
        ),
        detail.children.length > 0 &&
          Panel(
            h,
            { title: "Runs it started", hook: "run-children", flush: true },
            h.div
              .class("flex flex-col")
              .children(detail.children.map((child) => RunLine(h, child, now))),
          ),
      ),
    )
  },
})
