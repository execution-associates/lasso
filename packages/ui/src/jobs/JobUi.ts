// A job's UI tab (its spec.ui): a json-render spec drawn with lasso's own
// components, its state the spec's own under lasso's (the job, its runs, its
// last output, read every 3 seconds); or an HTML document in a sandboxed
// frame, told the same through window.lasso.job (ui-bridge.js on the server).
import { Command, Mount, Router, Subscription, UiSchema } from "@effect/ui"
import type { View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import {
  evaluateVisibility,
  resolveBindings,
  resolveElementProps,
  type PropResolutionContext,
} from "@json-render/core"
import type { JobUi as Ui, JobUiElement, JobUiSpec } from "@lasso/protocol"
import { Effect, Option, Queue, Schema, Stream } from "effect"
import { AppRoute, href, runRoute } from "../routes.ts"
import { Badge, type BadgeTone } from "../ui/Badge.ts"
import { Button, type ButtonKind } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Panel } from "../ui/Panel.ts"
import { Prose } from "../ui/Prose.ts"
import { Switch } from "../ui/Switch.ts"
import { Table } from "../ui/Table.ts"
import { cx } from "../ui/cx.ts"
import { getRun, listRuns, runJob, RunSummary, sendRunEvent } from "./client.ts"
import {
  applyOps,
  type Binding,
  bindingsFor,
  getAt,
  openable,
  type Op,
  perform,
  seedOf,
  type State,
} from "./jobui-state.ts"
import { pretty, Problem, RunLine } from "./parts.ts"

export const JobUiMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: {
    runs: Schema.Array(RunSummary),
    output: Schema.Unknown,
    outputOf: Schema.NullOr(Schema.String),
  },
  Set: { path: Schema.String, value: Schema.Unknown },
  Fire: { bindings: Schema.Unknown },
  Acted: {
    ops: Schema.Unknown,
    started: Schema.Unknown,
    error: Schema.NullOr(Schema.String),
    refresh: Schema.Boolean,
    open: Schema.NullOr(Schema.String),
  },
})
type JobUiMessage = typeof JobUiMessage.Type

const runsShown = 10

/** The runs, and the output of the newest that succeeded (read again only when it is another run). */
const Load = Command.make(
  "jobUi/Load",
  { args: { job: Schema.String, outputOf: Schema.NullOr(Schema.String) } },
  ({ job, outputOf }) =>
    Effect.promise(async () => {
      const got = await listRuns({ job, limit: runsShown })
      const runs = got.ok ? got.value.runs : []
      const newest = runs.find((run) => run.status === "succeeded")
      if (!newest) return JobUiMessage.Loaded({ runs, output: null, outputOf: null })
      if (newest.id === outputOf) return JobUiMessage.Loaded({ runs, output: undefined, outputOf })
      const detail = await getRun(newest.id)
      return JobUiMessage.Loaded({
        runs,
        output: detail.ok ? (detail.value.output ?? null) : null,
        outputOf: newest.id,
      })
    }),
)

const failure = (got: { ok: boolean; reason?: string }) => {
  if (!got.ok) throw new Error(got.reason ?? "refused")
}

const Act = Command.make(
  "jobUi/Act",
  { args: { job: Schema.String, bindings: Schema.Unknown, state: Schema.Unknown } },
  ({ job, bindings, state }) =>
    Effect.promise(async () => {
      const outcome = await perform(bindings as ReadonlyArray<Binding>, state as State, {
        run: async (input) => {
          const got = await runJob(job, input)
          failure(got)
          return got.ok ? got.value.run : null
        },
        send: async (run, topic, value) => failure(await sendRunEvent(run, topic, value)),
        confirm: (text) => window.confirm(text),
      })
      if (outcome.open && openable(outcome.open) === "web")
        window.open(outcome.open, "_blank", "noopener,noreferrer")
      return JobUiMessage.Acted({
        ops: outcome.ops,
        started: outcome.started ?? null,
        error: outcome.error,
        refresh: outcome.refresh,
        open: outcome.open && openable(outcome.open) === "app" ? outcome.open : null,
      })
    }),
)

const specOf = (ui: unknown): JobUiSpec | null =>
  typeof ui === "object" && ui !== null && "spec" in ui ? (ui as { spec: JobUiSpec }).spec : null

