// Jobs as throne's API answers them (packages/server/src/jobs/api.ts): jobs
// (a Bun script, its packages, its settings) with their triggers, last runs,
// shape and build; runs with their steps, log and children; alert rules; and
// the requests that change them.
import { Schema } from "effect"
import { request } from "../api.ts"

export const RunStatus = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
])
export type RunStatus = typeof RunStatus.Type

export const RunSummary = Schema.Struct({
  id: Schema.String,
  job_id: Schema.String,
  job: Schema.String,
  n: Schema.Number,
  revision: Schema.Number,
  /** The trigger that started it, if one did. */
  trigger_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  trigger_kind: Schema.String,
  status: RunStatus,
  step: Schema.NullOr(Schema.String),
  started_at: Schema.Number,
  ended_at: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  forked_from: Schema.NullOr(Schema.String),
  parent_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Which try of its run (settings.retries): 1, then one more for each retry. */
  attempt: Schema.optionalKey(Schema.Number),
  /** A failed run due to run again by itself: when. */
  retry_at: Schema.optionalKey(Schema.NullOr(Schema.Number)),
})
export type RunSummary = typeof RunSummary.Type

export const TriggerKind = Schema.Literals(["schedule", "webhook", "event"])
export type TriggerKind = typeof TriggerKind.Type

/** How a webhook's callers prove themselves: its key, or a Standard Webhooks or GitHub signature. */
export const HookAuth = Schema.Literals(["bearer", "standard", "github"])
export type HookAuth = typeof HookAuth.Type

export const Trigger = Schema.Struct({
  id: Schema.String,
  job_id: Schema.String,
  kind: TriggerKind,
  config: Schema.Unknown,
  auth: Schema.optionalKey(HookAuth),
  enabled: Schema.Boolean,
  next_fire: Schema.NullOr(Schema.Number),
  last_fired: Schema.NullOr(Schema.Number),
})
export type Trigger = typeof Trigger.Type

export const JobSettings = Schema.Struct({
  secrets: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The webhooks it pushes to: the script's name for each, and its id. */
  hooks: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  input: Schema.optionalKey(Schema.Unknown),
  one_at_a_time: Schema.optionalKey(Schema.Boolean),
  timeout_seconds: Schema.optionalKey(Schema.Number),
  retries: Schema.optionalKey(Schema.Number),
  retry_backoff_seconds: Schema.optionalKey(Schema.Number),
})
export type JobSettings = typeof JobSettings.Type

export const JobSpec = Schema.Struct({
  code: Schema.String,
  /** Its other files, by their path beside main.ts. */
  files: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The bot it fires, which throne does itself: its script is only shown. */
  bot: Schema.optionalKey(Schema.Struct({ bot: Schema.String, name: Schema.String })),
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  settings: Schema.optionalKey(JobSettings),
  /** A program kept running, not one that runs and ends. */
  service: Schema.optionalKey(Schema.Unknown),
  /** Its own UI tab: {spec} (json-render) or {html} (@throne/protocol's jobui.ts). */
  ui: Schema.optionalKey(Schema.Unknown),
})
export type JobSpec = typeof JobSpec.Type

/** How a revision's packages installed (build.ts). */
export const Build = Schema.Struct({
  ok: Schema.Boolean,
  at: Schema.Number,
  error: Schema.optionalKey(Schema.String),
  lock: Schema.optionalKey(Schema.String),
  resolved: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
export type Build = typeof Build.Type

/** A step the script names, in the order it is written (shapeOf). */
export const ShapeStep = Schema.Struct({
  kind: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  step: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(
    Schema.Array(Schema.Struct({ to: Schema.String, label: Schema.String })),
  ),
})
export type ShapeStep = typeof ShapeStep.Type

/** How a service job stands (packages/server/src/jobs/services.ts). */
export const ServiceView = Schema.Struct({
  state: Schema.Literals(["starting", "healthy", "unhealthy", "backing_off", "failing", "stopped"]),
  since: Schema.Number,
  run: Schema.NullOr(Schema.String),
  port: Schema.NullOr(Schema.Number),
  restarts: Schema.Number,
  last_exit: Schema.NullOr(Schema.String),
  next_start: Schema.NullOr(Schema.Number),
})
export type ServiceView = typeof ServiceView.Type

export const JobView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  revision: Schema.Number,
  spec: JobSpec,
  owner_kind: Schema.String,
  owner: Schema.String,
  created_at: Schema.Number,
  updated_at: Schema.Number,
  triggers: Schema.Array(Trigger),
  recent: Schema.Array(RunSummary),
  next_fire: Schema.NullOr(Schema.Number),
  /** A service job's; null before throne first looked at it. */
  service: Schema.optionalKey(Schema.NullOr(ServiceView)),
  shape: Schema.optionalKey(Schema.Array(ShapeStep)),
  /** get_job's: the secrets it reads, the packages it imports, how its revision built. */
  secrets: Schema.optionalKey(Schema.Array(Schema.String)),
  imports: Schema.optionalKey(Schema.Array(Schema.String)),
  build: Schema.optionalKey(Schema.NullOr(Build)),
})
export type JobView = typeof JobView.Type

