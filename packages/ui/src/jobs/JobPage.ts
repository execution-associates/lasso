import { Command, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { browserZone } from "../domain/schedule.ts"
import { describeCron, elapsed, when } from "../domain/time.ts"
import { AppRoute, href, jobEditRoute, jobsRoute, runRoute, settingsRoute } from "../routes.ts"
import { Bar } from "../ui.ts"
import { Tag } from "../ui/Badge.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SwitchBare } from "../ui/Switch.ts"
import {
  addTrigger,
  deleteJob,
  getJob,
  JobView,
  removeTrigger,
  retryRun,
  rotateWebhook,
  runJob,
  type Trigger,
  updateJob,
  updateTrigger,
  WebhookKey,
} from "./client.ts"
import { bodyClass, pageClass, Problem, RunLine } from "./parts.ts"
import {
  inputOf,
  kindLabels,
  type LeafStep,
  leavesOf,
  specFrom,
  type Step,
  stepLine,
  triggerLine,
} from "./spec.ts"

const AddKind = Schema.Literals(["schedule", "webhook", "event"])
const When = Schema.Literals(["cron", "once", "every"])
const EventName = Schema.Literals(["agent_idle", "run_ended", "bot_message"])
const Field = Schema.Literals(["cron", "zone", "once", "every", "matchKey", "matchValue", "input"])
type Field = typeof Field.Type

export const JobPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { job: JobView },
  Gone: { reason: Schema.String },
  Failed: { reason: Schema.String },
  Changed: {},
  ToggledJob: { enabled: Schema.Boolean },
  ClickedRun: {},
  ToggledInput: {},
  Typed: { field: Field, value: Schema.String },
  Started: { run: Schema.String },
  ClickedRetry: { run: Schema.String },
  ClickedDelete: {},
  ClickedKeep: {},
  ConfirmedDelete: {},
  Deleted: {},
  ToggledAdd: {},
  PickedAdd: { kind: AddKind },
  PickedWhen: { when: When },
  PickedEvent: { event: EventName },
  SubmittedTrigger: {},
  MadeTrigger: { key: Schema.NullOr(WebhookKey) },
  ToggledTrigger: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRemoveTrigger: { id: Schema.String },
  ClickedRotate: { id: Schema.String },
  ClickedCopy: { text: Schema.String },
  Copied: {},
  DismissedKey: {},
})
type JobPageMessage = typeof JobPageMessage.Type

const Load = Command.make("job/Load", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const got = await getJob(name)
    return got.ok
      ? JobPageMessage.Loaded({ job: got.value.job })
      : got.status === 404
        ? JobPageMessage.Gone({ reason: got.reason })
        : JobPageMessage.Failed({ reason: got.reason })
  }),
)

const done = (got: { ok: boolean; reason?: string }) =>
  got.ok ? JobPageMessage.Changed() : JobPageMessage.Failed({ reason: got.reason ?? "" })

const SetJob = Command.make(
  "job/SetJob",
  { args: { name: Schema.String, enabled: Schema.Boolean } },
  ({ name, enabled }) => Effect.promise(async () => done(await updateJob(name, { enabled }))),
)

const Run = Command.make(
  "job/Run",
  { args: { name: Schema.String, input: Schema.Unknown } },
  ({ name, input }) =>
    Effect.promise(async () => {
      const got = await runJob(name, input === null ? undefined : input)
      return got.ok
        ? JobPageMessage.Started({ run: got.value.run.id })
        : JobPageMessage.Failed({ reason: got.reason })
    }),
)

const Retry = Command.make("job/Retry", { args: { run: Schema.String } }, ({ run }) =>
  Effect.promise(async () => {
    const got = await retryRun(run)
    return got.ok
      ? JobPageMessage.Started({ run: got.value.run.id })
      : JobPageMessage.Failed({ reason: got.reason })
  }),
)

