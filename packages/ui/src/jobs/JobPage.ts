// A job: its Overview (its last and recent runs, its shape as its last run
// went, what it is for, what fires it, the secrets and packages it uses, its
// alerts and limits), its own UI, its Runs, its Triggers, its Code (each of its
// files in an editor, its packages, secrets and default input) and its Settings.
import { Command, Component, Mount, Router, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { browserZone } from "../domain/schedule.ts"
import { describeCron, elapsed, when } from "../domain/time.ts"
import {
  AppRoute,
  href,
  JobTab,
  jobRoute,
  jobsRoute,
  runRoute,
  settingsRoute,
  webhookRoute,
} from "../routes.ts"
import { listWebhooks } from "../webhooks/client.ts"
import { Bar } from "../ui.ts"
import { Button, buttonClass, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Modal } from "../ui/Modal.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SwitchBare } from "../ui/Switch.ts"
import {
  addAlertRule,
  addTrigger,
  AlertChannel,
  AlertRule,
  deleteJob,
  getJob,
  getRun,
  HookAuth,
  type HookTest,
  JobAlertRule,
  type JobChange,
  type JobSettings,
  JobView,
  listAlertChannels,
  listAlertRules,
  listSecretNames,
  readRunLog,
  removeAlertRule,
  removeTrigger,
  restartService,
  retryRun,
  rotateWebhook,
  RunDetail,
  ShapeStep,
  StepRow,
  runJob,
  testWebhook,
  type Trigger,
  updateJob,
  updateTrigger,
  WebhookKey,
} from "./client.ts"
import { CodeEditor, type CodeEvent } from "./editor.ts"
import { bodyClass, pageClass, pretty, Problem, RunLine } from "./parts.ts"
import { JobUi } from "./JobUi.ts"
import { RunsList } from "./RunsList.ts"
import {
  cardState,
  changedFiles,
  dependenciesOf,
  fileLanguage,
  filePaths,
  inputOf,
  mainFile,
  triggerLine,
  uiFile,
  uiFrom,
  uiLanguage,
  uiText,
} from "./spec.ts"

const Tab = Schema.Literals(["overview", ...JobTab.literals])
type Tab = typeof Tab.Type
const AddKind = Schema.Literals(["schedule", "webhook", "event"])
const When = Schema.Literals(["cron", "once", "every"])
const EventName = Schema.Literals(["agent_idle", "run_ended", "ask_changed"])
const AlertWhen = Schema.Literals(["failed", "no_success", "longer_than"])
const Field = Schema.Literals([
  "cron",
  "zone",
  "once",
  "every",
  "matchKey",
  "matchValue",
  "input",
  "draftInput",
  "depName",
  "depVersion",
  "name",
  "description",
  "timeout",
  "retries",
  "retryBackoff",
  "alertAmount",
])
type Field = typeof Field.Type

/** A job's run-level retries, as its Limits panel says them. */
const retriesSummary = (settings: JobSettings): string =>
  (settings.retries ?? 0) === 0
    ? "no retries"
    : `${settings.retries} ${settings.retries === 1 ? "retry" : "retries"}, the first after ${elapsed((settings.retry_backoff_seconds ?? 30) * 1000)}`

export const JobPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  Loaded: { job: JobView },
  LoadedLast: { detail: RunDetail, log: Schema.String },
  LoadedExtras: {
    rules: Schema.Array(JobAlertRule),
    channels: Schema.Array(AlertChannel),
    secrets: Schema.Array(Schema.String),
    webhooks: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  },
  Gone: { reason: Schema.String },
  Failed: { reason: Schema.String },
  Changed: {},
  ToggledJob: { enabled: Schema.Boolean },
  ClickedRun: {},
  ClickedRestart: {},
  Restarted: { job: JobView },
  ClosedRun: {},
  SubmittedRun: {},
  Typed: { field: Field, value: Schema.String },
  Started: { run: Schema.String },
  ClickedRetry: { run: Schema.String },
  // Code
  Edited: { code: Schema.String },
  EditedFile: { path: Schema.String, code: Schema.String },
  EditedUi: { code: Schema.String },
  PickedFile: { file: Schema.String },
  EditorRefused: { reason: Schema.String },
  ClickedSave: {},
  ClickedTest: {},
  ClickedRevert: {},
  Saved: { job: JobView },
  AddedDep: {},
  RemovedDep: { name: Schema.String },
  SetDep: { name: Schema.String, version: Schema.String },
  AddedSecret: { name: Schema.String },
  RemovedSecret: { name: Schema.String },
  AddedHook: { id: Schema.String },
  RenamedHook: { at: Schema.Number, as: Schema.String },
  RemovedHook: { at: Schema.Number },
  // Settings
  ToggledOneAtATime: {},
  ClickedSaveSettings: {},
  ClickedDelete: {},
  ClickedKeep: {},
  ConfirmedDelete: {},
  Deleted: {},
  Renamed: { name: Schema.String },
  // Triggers
  ToggledAdd: {},
  PickedAdd: { kind: AddKind },
  PickedWhen: { when: When },
  PickedEvent: { event: EventName },
  SubmittedTrigger: {},
  MadeTrigger: { key: Schema.NullOr(WebhookKey) },
  ToggledTrigger: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRemoveTrigger: { id: Schema.String },
  ClickedRotate: { id: Schema.String },
  PickedAddAuth: { auth: HookAuth },
  PickedAuth: { id: Schema.String, auth: HookAuth },
  ClickedTestHook: { id: Schema.String },
  TestedHook: { id: Schema.String, ok: Schema.Boolean, text: Schema.String },
  ClickedCopy: { text: Schema.String },
  Copied: {},
  DismissedKey: {},
  // Alerts
  ToggledAlertAdd: {},
  PickedAlertWhen: { when: AlertWhen },
  PickedAlertChannel: { id: Schema.Number },
  ToggledAlertAny: {},
  SubmittedAlert: {},
  ClickedRemoveAlert: { id: Schema.String },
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

const LoadLast = Command.make("job/LoadLast", { args: { run: Schema.String } }, ({ run }) =>
  Effect.promise(async () => {
    const [detail, log] = await Promise.all([getRun(run), readRunLog(run)])
    return detail.ok
      ? JobPageMessage.LoadedLast({ detail: detail.value, log: log.ok ? log.value.log : "" })
      : JobPageMessage.Changed()
  }),
)

const LoadExtras = Command.make("job/LoadExtras", {}, () =>
  Effect.promise(async () => {
    const [rules, channels, secrets, webhooks] = await Promise.all([
      listAlertRules(),
      listAlertChannels(),
      listSecretNames(),
      listWebhooks(),
    ])
    return JobPageMessage.LoadedExtras({
      rules: rules.ok ? rules.value.rules : [],
      channels: channels.ok ? channels.value.channels : [],
      // One name may be both a kept secret and a linked vault's: the picker lists it once.
      secrets: secrets.ok ? [...new Set(secrets.value.secrets.map((one) => one.name))] : [],
      webhooks: webhooks.ok
        ? webhooks.value.webhooks
            .filter((one) => one.kind === "webhook")
            .map(({ id, name }) => ({ id, name }))
        : [],
    })
  }),
)

const done = (got: { ok: boolean; reason?: string }) =>
  got.ok ? JobPageMessage.Changed() : JobPageMessage.Failed({ reason: got.reason ?? "" })

const Change = Command.make(
  "job/Change",
  { args: { name: Schema.String, change: Schema.Unknown } },
  ({ name, change }) =>
    Effect.promise(async () => done(await updateJob(name, change as JobChange))),
)

const Save = Command.make(
  "job/Save",
  { args: { name: Schema.String, change: Schema.Unknown } },
  ({ name, change }) =>
    Effect.promise(async () => {
      const got = await updateJob(name, change as JobChange)
      if (!got.ok) return JobPageMessage.Failed({ reason: got.reason })
      const { job, rejected, rolled_back: undone, unhealthy } = got.value
      if (undone) {
        const reason = `It did not run well, so the version before is back: ${undone.error}`
        return JobPageMessage.Failed({ reason })
      }
      if (unhealthy) {
        const reason = `It saved, but does not run well: ${unhealthy.error}`
        return JobPageMessage.Failed({ reason })
      }
      return rejected
        ? JobPageMessage.Failed({
            reason: `It did not build, so nothing changed: ${rejected.error}`,
          })
        : JobPageMessage.Saved({ job })
    }),
)

const Rename = Command.make(
  "job/Rename",
  { args: { name: Schema.String, change: Schema.Unknown } },
  ({ name, change }) =>
    Effect.promise(async () => {
      const got = await updateJob(name, change as JobChange)
      return got.ok
        ? JobPageMessage.Renamed({ name: got.value.job.name })
        : JobPageMessage.Failed({ reason: got.reason })
    }),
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

const Restart = Command.make("job/Restart", { args: { name: Schema.String } }, ({ name }) =>
  Effect.promise(async () => {
    const got = await restartService(name)
    return got.ok
      ? JobPageMessage.Restarted({ job: got.value.job })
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
  { args: { name: Schema.String, kind: AddKind, config: Schema.Unknown, auth: HookAuth } },
  ({ name, kind, config, auth }) =>
    Effect.promise(async () => {
      const got = await addTrigger(name, kind, config, kind === "webhook" ? auth : undefined)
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

const SetAuth = Command.make(
  "job/SetAuth",
  { args: { id: Schema.String, auth: HookAuth } },
  ({ id, auth }) =>
    Effect.promise(async () => {
      const got = await updateTrigger(id, { auth })
      return got.ok
        ? JobPageMessage.MadeTrigger({ key: got.value.webhook ?? null })
        : JobPageMessage.Failed({ reason: got.reason })
    }),
)

/** A test send's answer as a line: its status, and the run it started or why not. */
const testedLine = (test: HookTest): string => {
  const body = (test.response ?? {}) as { run_id?: unknown; n?: unknown; error?: unknown }
  if (test.status === 202 && typeof body.run_id === "string")
    return `202 · started run #${String(body.n ?? "")}`.trim()
  return `${test.status} · ${typeof body.error === "string" ? body.error : JSON.stringify(test.response)}`
}

const TestHook = Command.make("job/TestHook", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await testWebhook(id)
    return got.ok
      ? JobPageMessage.TestedHook({
          id,
          ok: got.value.status === 202,
          text: testedLine(got.value),
        })
      : JobPageMessage.TestedHook({ id, ok: false, text: got.reason })
  }),
)

/** Each auth kind as a webhook's card and its add form name it. */
const authItems = [
  ["bearer", "Bearer key"],
  ["standard", "Standard Webhooks"],
  ["github", "GitHub"],
] as const

/** How a caller sends to a webhook of this kind, under its key notice. */
const authHow = (auth: HookAuth, url: string): string =>
  auth === "standard"
    ? `Sign each POST to ${url} as Standard Webhooks do with this secret: webhook-id, webhook-timestamp and webhook-signature. A webhook-id sent twice is refused.`
    : auth === "github"
      ? `Set ${url} as a GitHub webhook's payload URL (content type application/json) and this as its secret.`
      : `POST ${url} with authorization: Bearer <key>.`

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

const AddAlert = Command.make(
  "job/AddAlert",
  { args: { job: Schema.NullOr(Schema.String), rule: AlertRule, channel: Schema.Number } },
  ({ job, rule, channel }) =>
    Effect.promise(async () => {
      const got = await addAlertRule({
        ...(job === null ? {} : { job }),
        rule,
        channel_ids: [channel],
      })
      return got.ok
        ? JobPageMessage.ToggledAlertAdd()
        : JobPageMessage.Failed({ reason: got.reason })
    }),
)

const RemoveAlert = Command.make("job/RemoveAlert", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await removeAlertRule(id)
    return got.ok ? JobPageMessage.Changed() : JobPageMessage.Failed({ reason: got.reason })
  }),
)

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)
const replace = (route: AppRoute) => Router.replace(AppRoute, route).pipe(Command.asNoop)

/** A webhook's whole address, on the server this page came from. */
const hookUrl = (path: string) => `${globalThis.location?.origin ?? ""}${path}`

const Draft = Schema.Struct({
  code: Schema.String,
  codeBase: Schema.String,
  /** Its other files, by path. */
  files: Schema.Record(Schema.String, Schema.String),
  /** The files as they were when this draft was taken: as for uiBase, a save sends only what changed. */
  filesBase: Schema.Record(Schema.String, Schema.String),
  dependencies: Schema.Record(Schema.String, Schema.String),
  secrets: Schema.Array(Schema.String),
  /** The webhooks it pushes to, each under the script's name for it. */
  hooks: Schema.Array(Schema.Struct({ as: Schema.String, id: Schema.String })),
  input: Schema.String,
  /** Its UI as the Code tab edits it (uiText): "" for none. */
  ui: Schema.String,
  /**
   * The UI as it was when this draft was taken: a save sends the UI only when
   * the person changed it from this, so saving the script never puts back a UI
   * someone else changed meanwhile.
   */
  uiBase: Schema.String,
})
type Draft = typeof Draft.Type

const draftOf = (job: JobView): Draft => ({
  code: job.spec.code,
  codeBase: job.spec.code,
  files: { ...job.spec.files },
  filesBase: { ...job.spec.files },
  dependencies: { ...job.spec.dependencies },
  secrets: [...(job.spec.settings?.secrets ?? [])],
  hooks: Object.entries(job.spec.settings?.hooks ?? {}).map(([as, id]) => ({ as, id })),
  input:
    job.spec.settings?.input === undefined ? "" : JSON.stringify(job.spec.settings.input, null, 2),
  ui: uiText(job.spec.ui),
  uiBase: uiText(job.spec.ui),
})

/** A save's change from the Code tab: the script, its packages and settings, and its UI when that changed. */
const changeOf = (
  job: JobView,
  draft: Draft,
  input: unknown,
): { readonly change: JobChange } | { readonly error: string } => {
  const twice = draft.hooks.find(
    (one, at) => draft.hooks.findIndex((other) => other.as.trim() === one.as.trim()) < at,
  )
  if (twice !== undefined) return { error: `Two webhooks are called ${twice.as.trim()}.` }
  const files = changedFiles(draft.files, draft.filesBase)
  const code = draft.code !== draft.codeBase
  const theirs = [
    ...(code && job.spec.code !== draft.codeBase ? [mainFile] : []),
    ...Object.keys(files).filter((path) => job.spec.files?.[path] !== draft.filesBase[path]),
  ]
  if (theirs.length > 0)
    return {
      error: `${theirs.join(", ")} changed since you began. Copy your edit, then Revert to see it.`,
    }
  const change: JobChange = {
    ...(code ? { code: draft.code } : {}),
    ...(Object.keys(files).length === 0 ? {} : { files }),
    dependencies: draft.dependencies,
    settings: settingsOf(job, draft, input),
  }
  if (draft.ui === draft.uiBase) return { change }
  const read = uiFrom(draft.ui)
  return "error" in read ? read : { change: { ...change, ui: read.ui } }
}

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b)

const Model = Schema.Struct({
  job: Schema.NullOr(JobView),
  gone: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** Run now was pressed: the box that asks for the run's input is open. */
  asking: Schema.Boolean,
  inputError: Schema.NullOr(Schema.String),
  input: Schema.String,
  running: Schema.Boolean,
  last: Schema.NullOr(Schema.Struct({ detail: RunDetail, log: Schema.String })),
  rules: Schema.Array(JobAlertRule),
  channels: Schema.Array(AlertChannel),
  secretNames: Schema.Array(Schema.String),
  webhooks: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  // Code
  draft: Schema.NullOr(Draft),
  epoch: Schema.Number,
  /** The file the Code tab's editor shows: its path, or uiFile. */
  file: Schema.String,
  saving: Schema.Boolean,
  testAfterSave: Schema.Boolean,
  editorError: Schema.NullOr(Schema.String),
  depName: Schema.String,
  depVersion: Schema.String,
  draftInput: Schema.String,
  // Settings
  name: Schema.String,
  description: Schema.String,
  oneAtATime: Schema.Boolean,
  timeout: Schema.String,
  retries: Schema.String,
  retryBackoff: Schema.String,
  deleting: Schema.Boolean,
  // Triggers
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
  key: Schema.NullOr(WebhookKey),
  copied: Schema.Boolean,
  addAuth: HookAuth,
  /** The webhook a test send is going to. */
  testing: Schema.NullOr(Schema.String),
  /** The last test send's answer. */
  tested: Schema.NullOr(
    Schema.Struct({ id: Schema.String, ok: Schema.Boolean, text: Schema.String }),
  ),
  // Alerts
  alertAdding: Schema.Boolean,
  alertWhen: AlertWhen,
  alertAmount: Schema.String,
  alertChannel: Schema.NullOr(Schema.Number),
  alertAny: Schema.Boolean,
})
type Model = typeof Model.Type

/** What the add-trigger form makes, or why not. */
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

/** A name a script can have for a webhook: `shop-orders` is SHOP_ORDERS. */
export const bindingFor = (name: string, taken: ReadonlyArray<string>): string => {
  const word =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "HOOK"
  const base = /^\d/.test(word) ? `HOOK_${word}` : word
  let as = base
  for (let n = 2; taken.includes(as); n++) as = `${base}_${n}`
  return as
}

/** The settings a save keeps: what the job had, with the Code tab's secrets, webhooks and input. */
const settingsOf = (job: JobView, draft: Draft, input: unknown) => {
  const { secrets: _secrets, hooks: _hooks, input: _input, ...rest } = job.spec.settings ?? {}
  return {
    ...rest,
    ...(draft.secrets.length > 0 ? { secrets: draft.secrets } : {}),
    ...(draft.hooks.length > 0
      ? { hooks: Object.fromEntries(draft.hooks.map(({ as, id }) => [as.trim(), id])) }
      : {}),
    ...(input === undefined ? {} : { input }),
  }
}

/** When a schedule fires next, in a line's middle: "fires tomorrow 03:00". */
const firesAt = (now: number, at: number) =>
  `fires ${when(now, at).replace(/^(Today|Tomorrow|Yesterday)/, (word) => word.toLowerCase())}`

const ruleWords = (rule: AlertRule) =>
  rule.when === "failed"
    ? "a run fails"
    : rule.when === "no_success"
      ? `no success in ${rule.hours}h`
      : `a run goes past ${rule.minutes}m`

const JobShape = Mount.make(
  "JobShape",
  { args: { shape: Schema.Array(ShapeStep), steps: Schema.Array(StepRow) } },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function* () {
      const graph = yield* Effect.tryPromise(() => import("./flow.ts")).pipe(
        Effect.catch(() => Effect.succeed(null)),
      )
      if (!graph) {
        node.textContent = "Could not load the graph. Reload to try again."
        node.dataset.ready = ""
        node.style.minHeight = ""
        return Component.noop
      }
      const root = graph.openFlow(node)
      yield* Effect.addFinalizer(() => Effect.sync(() => root.unmount()))
      yield* Stream.runForEach(changes, (args) => Effect.sync(() => root.render(args)))
      return Component.noop
    }).pipe(Effect.scoped),
)