export const StepKind = Schema.Literals(["step", "sleep", "wait", "child"])
export type StepKind = typeof StepKind.Type

export const StepRow = Schema.Struct({
  step: Schema.String,
  attempt: Schema.Number,
  kind: StepKind,
  wake_at: Schema.NullOr(Schema.Number),
  status: Schema.String,
  started_at: Schema.Number,
  ended_at: Schema.NullOr(Schema.Number),
  output: Schema.Unknown,
  exit_code: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
})
export type StepRow = typeof StepRow.Type

export const RunDetail = Schema.Struct({
  run: RunSummary,
  input: Schema.Unknown,
  output: Schema.Unknown,
  steps: Schema.Array(StepRow),
  children: Schema.Array(RunSummary),
  code: Schema.String,
  shape: Schema.Array(ShapeStep),
  /** Its job's settings.retries now: how many times a failed run runs again. */
  retries: Schema.optionalKey(Schema.Number),
})
export type RunDetail = typeof RunDetail.Type

/** A webhook's key or secret, answered once when it is made, rotated or given another auth kind. */
export const WebhookKey = Schema.Struct({
  path: Schema.String,
  key: Schema.String,
  auth: Schema.optionalKey(HookAuth),
})
export type WebhookKey = typeof WebhookKey.Type

export const AlertRule = Schema.Union([
  Schema.Struct({ when: Schema.Literal("failed") }),
  Schema.Struct({ when: Schema.Literal("no_success"), hours: Schema.Number }),
  Schema.Struct({ when: Schema.Literal("longer_than"), minutes: Schema.Number }),
])
export type AlertRule = typeof AlertRule.Type

export const JobAlertRule = Schema.Struct({
  id: Schema.String,
  job_id: Schema.NullOr(Schema.String),
  job: Schema.NullOr(Schema.String),
  rule: AlertRule,
  channel_ids: Schema.Array(Schema.Number),
  fired_at: Schema.NullOr(Schema.Number),
})
export type JobAlertRule = typeof JobAlertRule.Type

export const AlertChannel = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  kind: Schema.String,
  enabled: Schema.Boolean,
})
export type AlertChannel = typeof AlertChannel.Type

export type Got<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: string; readonly status: number }

const nonsense = "throne's answer made no sense"

const read =
  <A>(schema: Schema.Codec<A, unknown>) =>
  async (method: string, path: string, body?: unknown): Promise<Got<A>> => {
    const answer = await request(method, path, body)
    if (!answer.ok) return answer
    try {
      return { ok: true, value: Schema.decodeUnknownSync(schema)(answer.body) }
    } catch {
      return { ok: false, reason: nonsense, status: 0 }
    }
  }

const at = (name: string) => `/api/jobs/${encodeURIComponent(name)}`
const runAt = (id: string) => `/api/runs/${encodeURIComponent(id)}`

const Jobs = Schema.Struct({ jobs: Schema.Array(JobView) })
/** A change that did not build: the job is as it was. */
const Rejected = Schema.Struct({ error: Schema.String })
const OneJob = Schema.Struct({
  job: JobView,
  rejected: Schema.optionalKey(Rejected),
  /** A service's change that did not come up well: the revision before is back. */
  rolled_back: Schema.optionalKey(Rejected),
  /** A service that did not come up well, and stays so. */
  unhealthy: Schema.optionalKey(Rejected),
})
const Runs = Schema.Struct({ runs: Schema.Array(RunSummary) })
const OneRun = Schema.Struct({ run: RunSummary })
const Log = Schema.Struct({ log: Schema.String })
const Made = Schema.Struct({ trigger: Trigger, webhook: Schema.optionalKey(WebhookKey) })
const Rotated = Schema.Struct({ webhook: WebhookKey })
const Changed = Schema.Struct({ trigger: Trigger, webhook: Schema.optionalKey(WebhookKey) })
/** What a webhook answered throne's test send. */
export const HookTest = Schema.Struct({ status: Schema.Number, response: Schema.Unknown })
export type HookTest = typeof HookTest.Type
const Rules = Schema.Struct({ rules: Schema.Array(JobAlertRule) })
const Channels = Schema.Struct({ channels: Schema.Array(AlertChannel) })
const Secrets = Schema.Struct({ secrets: Schema.Array(Schema.Struct({ name: Schema.String })) })
const Anything = Schema.Unknown