const htmlOf = (ui: unknown): boolean =>
  typeof ui === "object" &&
  ui !== null &&
  "html" in ui &&
  typeof (ui as Ui & { html: unknown }).html === "string"

/** The run as a spec reads it, with its page's address. */
const runState = (run: RunSummary) => ({ ...run, href: href(runRoute(run.id)) })

const Props = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  revision: Schema.Number,
  ui: Schema.Unknown,
  now: Schema.Number,
})
type Props = typeof Props.Type

const lassoState = (
  props: Props,
  model: {
    readonly runs: ReadonlyArray<RunSummary>
    readonly output: unknown
    readonly started: unknown
    readonly error: string | null
  },
) => ({
  job: {
    name: props.name,
    description: props.description,
    enabled: props.enabled,
    revision: props.revision,
  },
  runs: model.runs.map(runState),
  last: model.runs[0] ? runState(model.runs[0]) : null,
  output: model.output ?? null,
  started: model.started ?? null,
  error: model.error,
})

/** The document's frame: loads its address, posts it the job, and runs what it asks. */
const UiFrame = Mount.makeStream(
  "JobUiFrame",
  { args: { url: Schema.String, job: Schema.String, data: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<JobUiMessage>(
      Effect.fnUntraced(function* (queue) {
        const frame = document.createElement("iframe")
        frame.className = "job-ui-frame min-h-0 w-full flex-1 border-0 bg-paper"
        // No allow-same-origin: an opaque origin, whatever the server's header says.
        frame.setAttribute(
          "sandbox",
          "allow-scripts allow-forms allow-popups allow-modals allow-downloads",
        )
        frame.setAttribute("referrerpolicy", "no-referrer")
        node.append(frame)
        let data = "null"
        let job = ""
        const post = (payload: object) =>
          frame.contentWindow?.postMessage({ lassoJob: 1, ...payload }, "*")
        const answer = (id: unknown, run: () => Promise<unknown>) =>
          void run().then(
            (value) => {
              post({ type: "answer", id, ok: true, value })
              Queue.offerUnsafe(queue, JobUiMessage.Ticked())
            },
            (error: unknown) =>
              post({
                type: "answer",
                id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              }),
          )
        const listen = (event: MessageEvent) => {
          if (event.source !== frame.contentWindow) return
          const message = event.data as Record<string, unknown> | null
          if (!message || message.lassoJob !== 1) return
          if (message.type === "ready") post({ type: "data", data: JSON.parse(data) })
          else if (message.type === "refresh") answer(message.id, async () => null)
          else if (message.type === "run")
            answer(message.id, async () => {
              const got = await runJob(job, message.input)
              failure(got)
              return got.ok ? got.value.run : null
            })
          else if (message.type === "send")
            answer(message.id, async () => {
              const runs = (JSON.parse(data) as { runs?: Array<{ id: string; status: string }> })
                .runs
              const run =
                typeof message.run === "string"
                  ? message.run
                  : runs?.find((one) => one.status === "waiting")?.id
              if (!run) throw new Error("No run of this job is waiting.")
              if (typeof message.topic !== "string") throw new Error("send needs a topic")
              failure(await sendRunEvent(run, message.topic, message.value ?? null))
              return null
            })
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => window.addEventListener("message", listen)),
          () => Effect.sync(() => window.removeEventListener("message", listen)),
        )
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            job = args.job
            if (frame.getAttribute("src") !== args.url) frame.src = args.url
            if (args.data !== data) {
              data = args.data
              post({ type: "data", data: JSON.parse(data) })
            }
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

// ---- drawing a spec --------------------------------------------------------

type H = Html.H<JobUiMessage>
type Node = View.Input<JobUiMessage, never>

const str = (value: unknown, fallback = ""): string =>
  value === undefined || value === null
    ? fallback
    : typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value)

const toneClass = (tone: unknown) =>
  tone === "ok"
    ? "text-good"
    : tone === "warn"
      ? "text-warn"
      : tone === "error"
        ? "text-bad"
        : tone === "muted"
          ? "text-muted"
          : "text-ink"

const gapClass = (gap: unknown) => (gap === "sm" ? "gap-2" : gap === "lg" ? "gap-6" : "gap-3")

const gridClass = (columns: unknown) => {
  const n = Math.min(Math.max(Math.round(Number(columns) || 2), 1), 4)
  return n === 1
    ? "grid-cols-1"
    : n === 2
      ? "grid-cols-2 max-md:grid-cols-1"
      : n === 3
        ? "grid-cols-3 max-md:grid-cols-1"
        : "grid-cols-4 max-md:grid-cols-2"
}

const columnsOf = (value: unknown) =>
  (Array.isArray(value) ? value : []).map((one) =>
    typeof one === "string"
      ? { key: one, label: one, right: false }
      : {
          key: str((one as Record<string, unknown>)?.key),
          label: str(
            (one as Record<string, unknown>)?.label,
            str((one as Record<string, unknown>)?.key),
          ),
          right: (one as Record<string, unknown>)?.align === "right",
        },
  )

const optionsOf = (value: unknown) =>
  (Array.isArray(value) ? value : []).map((one) =>
    typeof one === "object" && one !== null
      ? {
          label: str(
            (one as Record<string, unknown>).label,
            str((one as Record<string, unknown>).value),
          ),
          value: str((one as Record<string, unknown>).value),
        }
      : { label: str(one), value: str(one) },
  )

/** A spec's element and what is under it, as drawn against the state now. */
const draw = (
  h: H,
  spec: JobUiSpec,
  state: State,
  now: number,
  key: string,
  scope: Omit<PropResolutionContext, "stateModel">,
  depth: number,
  path: string,
): Node => {
  const element: JobUiElement | undefined = spec.elements[key]
  if (!element || depth > 64) return false
  const ctx: PropResolutionContext = { stateModel: state, ...scope }
  if (element.visible !== undefined && !evaluateVisibility(element.visible as never, ctx))
    return false
  const raw = element.props ?? {}
  const props = resolveElementProps(raw, ctx)
  const bound = resolveBindings(raw, ctx) ?? {}
  const on = element.on
  const fire = (event: string): JobUiMessage | undefined => {
    const bindings = bindingsFor(on, event, ctx)
    return bindings.length === 0 ? undefined : JobUiMessage.Fire({ bindings })
  }
  const id = `${path}${key}`
  const kids = (): ReadonlyArray<Node> => {
    const children = element.children ?? []
    if (!element.repeat)
      return children.map((child) => draw(h, spec, state, now, child, scope, depth + 1, `${id}/`))
    const at = element.repeat.statePath
    const items = getAt(state, at)
    return (Array.isArray(items) ? items : []).flatMap((item, index) => {
      const itemKey =
        element.repeat?.key && typeof item === "object" && item !== null
          ? str((item as Record<string, unknown>)[element.repeat.key], String(index))
          : String(index)
      return children.map((child) =>
        draw(
          h,
          spec,
          state,
          now,
          child,
          { ...scope, repeatItem: item, repeatIndex: index, repeatBasePath: `${at}/${index}` },
          depth + 1,
          `${id}[${itemKey}]/`,
        ),
      )
    })
  }
  const label = (text: unknown, field: Node) =>
    h.label
      .key(id)
      .class("flex min-w-0 flex-col gap-1 text-12 text-muted")
      .children(str(text) === "" ? false : str(text), field)
  const write = (prop: string, value: unknown): JobUiMessage | undefined =>
    bound[prop] === undefined ? fire("change") : JobUiMessage.Set({ path: bound[prop]!, value })

  switch (element.type) {
    case "Stack":
      return h.div
        .key(id)
        .class(
          "flex min-w-0",
          props.direction === "horizontal" ? "flex-row items-center" : "flex-col",
          props.direction === "horizontal" && props.wrap !== false && "flex-wrap",
          gapClass(props.gap),
          props.align === "center" && "items-center",
          props.align === "end" && "items-end",
        )
        .children(...kids())
    case "Grid":
      return h.div
        .key(id)
        .class("grid min-w-0", gridClass(props.columns), gapClass(props.gap))
        .children(...kids())
    case "Card":
      return Panel(
        h,
        {
          key: id,
          hook: "job-ui-card",
          ...(str(props.title) === "" ? {} : { title: str(props.title) }),
          ...(str(props.description) === "" ? {} : { description: str(props.description) }),
        },
        h.div.class("flex min-w-0 flex-col gap-3").children(...kids()),
      )
    case "Separator":
      return h.hr.key(id).class("border-0 border-t border-line")
    case "Heading": {
      const level = Number(props.level) || 2
      const tag = level <= 1 ? h.h2 : level === 2 ? h.h3 : h.h4
      return tag
        .key(id)
        .class(
          "font-medium text-strong",
          level <= 1 ? "text-18" : level === 2 ? "text-16" : "text-14",
        )
        .children(str(props.text))
    }
    case "Text":
      return h.p
        .key(id)
        .class(
          "min-w-0 whitespace-pre-wrap text-13",
          toneClass(props.tone),
          props.mono === true && "font-mono text-12",
        )
        .children(str(props.text))
    case "Markdown":
      return h.div
        .key(id)
        .class("prose min-w-0 text-13")
        .children(Prose(h, str(props.text)))
    case "Badge":
      return h.span
        .key(id)
        .children(
          Badge(
            h,
            str(props.text),
            (["neutral", "accent", "outline"].includes(str(props.tone))
              ? props.tone
              : "neutral") as BadgeTone,
            "job-ui-badge",
          ),
        )
    case "Alert":
      return h.div
        .key(id)
        .class(
          "flex min-w-0 flex-col gap-1 rounded-surface border px-3 py-2",
          props.tone === "error"
            ? "border-bad"
            : props.tone === "warn"
              ? "border-warn"
              : props.tone === "ok"
                ? "border-good"
                : "border-line",
        )
        .attr("role", props.tone === "error" ? "alert" : "status")
        .children(
          str(props.title) !== "" &&
            h.span.class("text-13 font-medium", toneClass(props.tone)).children(str(props.title)),
          str(props.message) !== "" &&
            h.span.class("text-13 text-ink").children(str(props.message)),
        )
    case "Stat":
      return h.div
        .key(id)
        .class(
          "job-ui-stat flex min-w-0 flex-col gap-1 rounded-surface border border-line bg-plate px-3 py-2",
        )
        .children(
          h.span.class("text-12 text-muted").children(str(props.label)),
          h.span
            .class(
              "truncate-1 font-mono text-22 tabular",
              props.tone ? toneClass(props.tone) : "text-strong",
            )
            .children(str(props.value, "—")),
          str(props.detail) !== "" &&
            h.span.class("text-12 text-muted").children(str(props.detail)),
        )
    case "Progress": {
      const value = typeof props.value === "number" ? Math.min(Math.max(props.value, 0), 1) : null
      return h.div
        .key(id)
        .class("flex min-w-0 flex-col gap-1")
        .children(
          h.div
            .class("flex items-baseline gap-2 text-12")
            .children(
              h.span.class("text-ink").children(str(props.label)),
              h.span
                .class("ml-auto font-mono tabular text-muted")
                .children(
                  value === null
                    ? str(props.detail)
                    : `${Math.round(value * 100)}%${str(props.detail) === "" ? "" : ` · ${str(props.detail)}`}`,
                ),
            ),
          h.div
            .class("h-1 overflow-hidden rounded-chip bg-line")
            .attr("role", "progressbar")
            .attr("aria-label", str(props.label) || undefined)
            .attr("aria-valuenow", value === null ? undefined : String(Math.round(value * 100)))
            .children(
              h.div
                .class("h-full bg-accent", value === null && "animate-pulse")
                .style({ width: value === null ? "100%" : `${value * 100}%` }),
            ),
        )
    }
    case "Table": {
      const columns = columnsOf(props.columns)
      const rows = Array.isArray(props.rows) ? props.rows : []
      if (rows.length === 0)
        return h.p.key(id).class("text-13 text-muted").children(str(props.empty, "Nothing yet."))
      return h.div.key(id).children(
        Table(h, {
          hook: "job-ui-table",
          columns: columns.map((one) => ({ label: one.label, num: one.right })),
          rows: rows.map((row, index) => ({
            key: String(index),
            cells: columns.map((column, at) =>
              str(
                Array.isArray(row)
                  ? row[at]
                  : (row as Record<string, unknown> | null)?.[column.key],
              ),
            ),
          })),
        }),
      )
    }
    case "Json":
      return h.div
        .key(id)
        .class("flex min-w-0 flex-col gap-1")
        .children(
          str(props.label) !== "" && h.span.class("text-12 text-muted").children(str(props.label)),
          h.pre
            .class(
              "max-h-log overflow-auto whitespace-pre rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
            )
            .children(pretty(props.value) || "null"),
        )
    case "Image": {
      const src = str(props.src)
      return /^(https:|data:image\/)/i.test(src)
        ? h.img
            .key(id)
            .class("max-w-full rounded-surface")
            .attr("src", src)
            .attr("alt", str(props.alt))
        : false
    }
    case "Link": {
      const target = str(props.href)
      const kind = openable(target)
      if (!kind) return h.span.key(id).class("text-13 text-ink").children(str(props.label, target))
      return h.a
        .key(id)
        .class(
          "text-13 text-accent underline decoration-faint underline-offset-4 hover:decoration-current",
        )
        .attr("href", target)
        .attr("target", kind === "web" ? "_blank" : undefined)
        .attr("rel", kind === "web" ? "noopener noreferrer" : undefined)
        .children(str(props.label, target))
    }
    case "Runs": {
      const runs = (
        Array.isArray(props.runs) ? props.runs : ((state.runs as unknown[] | undefined) ?? [])
      )
        .filter((one): one is RunSummary => typeof one === "object" && one !== null && "id" in one)
        .slice(0, Math.max(Number(props.limit) || runsShown, 1))
      return runs.length === 0
        ? h.p.key(id).class("text-13 text-muted").children("No runs yet.")
        : h.div
            .key(id)
            .class("flex min-w-0 flex-col")
            .children(runs.map((run) => RunLine(h, run, now, { showJob: false, bare: false })))
    }
    case "Button": {
      const message = fire("press")
      const button = Button(h, {
        kind: (["primary", "secondary", "quiet", "danger"].includes(str(props.variant))
          ? props.variant
          : "secondary") as ButtonKind,
        label: str(props.label, "Go"),
        hook: "job-ui-button",
      })
        .key(id)
        .disabled(props.disabled === true)
      return message ? button.on("click", message) : button
    }
    case "Input": {
      const type = ["number", "email", "url", "date", "time"].includes(str(props.type))
        ? str(props.type)
        : "text"
      const submit = fire("submit")
      return label(
        props.label,
        h.input
          .class(fieldClass(type === "number" ? "font-mono" : undefined))
          .attr("type", type)
          .attr("aria-label", str(props.label) || undefined)
          .attr("placeholder", str(props.placeholder) || undefined)
          .disabled(props.disabled === true)
          .value(str(props.value))
          .on("input", ({ value }) =>
            write("value", type === "number" && value !== "" ? Number(value) : value),
          )
          .on("keydown", ({ key }) => (key === "Enter" ? submit : undefined)),
      )
    }
    case "Textarea":
      return label(
        props.label,
        h.textarea
          .class(areaClass())
          .attr("rows", String(Math.min(Math.max(Number(props.rows) || 4, 1), 30)))
          .attr("aria-label", str(props.label) || undefined)
          .attr("placeholder", str(props.placeholder) || undefined)
          .value(str(props.value))
          .on("input", ({ value }) => write("value", value)),
      )
    case "Select": {
      const options = optionsOf(props.options)
      const value = str(props.value)
      return label(
        props.label,
        h.select
          .class(fieldClass())
          .attr("aria-label", str(props.label) || undefined)
          .on("change", ({ value }) => write("value", value))
          .children(
            !options.some((one) => one.value === value) && h.option.attr("value", "").children(""),
            options.map((one) =>
              h.option
                .key(one.value)
                .attr("value", one.value)
                .attr("selected", one.value === value ? "" : undefined)
                .children(one.label),
            ),
          ),
      )
    }
    case "Checkbox": {
      const checked = props.checked === true
      const message = write("checked", !checked)
      return h.label
        .key(id)
        .class("flex items-center gap-2 text-13 text-ink")
        .children(
          h.input
            .attr("type", "checkbox")
            .class("size-4 accent-accent")
            .checked(checked)
            .on("change", message ?? JobUiMessage.Ticked()),
          str(props.label),
        )
    }
    case "Switch": {
      const checked = props.checked === true
      return h.div.key(id).children(
        Switch(h, {
          on: checked,
          label: str(props.label),
          message: write("checked", !checked) ?? JobUiMessage.Ticked(),
        }),
      )
    }
    default:
      return h.p.key(id).class("text-12 text-bad").children(`${element.type} is no component`)
  }
}

export const JobUi = Html.component({
  name: "JobUi",
  props: Props,
  model: Schema.Struct({
    own: Schema.Unknown,
    /** The revision whose spec seeded `own`. */
    seeded: Schema.Number,
    runs: Schema.Array(RunSummary),
    output: Schema.Unknown,
    outputOf: Schema.NullOr(Schema.String),
    started: Schema.Unknown,
    error: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    loaded: Schema.Boolean,
  }),
  message: JobUiMessage,
  restore: false,
}).make({
  init: ($) => {
    const spec = specOf($.props.ui)
    return $.set({
      own: spec ? seedOf(spec) : {},
      seeded: $.props.revision,
      runs: [],
      output: null,
      outputOf: null,
      started: null,
      error: null,
      busy: false,
      loaded: false,
    }).run(Load.make({ job: $.props.name, outputOf: null }))
  },
  update: {
    Ticked: ($) => {
      // A new revision may bring a new spec: start from its state again.
      const spec = specOf($.props.ui)
      const next =
        $.props.revision === $.model.seeded
          ? $
          : $.evolve({ own: spec ? seedOf(spec) : {}, seeded: $.props.revision })
      return next.run(Load.make({ job: $.props.name, outputOf: $.model.outputOf }))
    },
    Loaded: ($, { runs, output, outputOf }) =>
      $.evolve({
        runs,
        loaded: true,
        outputOf,
        ...(output === undefined ? {} : { output }),
      }),
    Set: ($, { path, value }) => {
      const own = applyOps($.model.own as State, [{ path, value }])
      const spec = specOf($.props.ui)
      // A watcher on the path fires as it changes.
      const watchers = spec
        ? Object.values(spec.elements).flatMap((element) =>
            element.watch?.[path] === undefined
              ? []
              : bindingsFor(element.watch, path, {
                  stateModel: { ...own, ...lassoState($.props, $.model) },
                }),
          )
        : []
      const next = $.evolve({ own })
      return watchers.length === 0
        ? next
        : next.run(
            Act.make({
              job: $.props.name,
              bindings: watchers,
              state: { ...own, ...lassoState($.props, $.model) },
            }),
          )
    },
    Fire: ($, { bindings }) =>
      $.evolve({ busy: true, error: null }).run(
        Act.make({
          job: $.props.name,
          bindings,
          state: { ...($.model.own as State), ...lassoState($.props, $.model) },
        }),
      ),
    Acted: ($, { ops, started, error, refresh, open }) => {
      const base = $.evolve({
        own: applyOps($.model.own as State, ops as ReadonlyArray<Op>),
        busy: false,
        error,
        ...(started === null ? {} : { started }),
      })
      const loaded = refresh
        ? base.run(Load.make({ job: $.props.name, outputOf: $.model.outputOf }))
        : base
      const route = open === null ? Option.none() : AppRoute.parse(open)
      return Option.isSome(route)
        ? loaded.run(Router.push(AppRoute, route.value).pipe(Command.asNoop))
        : loaded
    },
  },
  subscriptions: () => [
    Subscription.make("job-ui", "3 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => JobUiMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const props = h.props
    if (htmlOf(props.ui))
      return h.div
        .class(
          "job-ui job-ui-html flex min-h-page flex-col overflow-hidden rounded-surface border border-line",
        )
        .onMount(
          UiFrame({
            url: `/api/jobs/${encodeURIComponent(props.name)}/ui?v=${props.revision}`,
            job: props.name,
            data: JSON.stringify(lassoState(props, model)),
          }),
        )
    const spec = specOf(props.ui)
    if (!spec) return h.p.class("text-13 text-muted").children("This job has no UI.")
    const state: State = { ...(model.own as State), ...lassoState(props, model) }
    return h.div
      .class(cx("job-ui flex min-w-0 flex-col gap-3", model.busy && "opacity-80"))
      .attr("aria-busy", model.busy ? "true" : undefined)
      .children(Problem(h, model.error), draw(h, spec, state, props.now, spec.root, {}, 0, ""))
  },
})