const uiEditorMessage = (event: CodeEvent): JobPageMessage =>
  event._tag === "Changed"
    ? JobPageMessage.EditedUi({ code: event.code })
    : event._tag === "Save"
      ? JobPageMessage.ClickedSave()
      : JobPageMessage.EditorRefused({ reason: event.reason })

const editorMessage =
  (path: string) =>
  (event: CodeEvent): JobPageMessage =>
    event._tag === "Changed"
      ? path === mainFile
        ? JobPageMessage.Edited({ code: event.code })
        : JobPageMessage.EditedFile({ path, code: event.code })
      : event._tag === "Save"
        ? JobPageMessage.ClickedSave()
        : JobPageMessage.EditorRefused({ reason: event.reason })

export const JobPage = Html.component({
  name: "JobPage",
  props: Schema.Struct({ name: Schema.String, tab: Tab, now: Schema.Number }),
  model: Model,
  message: JobPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      job: null,
      gone: false,
      error: null,
      asking: false,
      inputError: null,
      input: "",
      running: false,
      last: null,
      rules: [],
      channels: [],
      secretNames: [],
      webhooks: [],
      draft: null,
      epoch: 0,
      file: mainFile,
      saving: false,
      testAfterSave: false,
      editorError: null,
      depName: "",
      depVersion: "",
      draftInput: "",
      name: "",
      description: "",
      oneAtATime: false,
      timeout: "",
      retries: "",
      retryBackoff: "",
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
      addAuth: "bearer",
      testing: null,
      tested: null,
      alertAdding: false,
      alertWhen: "failed",
      alertAmount: "24",
      alertChannel: null,
      alertAny: false,
    })
      .run(Load.make({ name: $.props.name }))
      .run(LoadExtras.make()),
  update: {
    Ticked: ($) => $.run(Load.make({ name: $.props.name })),
    Loaded: ($, { job }) => {
      // The drafts follow the job until the person changes one.
      const fresh = draftOf(job)
      const before = $.model.job === null ? null : draftOf($.model.job)
      const keep =
        $.model.draft !== null &&
        before !== null &&
        (!sameDraft($.model.draft, before) || $.model.draftInput !== before.input)
      const first = $.model.job === null
      const next = $.evolve({
        job,
        error: $.model.saving ? $.model.error : null,
        draft: keep ? $.model.draft : fresh,
        draftInput: keep ? $.model.draftInput : fresh.input,
        epoch:
          keep ||
          ($.model.draft !== null &&
            $.model.draft.code === fresh.code &&
            JSON.stringify($.model.draft.files) === JSON.stringify(fresh.files) &&
            $.model.draft.ui === fresh.ui)
            ? $.model.epoch
            : $.model.epoch + 1,
        ...(first
          ? {
              name: job.name,
              description: job.description,
              oneAtATime: job.spec.settings?.one_at_a_time === true,
              timeout:
                job.spec.settings?.timeout_seconds === undefined
                  ? ""
                  : String(job.spec.settings.timeout_seconds),
              retries:
                job.spec.settings?.retries === undefined ? "" : String(job.spec.settings.retries),
              retryBackoff:
                job.spec.settings?.retry_backoff_seconds === undefined
                  ? ""
                  : String(job.spec.settings.retry_backoff_seconds),
            }
          : {}),
      })
      const last = job.recent[0]
      return last === undefined ? next : next.run(LoadLast.make({ run: last.id }))
    },
    LoadedLast: ($, { detail, log }) => $.evolve({ last: { detail, log } }),
    LoadedExtras: ($, { rules, channels, secrets, webhooks }) =>
      $.evolve({
        rules,
        channels,
        secretNames: secrets,
        webhooks,
        alertChannel: $.model.alertChannel ?? channels[0]?.id ?? null,
      }),
    Gone: ($) => $.evolve({ gone: true }),
    Failed: ($, { reason }) =>
      $.evolve({ error: reason, running: false, saving: false, testAfterSave: false }),
    Changed: ($) => $.run(Load.make({ name: $.props.name })).run(LoadExtras.make()),
    ToggledJob: ($, { enabled }) =>
      $.evolve({ job: (job) => (job === null ? null : { ...job, enabled }) }).run(
        Change.make({ name: $.props.name, change: { enabled } }),
      ),
    ClickedRestart: ($) =>
      $.evolve({ running: true, error: null }).run(Restart.make({ name: $.props.name })),
    Restarted: ($, { job }) => $.evolve({ job, running: false }),
    ClickedRun: ($) => $.evolve({ asking: true, input: "", inputError: null, error: null }),
    ClosedRun: ($) => $.evolve({ asking: false }),
    SubmittedRun: ($) => {
      const read = inputOf($.model.input)
      if ("error" in read) return $.evolve({ inputError: read.error })
      return $.evolve({ asking: false, running: true, error: null }).run(
        Run.make({ name: $.props.name, input: read.input ?? null }),
      )
    },
    Typed: ($, { field, value }) => $.evolve({ [field]: value } as Partial<Model>),
    Started: ($, { run }) => $.evolve({ running: false }).run(go(runRoute(run))),
    ClickedRetry: ($, { run }) => $.evolve({ error: null }).run(Retry.make({ run })),
    // ---- Code
    Edited: ($, { code }) =>
      $.evolve({ draft: (draft) => (draft === null ? null : { ...draft, code }) }),
    EditedFile: ($, { path, code }) =>
      $.evolve({
        draft: (draft) =>
          draft === null ? null : { ...draft, files: { ...draft.files, [path]: code } },
      }),
    EditedUi: ($, { code }) =>
      $.evolve({ draft: (draft) => (draft === null ? null : { ...draft, ui: code }) }),
    PickedFile: ($, { file }) => $.evolve({ file }),
    EditorRefused: ($, { reason }) => $.evolve({ editorError: reason }),
    ClickedSave: ($) => {
      const job = $.model.job
      const draft = $.model.draft
      if (job === null || draft === null || $.model.saving) return $
      const read = inputOf($.model.draftInput)
      if ("error" in read) return $.evolve({ error: `Default input: ${read.error}` })
      const made = changeOf(job, draft, read.input)
      if ("error" in made) return $.evolve({ error: made.error })
      return $.evolve({ saving: true, error: null }).run(
        Save.make({ name: job.name, change: made.change }),
      )
    },
    ClickedTest: ($) => {
      const job = $.model.job
      const draft = $.model.draft
      if (job === null || draft === null) return $
      const dirty =
        !sameDraft({ ...draft, input: $.model.draftInput }, draftOf(job)) || job.build?.ok === false
      if (!dirty) return $.evolve({ running: true }).run(Run.make({ name: job.name, input: null }))
      const read = inputOf($.model.draftInput)
      if ("error" in read) return $.evolve({ error: `Default input: ${read.error}` })
      const made = changeOf(job, draft, read.input)
      if ("error" in made) return $.evolve({ error: made.error })
      return $.evolve({ saving: true, testAfterSave: true, error: null }).run(
        Save.make({ name: job.name, change: made.change }),
      )
    },
    ClickedRevert: ($) => {
      const job = $.model.job
      if (job === null) return $
      const fresh = draftOf(job)
      return $.evolve({ draft: fresh, draftInput: fresh.input, epoch: $.model.epoch + 1 })
    },
    Saved: ($, { job }) => {
      const saved = draftOf(job)
      const typed = $.model.draft
      // What was typed since the save began is what the editor shows: it stays, unsaved.
      const fresh: Draft =
        typed === null
          ? saved
          : {
              ...saved,
              ...(typed.code === typed.codeBase ? {} : { code: typed.code }),
              files: { ...saved.files, ...changedFiles(typed.files, typed.filesBase) },
            }
      const built = job.build?.ok !== false
      const next = $.evolve({
        job,
        saving: false,
        draft: fresh,
        draftInput: fresh.input,
        testAfterSave: false,
        error: built ? null : "It saved, but did not build: see Build.",
      })
      return $.model.testAfterSave && built
        ? next.evolve({ running: true }).run(Run.make({ name: job.name, input: null }))
        : next
    },
    AddedDep: ($) => {
      const name = $.model.depName.trim()
      if (name === "" || $.model.draft === null) return $
      return $.evolve({
        draft: {
          ...$.model.draft,
          dependencies: {
            ...$.model.draft.dependencies,
            [name]: $.model.depVersion.trim() || "latest",
          },
        },
        depName: "",
        depVersion: "",
      })
    },
    RemovedDep: ($, { name }) => {
      if ($.model.draft === null) return $
      const { [name]: _gone, ...rest } = $.model.draft.dependencies
      return $.evolve({ draft: { ...$.model.draft, dependencies: rest } })
    },
    SetDep: ($, { name, version }) =>
      $.model.draft === null
        ? $
        : $.evolve({
            draft: {
              ...$.model.draft,
              dependencies: { ...$.model.draft.dependencies, [name]: version },
            },
          }),
    AddedSecret: ($, { name }) =>
      $.model.draft === null || name === "" || $.model.draft.secrets.includes(name)
        ? $
        : $.evolve({ draft: { ...$.model.draft, secrets: [...$.model.draft.secrets, name] } }),
    RemovedSecret: ($, { name }) =>
      $.model.draft === null
        ? $
        : $.evolve({
            draft: {
              ...$.model.draft,
              secrets: $.model.draft.secrets.filter((one) => one !== name),
            },
          }),
    AddedHook: ($, { id }) => {
      const { draft, webhooks } = $.model
      const found = webhooks.find((one) => one.id === id)
      return draft === null || found === undefined
        ? $
        : $.evolve({
            draft: {
              ...draft,
              hooks: [
                ...draft.hooks,
                {
                  as: bindingFor(
                    found.name,
                    draft.hooks.map((one) => one.as),
                  ),
                  id,
                },
              ],
            },
          })
    },
    RenamedHook: ($, { at, as }) =>
      $.model.draft === null
        ? $
        : $.evolve({
            draft: {
              ...$.model.draft,
              hooks: $.model.draft.hooks.map((one, i) => (i === at ? { ...one, as } : one)),
            },
          }),
    RemovedHook: ($, { at }) =>
      $.model.draft === null
        ? $
        : $.evolve({
            draft: {
              ...$.model.draft,
              hooks: $.model.draft.hooks.filter((_, i) => i !== at),
            },
          }),
    // ---- Settings
    ToggledOneAtATime: ($) => $.evolve({ oneAtATime: (on) => !on }),
    ClickedSaveSettings: ($) => {
      const job = $.model.job
      if (job === null) return $
      const timeout = $.model.timeout.trim()
      if (timeout !== "" && !(Number(timeout) >= 1))
        return $.evolve({ error: "The timeout is seconds, 1 or more." })
      const retries = $.model.retries.trim()
      if (
        retries !== "" &&
        !(Number.isInteger(Number(retries)) && Number(retries) >= 0 && Number(retries) <= 10)
      )
        return $.evolve({ error: "Retries are a whole number, 0 to 10." })
      const backoff = $.model.retryBackoff.trim()
      if (backoff !== "" && !(Number(backoff) >= 0 && Number(backoff) <= 86400))
        return $.evolve({ error: "The wait before a retry is seconds, 0 to 86400." })
      const {
        one_at_a_time: _one,
        timeout_seconds: _timeout,
        retries: _retries,
        retry_backoff_seconds: _backoff,
        ...rest
      } = job.spec.settings ?? {}
      return $.evolve({ error: null }).run(
        Rename.make({
          name: job.name,
          change: {
            name: $.model.name.trim(),
            description: $.model.description,
            settings: {
              ...rest,
              ...($.model.oneAtATime ? { one_at_a_time: true } : {}),
              ...(timeout === "" ? {} : { timeout_seconds: Number(timeout) }),
              ...(retries === "" || Number(retries) === 0 ? {} : { retries: Number(retries) }),
              ...(backoff === "" ? {} : { retry_backoff_seconds: Number(backoff) }),
            },
          },
        }),
      )
    },
    Renamed: ($, { name }) =>
      name === $.props.name
        ? $.run(Load.make({ name }))
        : $.run(replace(jobRoute(name, "settings"))),
    ClickedDelete: ($) => $.evolve({ deleting: true }),
    ClickedKeep: ($) => $.evolve({ deleting: false }),
    ConfirmedDelete: ($) => $.run(Delete.make({ name: $.props.name })),
    Deleted: ($) => $.run(go(jobsRoute())),
    // ---- Triggers
    ToggledAdd: ($) => $.evolve({ adding: (open) => !open, error: null }),
    PickedAdd: ($, { kind }) => $.evolve({ addKind: kind }),
    PickedWhen: ($, { when }) => $.evolve({ when }),
    PickedEvent: ($, { event }) => $.evolve({ event }),
    SubmittedTrigger: ($) => {
      const made = configOf($.model)
      if ("error" in made) return $.evolve({ error: made.error })
      return $.evolve({ error: null }).run(
        AddTrigger.make({
          name: $.props.name,
          kind: $.model.addKind,
          config: made.config,
          auth: $.model.addAuth,
        }),
      )
    },
    MadeTrigger: ($, { key }) =>
      $.evolve({ adding: false, key, copied: false }).run(Load.make({ name: $.props.name })),
    ToggledTrigger: ($, { id, enabled }) => $.run(SetTrigger.make({ id, enabled })),
    ClickedRemoveTrigger: ($, { id }) => $.run(RemoveTrigger.make({ id })),
    ClickedRotate: ($, { id }) => $.run(Rotate.make({ id })),
    PickedAddAuth: ($, { auth }) => $.evolve({ addAuth: auth }),
    PickedAuth: ($, { id, auth }) => $.evolve({ error: null }).run(SetAuth.make({ id, auth })),
    ClickedTestHook: ($, { id }) =>
      $.evolve({ testing: id, tested: null }).run(TestHook.make({ id })),
    TestedHook: ($, { id, ok, text }) =>
      $.evolve({ testing: null, tested: { id, ok, text } }).run(Load.make({ name: $.props.name })),
    ClickedCopy: ($, { text }) => $.run(Copy.make({ text })),
    Copied: ($) => $.evolve({ copied: true }),
    DismissedKey: ($) => $.evolve({ key: null, copied: false }),
    // ---- Alerts
    ToggledAlertAdd: ($) =>
      $.evolve({ alertAdding: (open) => !open, error: null }).run(LoadExtras.make()),
    PickedAlertWhen: ($, { when }) =>
      $.evolve({ alertWhen: when, alertAmount: when === "longer_than" ? "15" : "24" }),
    PickedAlertChannel: ($, { id }) => $.evolve({ alertChannel: id }),
    ToggledAlertAny: ($) => $.evolve({ alertAny: (any) => !any }),
    SubmittedAlert: ($) => {
      const channel = $.model.alertChannel
      if (channel === null)
        return $.evolve({ error: "Add an alert channel in Settings › Notifications first." })
      const amount = Number($.model.alertAmount)
      if ($.model.alertWhen !== "failed" && !(amount >= 1))
        return $.evolve({ error: "That is no amount." })
      const rule: AlertRule =
        $.model.alertWhen === "failed"
          ? { when: "failed" }
          : $.model.alertWhen === "no_success"
            ? { when: "no_success", hours: amount }
            : { when: "longer_than", minutes: amount }
      return $.evolve({ error: null }).run(
        AddAlert.make({ job: $.model.alertAny ? null : $.props.name, rule, channel }),
      )
    },
    ClickedRemoveAlert: ($, { id }) => $.run(RemoveAlert.make({ id })),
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
    const { name, now, tab } = h.props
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
    const last = job.recent[0]
    const settings = job.spec.settings ?? {}
    const draft = model.draft ?? draftOf(job)
    const dirty =
      model.draft !== null && !sameDraft({ ...draft, input: model.draftInput }, draftOf(job))

    // ---- what every tab shares --------------------------------------------------

    const tabs = Segmented(h, {
      label: "Job",
      hook: "job-tabs",
      items: (
        [
          ["ui", "UI"],
          ["overview", "Overview"],
          ["runs", "Runs"],
          ["triggers", "Triggers"],
          ["code", "Code"],
          ["settings", "Settings"],
        ] as const
      )
        .filter(([one]) => one !== "ui" || job.spec.ui !== undefined)
        .map(([one, label]) => ({
          label: one === "code" && dirty ? `${label} •` : label,
          on: tab === one,
          href: href(jobRoute(job.name, one)),
        })),
    })

    const service = job.spec.service !== undefined
    const lastWords =
      last === undefined
        ? "never run"
        : last.status === "failed"
          ? `failed ${elapsed(Math.max(0, now - (last.ended_at ?? last.started_at)))} ago`
          : last.status === "succeeded"
            ? `ok ${elapsed(Math.max(0, now - (last.ended_at ?? last.started_at)))} ago`
            : last.status

    // ---- Overview -------------------------------------------------------------------

    const shape = () => {
      const steps = model.last?.detail.run.id === last?.id ? (model.last?.detail.steps ?? []) : []
      const script = job.shape ?? []
      if (!script.length && !steps.length)
        return h.p
          .class("text-13 text-muted")
          .children(
            'Its script names no steps yet. A step("name", fn) shows here, and runs once a run however often the script replays.',
          )
      return (
        h.div
          .class("job-shape min-w-0 text-13 text-muted")
          .attr(
            "aria-label",
            script[0]?.kind === "stage"
              ? "Workflow stages and possible paths"
              : "Steps run from top to bottom. Steps on the same row ran together.",
          )
          // Room for the graph and a pulse in it until it has drawn itself fitted.
          .attr("style", `min-height: ${Math.min(520, (script.length || steps.length) * 92)}px`)
          .onMount(JobShape({ shape: script, steps }))
      )
    }

    const triggerSummary = () =>
      job.triggers.length === 0
        ? h.p.class("text-13 text-muted").children("Runs only by hand.")
        : h.div.class("flex flex-col gap-2").children(
            job.triggers.map((trigger) =>
              h.div
                .key(trigger.id)
                .class("flex min-w-0 flex-col", !trigger.enabled && "text-muted")
                .children(
                  h.span.class("truncate-1 text-13 text-ink").children(triggerLine(trigger)),
                  trigger.kind === "schedule" &&
                    trigger.next_fire !== null &&
                    trigger.enabled &&
                    h.span.class("text-12 text-muted").children(firesAt(now, trigger.next_fire)),
                  trigger.kind === "webhook" &&
                    h.code
                      .class("truncate-1 font-mono text-12 text-muted")
                      .children(`POST /hooks/jobs/${trigger.id}`),
                ),
            ),
          )

    const deps = dependenciesOf(job)
    const depsSummary = () =>
      deps.length === 0
        ? h.p.class("text-13 text-muted").children("Only Bun and throne/jobs.")
        : h.div.class("flex flex-col gap-1").children(
            deps.map((one) =>
              h.div
                .key(one.name)
                .class("flex min-w-0 items-baseline gap-2 text-12")
                .children(
                  h.code.class("truncate-1 font-mono text-ink").children(one.name),
                  h.span
                    .class("ml-auto flex-none font-mono tabular text-muted")
                    .children(one.resolved ?? one.wanted ?? "—"),
                ),
            ),
          )

    const rules = model.rules.filter((one) => one.job_id === null || one.job_id === job.id)
    const channelName = (id: number) =>
      model.channels.find((one) => one.id === id)?.name ?? `#${id}`
    const alertsPanel = () =>
      Panel(
        h,
        {
          title: "Alerts",
          hook: "job-alerts",
          actions: [
            !model.alertAdding &&
              Button(h, { kind: "link", label: "Add", hook: "alert-add-open" }).on(
                "click",
                JobPageMessage.ToggledAlertAdd(),
              ),
          ],
        },
        rules.length === 0 && !model.alertAdding
          ? h.p
              .class("text-13 text-muted")
              .children("None. A rule sends to an alert channel when a run fails, is late or slow.")
          : h.div.class("flex flex-col gap-1").children(
              rules.map((one) =>
                h.div
                  .key(one.id)
                  .class("flex min-w-0 items-baseline gap-2 text-12")
                  .children(
                    h.span
                      .class("min-w-0 flex-1 truncate-1 text-ink")
                      .children(
                        `${one.job_id === null ? "Any job: " : ""}${ruleWords(one.rule)} → ${one.channel_ids.map(channelName).join(", ")}`,
                      ),
                    Button(h, { kind: "link", label: "Remove" }).on(
                      "click",
                      JobPageMessage.ClickedRemoveAlert({ id: one.id }),
                    ),
                  ),
              ),
            ),
        model.alertAdding &&
          h.form
            .class("flex flex-col gap-2 border-t border-line pt-3")
            .attr("novalidate", "")
            .on("submit", JobPageMessage.SubmittedAlert(), { preventDefault: true })
            .children(
              h.select
                .class(fieldClass())
                .attr("aria-label", "When")
                .value(model.alertWhen)
                .on("change", ({ value }) =>
                  JobPageMessage.PickedAlertWhen({ when: value as typeof AlertWhen.Type }),
                )
                .children(
                  h.option.key("failed").attr("value", "failed").children("A run fails"),
                  h.option
                    .key("no_success")
                    .attr("value", "no_success")
                    .children("No success in some hours"),
                  h.option
                    .key("longer_than")
                    .attr("value", "longer_than")
                    .children("A run takes longer than"),
                ),
              model.alertWhen !== "failed" &&
                h.div.class("flex items-center gap-2").children(
                  h.input
                    .class(fieldClass("max-w-trunc font-mono"))
                    .attr("inputmode", "numeric")
                    .attr("aria-label", model.alertWhen === "no_success" ? "Hours" : "Minutes")
                    .value(model.alertAmount)
                    .on("input", ({ value }) =>
                      JobPageMessage.Typed({ field: "alertAmount", value }),
                    ),
                  h.span
                    .class("text-12 text-muted")
                    .children(model.alertWhen === "no_success" ? "hours" : "minutes"),
                ),
              model.channels.length === 0
                ? h.a
                    .class("text-12 text-accent")
                    .attr("href", href(settingsRoute("notifications")))
                    .children("Add an alert channel in Settings › Notifications")
                : h.select
                    .class(fieldClass())
                    .attr("aria-label", "Send to")
                    .value(String(model.alertChannel ?? ""))
                    .on("change", ({ value }) =>
                      JobPageMessage.PickedAlertChannel({ id: Number(value) }),
                    )
                    .children(
                      ...model.channels.map((one) =>
                        h.option
                          .key(String(one.id))
                          .attr("value", String(one.id))
                          .children(`${one.name} (${one.kind})`),
                      ),
                    ),
              h.label.class("flex items-center gap-2 text-12 text-ink").children(
                h.input
                  .attr("type", "checkbox")
                  .attr("checked", model.alertAny ? "" : undefined)
                  .on("change", JobPageMessage.ToggledAlertAny()),
                "For every job, not only this one",
              ),
              h.div
                .class("flex gap-2")
                .children(
                  Button(h, { kind: "primary", type: "submit", label: "Add rule" }),
                  Button(h, { kind: "quiet", label: "Cancel" }).on(
                    "click",
                    JobPageMessage.ToggledAlertAdd(),
                  ),
                ),
            ),
      )

    const logTail = () => {
      const detail = model.last
      if (last === undefined) return h.p.class("text-13 text-muted").children("Never run.")
      if (detail === null || detail.detail.run.id !== last.id)
        return Skeleton(h, { label: "Loading its last run…", rows: 2 })
      const text = detail.log.trimEnd().split("\n").slice(-14).join("\n")
      return h.div
        .class("flex flex-col gap-2")
        .children(
          h.div
            .class("flex min-w-0 items-center")
            .children(RunLine(h, detail.detail.run, now, { showJob: false, bare: true })),
          text.trim() === ""
            ? h.p.class("text-12 text-muted").children("It printed nothing.")
            : h.pre
                .class(
                  "max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-ink",
                )
                .children(text),
        )
    }

    const overview = () =>
      h.div.class("flex min-w-0 gap-4 max-lg:flex-col").children(
        h.div.class("flex min-w-0 flex-1 flex-col gap-4").children(
          Panel(
            h,
            {
              title: "Last run",
              hook: "job-last",
              actions: [
                last !== undefined &&
                  ButtonLink(h, href(runRoute(last.id)), { kind: "link", label: "Open" }),
                last?.status === "failed" &&
                  Button(h, { kind: "link", label: "Retry" }).on(
                    "click",
                    JobPageMessage.ClickedRetry({ run: last.id }),
                  ),
              ],
            },
            logTail(),
          ),
          Panel(
            h,
            {
              title: "Recent",
              hook: "job-recent",
              flush: true,
              actions: [
                ButtonLink(h, href(jobRoute(job.name, "runs")), {
                  kind: "link",
                  label: "All runs",
                }),
              ],
            },
            job.recent.length === 0
              ? h.p.class("p-panel text-13 text-muted").children("Never run.")
              : h.div
                  .class("flex flex-col")
                  .children(job.recent.map((run) => RunLine(h, run, now, { showJob: false }))),
          ),
          Panel(
            h,
            {
              title: "Shape",
              description:
                job.shape?.[0]?.kind === "stage"
                  ? job.shape.some((stage) => stage.step)
                    ? "Possible paths · only checkpoints show run results"
                    : "Possible paths · no recorded checkpoints"
                  : last === undefined
                    ? "From its script"
                    : "From its script; colours and times from its last run",
              hook: "job-shape-panel",
              flush: Boolean(job.shape?.length || model.last?.detail.steps.length),
            },
            shape(),
          ),
        ),
        h.div
          .class("job-side flex w-field max-w-full flex-none flex-col gap-4 max-lg:w-full")
          .children(
            Panel(
              h,
              {
                title: "Description",
                hook: "job-description",
                actions: [
                  ButtonLink(h, href(jobRoute(job.name, "settings")), {
                    kind: "link",
                    label: job.description === "" ? "Add" : "Edit",
                  }),
                ],
              },
              job.description === ""
                ? h.p.class("text-13 text-muted").children("No description yet.")
                : h.p
                    .class(
                      "max-w-prose whitespace-pre-wrap wrap-anywhere text-13 leading-relaxed text-ink",
                    )
                    .children(job.description),
            ),
            Panel(
              h,
              {
                title: "Triggers",
                hook: "job-triggers-summary",
                actions: [
                  ButtonLink(h, href(jobRoute(job.name, "triggers")), {
                    kind: "link",
                    label: "Change",
                  }),
                ],
              },
              triggerSummary(),
            ),
            Panel(
              h,
              { title: "Secrets", hook: "job-secrets" },
              (settings.secrets ?? []).length === 0
                ? h.p.class("text-13 text-muted").children("None.")
                : h.div.class("flex flex-wrap gap-2").children(
                    (settings.secrets ?? []).map((one) =>
                      h.code
                        .key(one)
                        .class(
                          "font-mono text-12",
                          model.secretNames.length > 0 && !model.secretNames.includes(one)
                            ? "text-bad"
                            : "text-strong",
                        )
                        .attr(
                          "title",
                          model.secretNames.length > 0 && !model.secretNames.includes(one)
                            ? "Not in Settings › Connections › Secrets: a run fails until it is"
                            : undefined,
                        )
                        .children(one),
                    ),
                  ),
            ),
            Panel(
              h,
              {
                title: "Packages",
                hook: "job-deps",
                actions: [
                  ButtonLink(h, href(jobRoute(job.name, "code")), {
                    kind: "link",
                    label: "Change",
                  }),
                ],
              },
              job.build?.ok === false &&
                h.p.class("text-12 text-bad").children("Its last save did not build: see Code."),
              depsSummary(),
            ),
            alertsPanel(),
            Panel(
              h,
              { title: "Limits", hook: "job-limits" },
              h.p
                .class("text-13 text-ink")
                .children(
                  [
                    settings.one_at_a_time ? "One run at a time" : "Runs side by side",
                    settings.timeout_seconds === undefined
                      ? "no timeout"
                      : `timeout ${elapsed(settings.timeout_seconds * 1000)}`,
                    retriesSummary(settings),
                    `revision ${job.revision}`,
                  ].join(" · "),
                ),
              h.p
                .class("text-12 text-muted")
                .children(
                  `Runs on this machine as throne's user · made by ${job.owner_kind === "person" ? "you" : `${job.owner_kind} ${job.owner}`}.`,
                ),
            ),
          ),
      )

    // ---- Code ------------------------------------------------------------------------

    const codeTab = () => {
      // A file gone from the job while it was open leaves main.ts in its place.
      const file = model.file === uiFile || model.file in draft.files ? model.file : mainFile
      const changed = (path: string) =>
        path === uiFile
          ? draft.ui !== draft.uiBase
          : path === mainFile
            ? draft.code !== draft.codeBase
            : draft.files[path] !== draft.filesBase[path]
      const uiName = uiLanguage(draft.ui) === "html" ? "ui.html" : "ui.json"
      const named = draft.dependencies
      const imported = (job.imports ?? []).filter((one) => !(one in named))
      const resolved = job.build?.resolved ?? {}
      const unusedSecrets = model.secretNames.filter((one) => !draft.secrets.includes(one))
      const side = h.div
        .class("job-code-side flex w-field max-w-full flex-none flex-col gap-4 max-lg:w-full")
        .children(
          Panel(
            h,
            {
              title: "Packages",
              description: "From its imports, pinned as it saves",
              hook: "code-deps",
            },
            h.div.class("flex flex-col gap-2").children(
              ...Object.entries(named).map(([dep, version]) =>
                h.div
                  .key(dep)
                  .class("flex min-w-0 items-center gap-2")
                  .children(
                    h.code
                      .class("min-w-0 flex-1 truncate-1 font-mono text-12 text-ink")
                      .children(dep),
                    h.input
                      .class(fieldClass("max-w-trunc font-mono text-12"))
                      .attr("aria-label", `${dep}'s version`)
                      .value(version)
                      .on("change", ({ value }) =>
                        JobPageMessage.SetDep({ name: dep, version: value }),
                      ),
                    resolved[dep] !== undefined &&
                      h.span
                        .class("flex-none font-mono text-11 tabular text-muted")
                        .children(resolved[dep]),
                    Button(h, { kind: "link", label: "✕", ariaLabel: `Remove ${dep}` }).on(
                      "click",
                      JobPageMessage.RemovedDep({ name: dep }),
                    ),
                  ),
              ),
              ...imported.map((dep) =>
                h.div
                  .key(`import-${dep}`)
                  .class("flex min-w-0 items-center gap-2")
                  .children(
                    h.code
                      .class("min-w-0 flex-1 truncate-1 font-mono text-12 text-ink")
                      .children(dep),
                    h.span
                      .class("flex-none font-mono text-11 tabular text-muted")
                      .children(resolved[dep] ?? "latest, at save"),
                    Button(h, { kind: "link", label: "Pin" }).on(
                      "click",
                      JobPageMessage.SetDep({
                        name: dep,
                        version: resolved[dep] ? `^${resolved[dep]}` : "latest",
                      }),
                    ),
                  ),
              ),
              h.form
                .class("flex items-center gap-2")
                .attr("novalidate", "")
                .on("submit", JobPageMessage.AddedDep(), { preventDefault: true })
                .children(
                  h.input
                    .class(fieldClass("min-w-0 flex-1 font-mono text-12"))
                    .attr("aria-label", "Package")
                    .attr("placeholder", "a package")
                    .value(model.depName)
                    .on("input", ({ value }) => JobPageMessage.Typed({ field: "depName", value })),
                  h.input
                    .class(fieldClass("max-w-trunc font-mono text-12"))
                    .attr("aria-label", "Version")
                    .attr("placeholder", "version")
                    .value(model.depVersion)
                    .on("input", ({ value }) =>
                      JobPageMessage.Typed({ field: "depVersion", value }),
                    ),
                  Button(h, { kind: "quiet", type: "submit", label: "Add" }),
                ),
            ),
          ),
          Panel(
            h,
            {
              title: "Secrets",
              description: "secrets.NAME in the script; cut from every log",
              hook: "code-secrets",
            },
            h.div.class("flex flex-col gap-2").children(
              draft.secrets.length === 0
                ? h.p.class("text-12 text-muted").children("None.")
                : h.div.class("flex flex-wrap gap-2").children(
                    draft.secrets.map((one) =>
                      h.span
                        .key(one)
                        .class(
                          "inline-flex items-center gap-1 rounded-chip border border-line px-2 py-1 font-mono text-12 text-strong",
                        )
                        .children(
                          one,
                          h.button
                            .class("text-muted hover:text-strong")
                            .attr("type", "button")
                            .attr("aria-label", `Stop reading ${one}`)
                            .on("click", JobPageMessage.RemovedSecret({ name: one }))
                            .children("×"),
                        ),
                    ),
                  ),
              unusedSecrets.length > 0 &&
                h.select
                  .class(fieldClass("font-mono text-12"))
                  .attr("aria-label", "Add a secret")
                  .value("")
                  .on("change", ({ value }) => JobPageMessage.AddedSecret({ name: value }))
                  .children(
                    h.option.key("").attr("value", "").children("+ a secret"),
                    ...unusedSecrets.map((one) =>
                      h.option.key(one).attr("value", one).children(one),
                    ),
                  ),
              h.a
                .class(
                  "text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent",
                )
                .attr("href", href(settingsRoute("connections", "secrets")))
                .children("Settings › Connections › Secrets"),
            ),
          ),
          Panel(
            h,
            {
              title: "Webhooks",
              description: "hooks.NAME.push(…) in the script, with no key",
              hook: "code-hooks",
            },
            h.div.class("flex flex-col gap-2").children(
              draft.hooks.length === 0 && h.p.class("text-12 text-muted").children("None."),
              ...draft.hooks.map((one, at) => {
                const name = model.webhooks.find((hook) => hook.id === one.id)?.name
                return h.div
                  .key(`hook-${at}`)
                  .class("flex min-w-0 items-center gap-2")
                  .children(
                    h.input
                      .class(fieldClass("min-w-0 flex-1 font-mono text-12"))
                      .attr("aria-label", `The script's name for ${name ?? "it"}`)
                      .attr("spellcheck", "false")
                      .value(one.as)
                      .on("input", ({ value }) => JobPageMessage.RenamedHook({ at, as: value })),
                    name === undefined
                      ? h.span
                          .class(
                            "min-w-0 flex-1 truncate-1 text-12",
                            model.webhooks.length > 0 ? "text-bad" : "text-muted",
                          )
                          .children(model.webhooks.length > 0 ? "→ removed" : "→ …")
                      : h.a
                          .class(
                            "min-w-0 flex-1 truncate-1 text-12 text-ink underline decoration-faint underline-offset-4 hover:text-accent",
                          )
                          .attr("href", href(webhookRoute(one.id)))
                          .children(`→ ${name}`),
                    Button(h, {
                      kind: "link",
                      label: "×",
                      ariaLabel: `Stop pushing to ${name ?? "it"}`,
                    }).on("click", JobPageMessage.RemovedHook({ at })),
                  )
              }),
              model.webhooks.some((one) => !draft.hooks.some((hook) => hook.id === one.id)) &&
                h.select
                  .class(fieldClass("text-12"))
                  .attr("aria-label", "Add a webhook")
                  .value("")
                  .on("change", ({ value }) => JobPageMessage.AddedHook({ id: value }))
                  .children(
                    h.option.key("").attr("value", "").children("+ a webhook"),
                    ...model.webhooks
                      .filter((one) => !draft.hooks.some((hook) => hook.id === one.id))
                      .map((one) => h.option.key(one.id).attr("value", one.id).children(one.name)),
                  ),
              h.a
                .class(
                  "text-12 text-muted underline decoration-faint underline-offset-4 hover:text-accent",
                )
                .attr("href", href(jobsRoute("webhooks")))
                .children("Jobs › Webhooks"),
            ),
          ),
          Panel(
            h,
            {
              title: "Default input",
              description: "What a run gets when none is given",
              hook: "code-input",
            },
            h.textarea
              .class(areaClass("font-mono text-12"))
              .attr("rows", "4")
              .attr("aria-label", "Default input, as JSON")
              .attr("placeholder", '{"bucket": "backups"}')
              .value(model.draftInput)
              .on("input", ({ value }) => JobPageMessage.Typed({ field: "draftInput", value })),
          ),
          Panel(
            h,
            { title: "Build", hook: "code-build" },
            job.spec.bot
              ? h.p
                  .class("text-12 text-muted")
                  .children(
                    "Nothing to build: throne fires the bot itself, without running this script.",
                  )
              : job.build === null || job.build === undefined
                ? h.p.class("text-12 text-muted").children("Not built yet: a save builds it.")
                : job.build.ok
                  ? h.p
                      .class("text-12 text-good")
                      .children(
                        `Revision ${job.revision} built ${elapsed(Math.max(0, now - job.build.at))} ago.`,
                      )
                  : h.pre
                      .class(
                        "max-h-log overflow-auto whitespace-pre-wrap wrap-anywhere rounded-surface bg-surface-deep p-3 font-mono text-12 text-bad",
                      )
                      .attr("role", "alert")
                      .children(job.build.error ?? "It did not build."),
          ),
        )
      return h.div.class("flex min-w-0 flex-col gap-3").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.code.class("font-mono text-13 text-strong").children(file === uiFile ? uiName : file),
          h.span
            .class("text-12", dirty ? "text-warn" : "text-muted")
            .children(dirty ? "changed, not saved" : `revision ${job.revision} · saved`),
          h.span.class("flex-1"),
          dirty &&
            Button(h, { kind: "quiet", label: "Revert", hook: "code-revert" }).on(
              "click",
              JobPageMessage.ClickedRevert(),
            ),
          Button(h, {
            kind: dirty ? "primary" : "secondary",
            label: model.saving && !model.testAfterSave ? "Saving…" : "Save",
            pending: model.saving && !model.testAfterSave,
            hook: "code-save",
          }).on("click", JobPageMessage.ClickedSave()),
          Button(h, {
            kind: "secondary",
            label: model.testAfterSave || model.running ? "Starting…" : "Test run",
            icon: "start",
            pending: model.testAfterSave || model.running,
            hook: "code-test",
          }).on("click", JobPageMessage.ClickedTest()),
        ),
        model.editorError !== null && Problem(h, model.editorError),
        h.div.class("flex min-w-0 gap-4 max-lg:flex-col").children(
          h.div.class("flex min-w-0 flex-1 flex-col gap-2").children(
            h.div
              .class("code-files flex max-h-log flex-wrap gap-1 overflow-y-auto")
              .attr("role", "group")
              .attr("aria-label", "File")
              .children(
                [...filePaths(draft.files), uiFile].map((path) => {
                  const cut = path.lastIndexOf("/") + 1
                  return h.button
                    .key(path)
                    .class(
                      "max-w-full truncate-1 rounded-chip border px-2 py-1 font-mono text-12",
                      path === file
                        ? "border-line bg-plate text-strong"
                        : "border-transparent text-ink hover:bg-hover",
                    )
                    .attr("type", "button")
                    .attr("title", path === uiFile ? "Its UI tab" : path)
                    .attr("aria-pressed", String(path === file))
                    .on("click", JobPageMessage.PickedFile({ file: path }))
                    .children(
                      cut > 0 && h.span.class("text-muted").children(path.slice(0, cut)),
                      `${path === uiFile ? "UI" : path.slice(cut)}${changed(path) ? " •" : ""}`,
                    )
                }),
              ),
            file !== uiFile
              ? h.div
                  .key(`editor:${file}`)
                  .class(
                    "job-editor h-editor min-w-0 flex-1 overflow-hidden rounded-surface border border-line bg-fill text-ink",
                  )
                  .onMount(
                    CodeEditor({
                      code: file === mainFile ? draft.code : (draft.files[file] ?? ""),
                      epoch: model.epoch,
                      language: fileLanguage(file),
                      label: file,
                    }).pipe(Mount.map(editorMessage(file))),
                  )
              : h.div
                  // Another mount for each language, chosen by the UI as saved: typing
                  // the first "<" into an empty editor must not remount it under the cursor.
                  .key(`ui-editor:${uiLanguage(draft.uiBase)}`)
                  .class(
                    "job-editor job-ui-editor h-editor min-w-0 flex-1 overflow-hidden rounded-surface border border-line bg-fill text-ink",
                  )
                  .onMount(
                    CodeEditor({
                      code: draft.ui,
                      epoch: model.epoch,
                      language: uiLanguage(draft.uiBase),
                      label: uiLanguage(draft.uiBase) === "html" ? "ui.html" : "ui.json",
                    }).pipe(Mount.map(uiEditorMessage)),
                  ),
            file === uiFile &&
              h.p
                .class("text-12 text-muted")
                .children(
                  "Its UI tab: a json-render spec ({root, elements, state}) drawn with throne's components, or a whole HTML document (starting with <). Empty: no UI tab. It saves with the script, as one revision.",
                ),
          ),
          side,
        ),
        h.div
          .class("job-code-notes flex flex-col gap-1 text-12")
          .children(
            h.p
              .class("text-warn")
              .children(
                "After a sleep, a waitFor or a restart the script runs again from the top, and only a finished step() is skipped: keep everything that changes the world (sending, writing, calling an API) inside a step, or it happens again.",
              ),
            h.p
              .class("text-muted")
              .children(
                "⌘S saves a new revision, its packages installed and pinned. sleep, waitFor, bot, agent, run and map come from throne/jobs; Bun's $ runs commands.",
              ),
          ),
      )
    }

    // ---- Triggers --------------------------------------------------------------------

    const triggerRow = (trigger: Trigger) =>
      h.div
        .key(trigger.id)
        .class(
          "job-trigger flex flex-col gap-1 border-b border-line py-3 last:border-b-0",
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
          trigger.kind === "webhook" && webhookCard(trigger),
          h.div
            .class("flex gap-3")
            .children(
              trigger.last_fired !== null &&
                h.span
                  .class("text-12 text-muted")
                  .children(`last fired ${elapsed(Math.max(0, now - trigger.last_fired))} ago`),
              Button(h, { kind: "link", label: "Remove", hook: "trigger-remove" }).on(
                "click",
                JobPageMessage.ClickedRemoveTrigger({ id: trigger.id }),
              ),
            ),
        )

    /** A webhook's card: its address, how its callers prove themselves, a test send, its last runs. */
    const webhookCard = (trigger: Trigger) => {
      const auth = trigger.auth ?? "bearer"
      const legacy = typeof (trigger.config as { legacy_path?: unknown }).legacy_path === "string"
      const path = legacy
        ? (trigger.config as { legacy_path: string }).legacy_path
        : `/hooks/jobs/${trigger.id}`
      const tested = model.tested?.id === trigger.id ? model.tested : null
      const runs = job.recent.filter((run) => run.trigger_id === trigger.id).slice(0, 3)
      return h.div.class("webhook-card flex min-w-0 flex-col gap-2").children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          h.code
            .class("webhook-url min-w-0 flex-1 truncate-1 font-mono text-12 text-muted")
            .children(`POST ${hookUrl(path)}`),
          Button(h, { kind: "link", label: "Copy URL" }).on(
            "click",
            JobPageMessage.ClickedCopy({ text: hookUrl(path) }),
          ),
          Button(h, {
            kind: "link",
            label: auth === "bearer" ? "New key" : "New secret",
            hook: "webhook-rotate",
          }).on("click", JobPageMessage.ClickedRotate({ id: trigger.id })),
        ),
        !legacy &&
          h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
            Segmented(h, {
              label: "Auth",
              hook: "webhook-auth",
              items: authItems.map(([one, label]) => ({
                label,
                on: auth === one,
                message: JobPageMessage.PickedAuth({ id: trigger.id, auth: one }),
              })),
            }),
            h.span
              .class("text-12 text-muted")
              .children("Another kind gets a new key; the old one stops working."),
          ),
        h.div.class("flex min-w-0 items-center gap-3").children(
          Button(h, {
            label: "Send test",
            hook: "webhook-test",
            pending: model.testing === trigger.id,
          }).on("click", JobPageMessage.ClickedTestHook({ id: trigger.id })),
          tested !== null &&
            h.span
              .class(
                "webhook-tested min-w-0 truncate-1 font-mono text-12",
                tested.ok ? "text-good" : "text-bad",
              )
              .attr("role", "status")
              .children(tested.text),
        ),
        runs.length > 0 &&
          h.div
            .class("webhook-runs flex flex-col")
            .children(runs.map((run) => RunLine(h, run, now, { showJob: false, bare: true }))),
      )
    }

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
                items: (
                  [
                    ["cron", "Cron"],
                    ["once", "Once"],
                    ["every", "Every"],
                  ] as const
                ).map(([one, label]) => ({
                  label,
                  on: model.when === one,
                  message: JobPageMessage.PickedWhen({ when: one }),
                })),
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
            h.div.class("flex flex-col gap-2").children(
              Segmented(h, {
                label: "Auth",
                items: authItems.map(([one, label]) => ({
                  label,
                  on: model.addAuth === one,
                  message: JobPageMessage.PickedAddAuth({ auth: one }),
                })),
              }),
              h.p
                .class("text-12 text-muted")
                .children(
                  "A POST to its address, keyed or signed, starts a run with the body (up to 1 MiB) as the run's input. Its key or secret shows once.",
                ),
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
                    .key("ask_changed")
                    .attr("value", "ask_changed")
                    .children("An ask changes"),
                ),
              h.div.class("flex gap-2").children(
                h.select
                  .class(fieldClass("max-w-trunc flex-none"))
                  .attr("aria-label", "Only when")
                  .value(model.matchKey)
                  .on("change", ({ value }) => JobPageMessage.Typed({ field: "matchKey", value }))
                  .children(
                    ...["repo", "title", "job", "status", "kind", "source", "state", "asker"].map(
                      (key) => h.option.key(key).attr("value", key).children(key),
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
            .children(
              (model.key.auth ?? "bearer") === "bearer"
                ? "The webhook's key, shown this once"
                : "The webhook's signing secret, shown this once",
            ),
          h.code.class("wrap-anywhere font-mono text-12 text-strong").children(model.key.key),
          h.span
            .class("text-12 text-muted")
            .children(authHow(model.key.auth ?? "bearer", hookUrl(model.key.path))),
          h.div.class("flex gap-3").children(
            Button(h, {
              label: model.copied
                ? "Copied"
                : (model.key.auth ?? "bearer") === "bearer"
                  ? "Copy key"
                  : "Copy secret",
            }).on("click", JobPageMessage.ClickedCopy({ text: model.key.key })),
            Button(h, { kind: "quiet", label: "I have saved it" }).on(
              "click",
              JobPageMessage.DismissedKey(),
            ),
          ),
        )

    const triggersTab = () =>
      Panel(
        h,
        {
          title: "Triggers",
          hook: "job-triggers",
          description: "What starts a run besides you",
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
      )

    // ---- Settings --------------------------------------------------------------------

    const settingsTab = () =>
      PanelStack(
        h,
        Panel(
          h,
          { title: "Job", hook: "job-settings" },
          h.form
            .class("flex max-w-prose flex-col gap-3")
            .attr("novalidate", "")
            .on("submit", JobPageMessage.ClickedSaveSettings(), { preventDefault: true })
            .children(
              h.label.class("flex flex-col gap-1 text-12 text-muted").children(
                "Name",
                h.input
                  .class(fieldClass("font-mono"))
                  .attr("aria-label", "Name")
                  .value(model.name)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "name", value })),
              ),
              h.label.class("flex flex-col gap-1 text-12 text-muted").children(
                "Description",
                h.textarea
                  .class(areaClass())
                  .attr("rows", "3")
                  .attr("aria-label", "Description")
                  .value(model.description)
                  .on("input", ({ value }) =>
                    JobPageMessage.Typed({ field: "description", value }),
                  ),
              ),
              h.label.class("flex items-center gap-2 text-13 text-ink").children(
                SwitchBare(h, {
                  on: model.oneAtATime,
                  label: "One run at a time",
                  message: JobPageMessage.ToggledOneAtATime(),
                }),
                "One run at a time: a run is refused while another goes",
              ),
              h.label.class("flex flex-col gap-1 text-12 text-muted").children(
                "Timeout, in seconds (a run with its waits)",
                h.input
                  .class(fieldClass("max-w-trunc font-mono"))
                  .attr("inputmode", "numeric")
                  .attr("aria-label", "Timeout, in seconds")
                  .attr("placeholder", "none")
                  .value(model.timeout)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "timeout", value })),
              ),
              h.label.class("flex flex-col gap-1 text-12 text-muted").children(
                "Retries: how many times a failed run runs again by itself, 0 to 10",
                h.input
                  .class(fieldClass("max-w-trunc font-mono"))
                  .attr("inputmode", "numeric")
                  .attr("aria-label", "Retries")
                  .attr("placeholder", "0")
                  .value(model.retries)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "retries", value })),
              ),
              h.label.class("flex flex-col gap-1 text-12 text-muted").children(
                "Seconds before the first retry, doubled for each after",
                h.input
                  .class(fieldClass("max-w-trunc font-mono"))
                  .attr("inputmode", "numeric")
                  .attr("aria-label", "Seconds before the first retry")
                  .attr("placeholder", "30")
                  .value(model.retryBackoff)
                  .on("input", ({ value }) =>
                    JobPageMessage.Typed({ field: "retryBackoff", value }),
                  ),
              ),
              h.div.class("flex gap-2").children(
                Button(h, {
                  kind: "primary",
                  type: "submit",
                  label: "Save",
                  hook: "settings-save",
                }),
              ),
            ),
        ),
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
      )

    const runDialog = () =>
      Modal(h, {
        key: "job-run",
        open: model.asking,
        onClose: JobPageMessage.ClosedRun(),
        popupClass: "job-run-dialog p-6",
        content: (parts) =>
          h.form
            .class("flex flex-col gap-4")
            .attr("novalidate", "")
            .on("submit", JobPageMessage.SubmittedRun(), { preventDefault: true })
            .children(
              parts
                .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
                .children(`Run ${job.name}`),
              h.div.class("flex flex-col gap-2").children(
                parts
                  .initialFocus(h.textarea.class(areaClass("font-mono text-12")))
                  .attr("rows", "6")
                  .attr("aria-label", "The run's input, as JSON")
                  .attr("placeholder", pretty(settings.input) || '{"branch": "main"}')
                  .value(model.input)
                  .on("input", ({ value }) => JobPageMessage.Typed({ field: "input", value }))
                  .on("keydown", ({ key, meta, ctrl }) =>
                    key === "Enter" && (meta || ctrl) ? JobPageMessage.SubmittedRun() : undefined,
                  ),
                model.inputError !== null
                  ? h.p.class("text-12 text-bad").attr("role", "alert").children(model.inputError)
                  : h.p
                      .class("text-12 text-muted")
                      .children("Input, as JSON. Blank runs with the default input."),
              ),
              h.div.class("flex justify-end gap-2").children(
                parts
                  .close(h.button.class(buttonClass("secondary")))
                  .attr("type", "button")
                  .children("Cancel"),
                h.button
                  .class(buttonClass("primary"), "job-run-submit")
                  .attr("type", "submit")
                  .children("Run"),
              ),
            ),
      })

    return h.div.class(pageClass, "job-page").children(
      Bar(h, {
        title: job.name,
        back,
        meta: [
          service ? cardState(job, now, () => "").line : job.enabled ? lastWords : "off",
          `rev ${job.revision}`,
        ],
        controls: [
          SwitchBare(h, {
            on: job.enabled,
            label: service
              ? job.enabled
                ? "On: kept running"
                : "Off: stopped"
              : job.enabled
                ? "On: its triggers fire"
                : "Off: only by hand",
            message: JobPageMessage.ToggledJob({ enabled: !job.enabled }),
          }),
          service
            ? job.enabled &&
              Button(h, {
                kind: "secondary",
                label: model.running ? "Restarting…" : "Restart",
                pending: model.running,
                hook: "job-restart",
              }).on("click", JobPageMessage.ClickedRestart())
            : Button(h, {
                kind: "primary",
                label: model.running ? "Starting…" : "Run now",
                icon: "start",
                pending: model.running,
                hook: "job-run-now",
              }).on("click", JobPageMessage.ClickedRun()),
        ],
      }),
      h.div.class(bodyClass).children(
        h.div
          .class("flex flex-wrap items-center gap-3")
          .children(
            tabs,
            tab !== "overview" &&
              job.description !== "" &&
              h.p.class("min-w-0 flex-1 truncate-1 text-13 text-muted").children(job.description),
          ),
        Problem(h, model.error),
        tab === "overview"
          ? overview()
          : tab === "ui"
            ? JobUi(h, {
                key: `ui:${job.name}`,
                props: {
                  name: job.name,
                  description: job.description,
                  enabled: job.enabled,
                  revision: job.revision,
                  ui: job.spec.ui ?? null,
                  now,
                },
              })
            : tab === "code"
              ? codeTab()
              : tab === "runs"
                ? RunsList(h, { key: `runs:${job.name}`, props: { job: job.name, now, jobs: [] } })
                : tab === "triggers"
                  ? triggersTab()
                  : settingsTab(),
      ),
      runDialog(),
    )
  },
})