const Delete = Command.make("job/Delete", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const got = await deleteJob(name)
    return got.ok ? JobPageMessage.Deleted() : JobPageMessage.Failed({ reason: got.reason })
  }),
)

const AddTrigger = Command.make(
  "job/AddTrigger",
  { args: { name: Schema.String, kind: AddKind, config: Schema.Unknown } },
  ({ name, kind, config }) =>
    Effect.promise(async () => {
      const got = await addTrigger(name, kind, config)
      return got.ok
        ? JobPageMessage.MadeTrigger({ key: got.value.webhook ?? null })
        : JobPageMessage.Failed({ reason: got.reason })
    }),
)

const SetTrigger = Command.make(
  "job/SetTrigger",
  { args: { id: Schema.String, enabled: Schema.Boolean } },
  ({ id, enabled }) => Effect.promise(async () => done(await updateTrigger(id, { enabled }))),
)

const RemoveTrigger = Command.make("job/RemoveTrigger", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => done(await removeTrigger(id))),
)

const Rotate = Command.make("job/Rotate", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await rotateWebhook(id)
    return got.ok
      ? JobPageMessage.MadeTrigger({ key: got.value.webhook })
      : JobPageMessage.Failed({ reason: got.reason })
  }),
)

const Copy = Command.make("job/Copy", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(async () => {
    try {
      await globalThis.navigator.clipboard.writeText(text)
      return JobPageMessage.Copied()
    } catch {
      return JobPageMessage.Failed({ reason: "The browser would not copy it." })
    }
  }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

/** A webhook's whole address, on the server this page came from. */
const hookUrl = (path: string) => `${globalThis.location?.origin ?? ""}${path}`

const Model = Schema.Struct({
  job: Schema.NullOr(JobView),
  gone: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  inputOpen: Schema.Boolean,
  input: Schema.String,
  running: Schema.Boolean,
  deleting: Schema.Boolean,
  adding: Schema.Boolean,
  addKind: AddKind,
  when: When,
  cron: Schema.String,
  zone: Schema.String,
  once: Schema.String,
  every: Schema.String,
  event: EventName,
  matchKey: Schema.String,
  matchValue: Schema.String,
  /** A webhook's key, shown once: as it is made or rotated. */
  key: Schema.NullOr(WebhookKey),
  copied: Schema.Boolean,
})
type Model = typeof Model.Type

/** What the add form makes, or why not. */
const configOf = (model: Model): { readonly config: unknown } | { readonly error: string } => {
  if (model.addKind === "webhook") return { config: {} }
  if (model.addKind === "event") {
    const key = model.matchKey.trim()
    const value = model.matchValue.trim()
    return {
      config: {
        event: model.event,
        ...(key !== "" && value !== "" ? { match: { [key]: value } } : {}),
      },
    }
  }
  if (model.when === "cron") {
    if (model.cron.trim().split(/\s+/).length !== 5) return { error: "A cron is five fields." }
    return { config: { cron: model.cron.trim(), time_zone: model.zone.trim() || "UTC" } }
  }
  if (model.when === "once") {
    const at = Date.parse(model.once)
    if (Number.isNaN(at)) return { error: "Pick a date and time." }
    return { config: { once_at: new Date(at).toISOString() } }
  }
  const seconds = Number(model.every)
  if (!Number.isFinite(seconds) || seconds < 10) return { error: "Every is 10 seconds or more." }
  return { config: { every_seconds: seconds } }
}

/** When a schedule fires next, in a line's middle: "fires tomorrow 03:00". */
const firesAt = (now: number, at: number) =>
  `fires ${when(now, at).replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())}`

/**
 * A job: its steps as they run (a parallel group side by side), what fires
 * it, the secrets it reads, and its last runs; Run now, on or off, edit, delete.
 */
export const JobPage = Html.component({
  name: "JobPage",
  props: Schema.Struct({ name: Schema.String, now: Schema.Number }),
  model: Model,
  message: JobPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      job: null,
      gone: false,
      error: null,
      inputOpen: false,
      input: "",
      running: false,
      deleting: false,
      adding: false,
      addKind: "schedule",
      when: "cron",
      cron: "0 3 * * *",
      zone: browserZone() || "UTC",
      once: "",
      every: "3600",
      event: "agent_idle",
      matchKey: "repo",
      matchValue: "",
      key: null,
      copied: false,
    }).run(Load.make({ name: $.props.name })),
  update: {
    Ticked: ($) => $.run(Load.make({ name: $.props.name })),
    Loaded: ($, { job }) => $.evolve({ job, error: null }),
    Gone: ($) => $.evolve({ gone: true }),
    Failed: ($, { reason }) => $.evolve({ error: reason, running: false }),
    Changed: ($) => $.run(Load.make({ name: $.props.name })),
    ToggledJob: ($, { enabled }) =>
      $.evolve({ job: (job) => (job === null ? null : { ...job, enabled }) }).run(
        SetJob.make({ name: $.props.name, enabled }),
      ),
    ClickedRun: ($) => {
      const read = inputOf($.model.inputOpen ? $.model.input : "")
      if ("error" in read) return $.evolve({ error: read.error })
      return $.evolve({ running: true, error: null }).run(
        Run.make({ name: $.props.name, input: read.input ?? null }),
      )
    },
    ToggledInput: ($) => $.evolve({ inputOpen: (open) => !open }),
    Typed: ($, { field, value }) => $.evolve({ [field]: value } as Partial<Model>),
    Started: ($, { run }) => $.evolve({ running: false }).run(go(runRoute(run))),
    ClickedRetry: ($, { run }) => $.evolve({ error: null }).run(Retry.make({ run })),
    ClickedDelete: ($) => $.evolve({ deleting: true }),
    ClickedKeep: ($) => $.evolve({ deleting: false }),
    ConfirmedDelete: ($) => $.run(Delete.make({ name: $.props.name })),
    Deleted: ($) => $.run(go(jobsRoute())),
    ToggledAdd: ($) => $.evolve({ adding: (open) => !open, error: null }),
    PickedAdd: ($, { kind }) => $.evolve({ addKind: kind }),
    PickedWhen: ($, { when }) => $.evolve({ when }),
    PickedEvent: ($, { event }) => $.evolve({ event }),
    SubmittedTrigger: ($) => {
      const made = configOf($.model)
      if ("error" in made) return $.evolve({ error: made.error })
      return $.evolve({ error: null }).run(
        AddTrigger.make({ name: $.props.name, kind: $.model.addKind, config: made.config }),
      )
    },
    MadeTrigger: ($, { key }) =>
      $.evolve({ adding: false, key, copied: false }).run(Load.make({ name: $.props.name })),
    ToggledTrigger: ($, { id, enabled }) => $.run(SetTrigger.make({ id, enabled })),
    ClickedRemoveTrigger: ($, { id }) => $.run(RemoveTrigger.make({ id })),
    ClickedRotate: ($, { id }) => $.run(Rotate.make({ id })),
    ClickedCopy: ($, { text }) => $.run(Copy.make({ text })),
    Copied: ($) => $.evolve({ copied: true }),
    DismissedKey: ($) => $.evolve({ key: null, copied: false }),
  },
  subscriptions: () => [
    Subscription.make("job-page", "3 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => JobPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { name, now } = h.props
    const job = model.job
    const back = { href: href(jobsRoute()), label: "Jobs" }
    if (model.gone)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title: name, back }),
          h.div
            .class(bodyClass)
            .children(
              h.p
                .class("text-13 text-muted")
                .children(`There is no job ${name}. It was deleted or renamed.`),
              ButtonLink(h, href(jobsRoute()), { label: "Back to Jobs" }),
            ),
        )
    if (job === null)
      return h.div
        .class(pageClass)
        .children(
          Bar(h, { title: name, back }),
          h.div
            .class(bodyClass)
            .children(Problem(h, model.error), Skeleton(h, { label: "Loading the job…", rows: 4 })),
        )
    const spec = specFrom(job.spec)

    const card = (step: LeafStep, n: number) => {
      const retries = typeof step.retries === "number" ? step.retries : 0
      return h.div
        .key(step.name)
        .class(
          "job-step flex min-w-0 flex-1 flex-col gap-1 rounded-surface border border-line bg-fill px-3 py-2",
        )
        .children(
          h.div
            .class("flex min-w-0 items-center gap-2")
            .children(
              h.span.class("font-mono text-11 tabular text-muted").children(String(n)),
              h.span.class("truncate-1 text-13 font-medium text-strong").children(step.name),
              h.span
                .class("ml-auto flex-none")
                .children(Tag(h, kindLabels[step.kind] ?? step.kind)),
            ),
          h.code
            .class("truncate-1 font-mono text-12 text-muted")
            .attr("title", stepLine(step))
            .children(stepLine(step) || " "),
          (retries > 0 || Array.isArray(step.secrets)) &&
            h.div
              .class("flex flex-wrap gap-2 text-11 text-muted")
              .children(
                retries > 0 && h.span.children(`retries ${retries}`),
                Array.isArray(step.secrets) &&
                  h.span.children(`secrets ${(step.secrets as Array<string>).join(", ")}`),
              ),
        )
    }
    let n = 0
    const stepRows = spec.steps.map((step: Step, index) => {
      const arrow =
        index > 0 &&
        h.div
          .class("job-arrow pl-4 text-12 leading-none text-muted")
          .attr("aria-hidden", "true")
          .children("↓")
      if (step.kind === "parallel")
        return h.div
          .key(step.name)
          .class("flex flex-col gap-1")
          .children(
            arrow,
            h.div
              .class("job-parallel flex flex-col gap-1 rounded-surface border border-faint p-2")
              .children(
                h.span
                  .class("font-label text-11 font-bold uppercase tracking-label text-muted")
                  .children(`${step.name} · side by side`),
                h.div
                  .class("flex min-w-0 gap-2 max-md:flex-col")
                  .children(step.steps.map((one) => card(one, ++n))),
              ),
          )
      return h.div.key(step.name).class("flex flex-col gap-1").children(arrow, card(step, ++n))
    })

    const triggerRow = (trigger: Trigger) =>
      h.div
        .key(trigger.id)
        .class(
          "job-trigger flex flex-col gap-1 border-b border-line py-2 last:border-b-0",
          !trigger.enabled && "text-muted",
        )
        .children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            h.span
              .class("min-w-0 flex-1 truncate-1 text-13 text-strong")
              .children(triggerLine(trigger)),
            SwitchBare(h, {
              on: trigger.enabled,
              label: "Trigger on",
              message: JobPageMessage.ToggledTrigger({ id: trigger.id, enabled: !trigger.enabled }),
            }),
          ),
          trigger.kind === "schedule" &&
            h.span
              .class("text-12 text-muted")
              .children(
                trigger.next_fire === null ? "No next firing" : firesAt(now, trigger.next_fire),
                typeof (trigger.config as { cron?: unknown }).cron === "string" &&
                  h.span
                    .class("ml-2 font-mono")
                    .children(`· ${(trigger.config as { cron: string }).cron}`),
              ),
          trigger.kind === "webhook" &&
            h.div
              .class("flex min-w-0 items-center gap-2")
              .children(
                h.code
                  .class("min-w-0 flex-1 truncate-1 font-mono text-12 text-muted")
                  .children(`POST /hooks/jobs/${trigger.id}`),
                Button(h, { kind: "link", label: "Copy URL" }).on(
                  "click",
                  JobPageMessage.ClickedCopy({ text: hookUrl(`/hooks/jobs/${trigger.id}`) }),
                ),
                Button(h, { kind: "link", label: "New key" }).on(
                  "click",
                  JobPageMessage.ClickedRotate({ id: trigger.id }),
                ),
              ),
          h.div
            .class("flex gap-3")
            .children(
              Button(h, { kind: "link", label: "Remove", hook: "trigger-remove" }).on(
                "click",
                JobPageMessage.ClickedRemoveTrigger({ id: trigger.id }),
              ),
            ),
        )

    const addForm = () =>
      h.form
        .class("trigger-add flex flex-col gap-3 border-t border-line pt-3")
        .attr("novalidate", "")
        .on("submit", JobPageMessage.SubmittedTrigger(), { preventDefault: true })
        .children(
          Segmented(h, {
            label: "Kind",
            items: (["schedule", "webhook", "event"] as const).map((kind) => ({
              label: kind[0]!.toUpperCase() + kind.slice(1),
              on: model.addKind === kind,
              message: JobPageMessage.PickedAdd({ kind }),
            })),
          }),
          model.addKind === "schedule" &&
            h.div.class("flex flex-col gap-2").children(
              Segmented(h, {
                label: "When",
                items: [
                  {
                    label: "Cron",
                    on: model.when === "cron",
                    message: JobPageMessage.PickedWhen({ when: "cron" }),
                  },
                  {
                    label: "Once",
                    on: model.when === "once",
                    message: JobPageMessage.PickedWhen({ when: "once" }),
                  },
                  {
                    label: "Every",
                    on: model.when === "every",
                    message: JobPageMessage.PickedWhen({ when: "every" }),
                  },
                ],
              }),
              model.when === "cron" && [
                h.input
                  .class(fieldClass("font-mono"))
                  .attr("aria-label", "Cron")
                  .attr("placeholder", "30 7 * * 1-5")
                  .value(model.cron)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "cron", value })),
                h.input
                  .class(fieldClass("font-mono"))
                  .attr("aria-label", "Time zone")
                  .attr("placeholder", "America/Los_Angeles")
                  .value(model.zone)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "zone", value })),
                h.span
                  .class("text-12 text-muted")
                  .children(
                    model.cron.trim().split(/\s+/).length === 5
                      ? describeCron(model.cron)
                      : "Five fields: minute hour day month weekday.",
                  ),
              ],
              model.when === "once" &&
                h.input
                  .class(fieldClass())
                  .attr("type", "datetime-local")
                  .attr("aria-label", "At")
                  .value(model.once)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "once", value })),
              model.when === "every" && [
                h.input
                  .class(fieldClass("font-mono"))
                  .attr("inputmode", "numeric")
                  .attr("aria-label", "Every, in seconds")
                  .value(model.every)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "every", value })),
                h.span
                  .class("text-12 text-muted")
                  .children(
                    Number(model.every) >= 10
                      ? `Every ${elapsed(Number(model.every) * 1000)}`
                      : "Seconds, 10 or more.",
                  ),
              ],
            ),
          model.addKind === "webhook" &&
            h.p
              .class("text-12 text-muted")
              .children(
                "A POST to its address with its key starts a run, the body as the run's input. The key shows once.",
              ),
          model.addKind === "event" &&
            h.div.class("flex flex-col gap-2").children(
              h.select
                .class(fieldClass())
                .attr("aria-label", "Event")
                .value(model.event)
                .on("change", ({ value }) =>
                  JobPageMessage.PickedEvent({ event: value as typeof EventName.Type }),
                )
                .children(
                  h.option
                    .key("agent_idle")
                    .attr("value", "agent_idle")
                    .children("An agent finishes"),
                  h.option.key("run_ended").attr("value", "run_ended").children("A job's run ends"),
                  h.option
                    .key("bot_message")
                    .attr("value", "bot_message")
                    .children("A bot gets a message"),
                ),
              h.div.class("flex gap-2").children(
                h.select
                  .class(fieldClass("max-w-trunc flex-none"))
                  .attr("aria-label", "Only when")
                  .value(model.matchKey)
                  .on("change", ({ value }) => JobPageMessage.Typed({ field: "matchKey", value }))
                  .children(
                    ...["repo", "title", "job", "status", "bot"].map((key) =>
                      h.option.key(key).attr("value", key).children(key),
                    ),
                  ),
                h.input
                  .class(fieldClass())
                  .attr("aria-label", "Is")
                  .attr("placeholder", "any")
                  .value(model.matchValue)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "matchValue", value })),
              ),
            ),
          h.div
            .class("flex gap-2")
            .children(
              Button(h, { kind: "primary", type: "submit", label: "Add trigger" }),
              Button(h, { kind: "quiet", label: "Cancel" }).on(
                "click",
                JobPageMessage.ToggledAdd(),
              ),
            ),
        )

    const keyNotice = () =>
      model.key !== null &&
      h.div
        .class(
          "webhook-key flex flex-col gap-2 rounded-surface border border-accent bg-accent-tint p-3",
        )
        .attr("role", "status")
        .children(
          h.span
            .class("text-13 font-medium text-strong")
            .children("The webhook's key, shown this once"),
          h.code.class("wrap-anywhere font-mono text-12 text-strong").children(model.key.key),
          h.span
            .class("text-12 text-muted")
            .children(`POST ${hookUrl(model.key.path)} with authorization: Bearer <key>.`),
          h.div
            .class("flex gap-3")
            .children(
              Button(h, { label: model.copied ? "Copied" : "Copy key" }).on(
                "click",
                JobPageMessage.ClickedCopy({ text: model.key.key }),
              ),
              Button(h, { kind: "quiet", label: "I have saved it" }).on(
                "click",
                JobPageMessage.DismissedKey(),
              ),
            ),
        )

    const secrets = job.secrets ?? []
    const side = h.div
      .class("job-side flex w-field max-w-full flex-none flex-col gap-4 max-lg:w-full")
      .children(
        Panel(
          h,
          {
            title: "Triggers",
            hook: "job-triggers",
            actions: [
              !model.adding &&
                Button(h, { kind: "link", label: "Add", hook: "trigger-add-open" }).on(
                  "click",
                  JobPageMessage.ToggledAdd(),
                ),
            ],
          },
          keyNotice(),
          job.triggers.length === 0 && !model.adding
            ? h.p
                .class("text-13 text-muted")
                .children("Runs only by hand. Add a schedule, a webhook or an event.")
            : h.div.class("flex flex-col").children(job.triggers.map(triggerRow)),
          model.adding && addForm(),
        ),
        Panel(
          h,
          { title: "Secrets used", hook: "job-secrets" },
          secrets.length === 0
            ? h.p.class("text-13 text-muted").children("None.")
            : h.div
                .class("flex flex-wrap gap-2")
                .children(
                  secrets.map((one) =>
                    h.code.key(one).class("font-mono text-12 text-strong").children(one),
                  ),
                ),
          h.a
            .class(
              "text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent",
            )
            .attr("href", href(settingsRoute("secrets")))
            .children("Settings › Secrets"),
        ),
        Panel(
          h,
          { title: "Limits", hook: "job-limits" },
          h.p
            .class("text-13 text-ink")
            .children(
              [
                spec.one_at_a_time ? "One run at a time" : "Runs side by side",
                spec.timeout_seconds === undefined
                  ? "no timeout"
                  : `timeout ${elapsed(spec.timeout_seconds * 1000)}`,
                `revision ${job.revision}`,
              ].join(" · "),
            ),
          h.p
            .class("text-12 text-muted")
            .children(
              `Made by ${job.owner_kind === "person" ? "you" : `${job.owner_kind} ${job.owner}`}.`,
            ),
        ),
      )

    return h.div.class(pageClass, "job-page").children(
      Bar(h, {
        title: job.name,
        back,
        meta: [job.enabled ? "on" : "off", `${leavesOf(spec).length} steps`],
        controls: [
          SwitchBare(h, {
            on: job.enabled,
            label: job.enabled ? "On: its triggers fire" : "Off: only by hand",
            message: JobPageMessage.ToggledJob({ enabled: !job.enabled }),
          }),
          Button(h, {
            kind: "quiet",
            label: model.inputOpen ? "No input" : "Input…",
            hook: "job-input-toggle",
          }).on("click", JobPageMessage.ToggledInput()),
          Button(h, {
            kind: "primary",
            label: model.running ? "Starting…" : "Run now",
            icon: "start",
            pending: model.running,
            hook: "job-run-now",
          }).on("click", JobPageMessage.ClickedRun()),
          ButtonLink(h, href(jobEditRoute(job.name)), { label: "Edit", hook: "job-edit" }),
        ],
      }),
      h.div.class(bodyClass).children(
        job.description !== "" &&
          h.p.class("max-w-prose text-13 text-ink").children(job.description),
        Problem(h, model.error),
        model.inputOpen &&
          h.div.class("flex flex-col gap-2").children(
            h.textarea
              .class(areaClass("font-mono"))
              .attr("rows", "4")
              .attr("aria-label", "The run's input, as JSON")
              .attr("placeholder", '{"branch": "main"}')
              .value(model.input)
              .on("input", ({ value }) => JobPageMessage.Typed({ field: "input", value })),
            h.span
              .class("text-12 text-muted")
              .children("Its steps read it as {{input}} and {{input.field}}."),
          ),
        h.div.class("flex min-w-0 gap-4 max-lg:flex-col").children(
          h.div.class("flex min-w-0 flex-1 flex-col gap-4").children(
            Panel(
              h,
              { title: "Steps", hook: "job-steps" },
              stepRows.length === 0
                ? h.p.class("text-13 text-muted").children("No steps.")
                : h.div.class("flex flex-col gap-1").children(stepRows),
            ),
            Panel(
              h,
              {
                title: "Recent runs",
                hook: "job-runs",
                flush: true,
                actions: [
                  ButtonLink(h, href(jobsRoute("runs")), { kind: "link", label: "All runs" }),
                ],
              },
              job.recent.length === 0
                ? h.p.class("p-panel text-13 text-muted").children("Never run.")
                : h.div.class("flex flex-col").children(
                    job.recent.map((run) =>
                      RunLine(h, run, now, {
                        showJob: false,
                        actions: [
                          run.status === "failed" &&
                            Button(h, { kind: "link", label: "Retry" }).on(
                              "click",
                              JobPageMessage.ClickedRetry({ run: run.id }),
                            ),
                        ],
                      }),
                    ),
                  ),
            ),
          ),
          side,
        ),
        PanelStack(
          h,
          Panel(
            h,
            { title: "Delete", hook: "job-delete" },
            model.deleting
              ? h.div
                  .class("flex flex-wrap items-center gap-2")
                  .children(
                    h.span
                      .class("text-13 text-ink")
                      .children(`Delete ${job.name}, its triggers and its runs' history?`),
                    Button(h, { kind: "danger", label: "Delete", hook: "job-delete-confirm" }).on(
                      "click",
                      JobPageMessage.ConfirmedDelete(),
                    ),
                    Button(h, { kind: "quiet", label: "Keep" }).on(
                      "click",
                      JobPageMessage.ClickedKeep(),
                    ),
                  )
              : h.div
                  .class("flex items-center gap-3")
                  .children(
                    h.span
                      .class("text-13 text-muted")
                      .children("Its triggers and its runs' history go with it."),
                    Button(h, { kind: "danger", label: "Delete job…" }).on(
                      "click",
                      JobPageMessage.ClickedDelete(),
                    ),
                  ),
          ),
        ),
      ),
    )
  },
})