export const listJobs = () => read(Jobs)("GET", "/api/jobs")
export const getJob = (name: string) => read(OneJob)("GET", at(name))

/** What a job is made or changed with: its script, packages and settings directly. */
export interface JobChange {
  readonly name?: string
  readonly description?: string
  readonly enabled?: boolean
  readonly code?: string
  /** Its other files by path: only those given change. */
  readonly files?: Readonly<Record<string, string>>
  readonly dependencies?: Readonly<Record<string, string>>
  readonly settings?: JobSettings
  /** Its UI tab: {spec} or {html}; null removes it. */
  readonly ui?: unknown
}
export const createJob = (body: JobChange & { readonly name: string }) =>
  read(OneJob)("POST", "/api/jobs", body)
export const updateJob = (name: string, body: JobChange) => read(OneJob)("PATCH", at(name), body)
/** Stops a service and starts it again; answers once it is healthy, or is not. */
export const restartService = (name: string) => read(OneJob)("POST", `${at(name)}/restart`, {})
export const deleteJob = (name: string) => read(Anything)("DELETE", at(name))
export const runJob = (name: string, input?: unknown) =>
  read(OneRun)("POST", `${at(name)}/runs`, input === undefined ? {} : { input })

export const listRuns = (filter: {
  readonly live?: boolean
  readonly job?: string
  readonly status?: RunStatus
  readonly since?: number
  readonly limit?: number
}) => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) {
    if (value !== undefined) query.set(key, String(value))
  }
  const text = query.toString()
  return read(Runs)("GET", `/api/runs${text === "" ? "" : `?${text}`}`)
}
export const getRun = (id: string) => read(RunDetail)("GET", runAt(id))
/** A run's log: every part in order, or one. */
export const readRunLog = (id: string, part?: number) =>
  read(Log)("GET", `${runAt(id)}/log${part === undefined ? "" : `?part=${part}`}`)
export const cancelRun = (id: string) => read(OneRun)("POST", `${runAt(id)}/cancel`, {})
export const retryRun = (id: string, fromStep?: string) =>
  read(OneRun)("POST", `${runAt(id)}/retry`, fromStep === undefined ? {} : { from_step: fromStep })
export const sendRunEvent = (id: string, topic: string, value: unknown) =>
  read(Anything)("POST", `${runAt(id)}/events`, { topic, value })

export const addTrigger = (name: string, kind: TriggerKind, config: unknown, auth?: HookAuth) =>
  read(Made)("POST", `${at(name)}/triggers`, {
    kind,
    config,
    ...(auth === undefined ? {} : { auth }),
  })
export const updateTrigger = (id: string, body: Record<string, unknown>) =>
  read(Changed)("PATCH", `/api/triggers/${encodeURIComponent(id)}`, body)
/** Sends a webhook a test POST through its own handler, keyed or signed as its kind says. */
export const testWebhook = (id: string) =>
  read(HookTest)("POST", `/api/triggers/${encodeURIComponent(id)}/test`, {})
export const removeTrigger = (id: string) =>
  read(Anything)("DELETE", `/api/triggers/${encodeURIComponent(id)}`)
export const rotateWebhook = (id: string) =>
  read(Rotated)("POST", `/api/triggers/${encodeURIComponent(id)}/rotate`, {})

export const listAlertRules = () => read(Rules)("GET", "/api/job-alerts")
export const addAlertRule = (body: {
  readonly job?: string
  readonly rule: AlertRule
  readonly channel_ids: ReadonlyArray<number>
}) => read(Anything)("POST", "/api/job-alerts", body)
export const removeAlertRule = (id: string) =>
  read(Anything)("DELETE", `/api/job-alerts/${encodeURIComponent(id)}`)
export const listAlertChannels = () => read(Channels)("GET", "/api/alerts/channels")
export const listSecretNames = () => read(Secrets)("GET", "/api/secrets")
