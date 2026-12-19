// Jobs as lasso's API answers them (packages/server/src/jobs/api.ts): jobs
// with their triggers and last runs, runs with their steps, and the requests
// that change them. A spec arrives as JSON and is read through spec.ts.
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
  trigger_kind: Schema.String,
  status: RunStatus,
  step: Schema.NullOr(Schema.String),
  started_at: Schema.Number,
  ended_at: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  forked_from: Schema.NullOr(Schema.String),
})
export type RunSummary = typeof RunSummary.Type

export const TriggerKind = Schema.Literals(["schedule", "webhook", "event"])
export type TriggerKind = typeof TriggerKind.Type

export const Trigger = Schema.Struct({
  id: Schema.String,
  job_id: Schema.String,
  kind: TriggerKind,
  config: Schema.Unknown,
  enabled: Schema.Boolean,
  next_fire: Schema.NullOr(Schema.Number),
  last_fired: Schema.NullOr(Schema.Number),
})
export type Trigger = typeof Trigger.Type

export const JobView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  revision: Schema.Number,
  spec: Schema.Unknown,
  owner_kind: Schema.String,
  owner: Schema.String,
  created_at: Schema.Number,
  updated_at: Schema.Number,
  triggers: Schema.Array(Trigger),
  recent: Schema.Array(RunSummary),
  next_fire: Schema.NullOr(Schema.Number),
  /** get_job's: the secrets its steps read, by name. */
  secrets: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type JobView = typeof JobView.Type

export const StepRow = Schema.Struct({
  step: Schema.String,
  attempt: Schema.Number,
  function_id: Schema.NullOr(Schema.Number),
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
  steps: Schema.Array(StepRow),
  spec: Schema.Unknown,
})
export type RunDetail = typeof RunDetail.Type

/** A webhook's key, answered once when it is made or rotated. */
export const WebhookKey = Schema.Struct({ path: Schema.String, key: Schema.String })
export type WebhookKey = typeof WebhookKey.Type

export type Got<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: string; readonly status: number }

const nonsense = "lasso's answer made no sense"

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
const OneJob = Schema.Struct({ job: JobView })
const Runs = Schema.Struct({ runs: Schema.Array(RunSummary) })
const OneRun = Schema.Struct({ run: RunSummary })
const Log = Schema.Struct({ log: Schema.String })
const Made = Schema.Struct({ trigger: Trigger, webhook: Schema.optionalKey(WebhookKey) })
const Rotated = Schema.Struct({ webhook: WebhookKey })
const Anything = Schema.Unknown

export const listJobs = () => read(Jobs)("GET", "/api/jobs")
export const getJob = (name: string) => read(OneJob)("GET", at(name))
export const createJob = (body: Record<string, unknown>) => read(OneJob)("POST", "/api/jobs", body)
export const updateJob = (name: string, body: Record<string, unknown>) =>
  read(OneJob)("PATCH", at(name), body)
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
export const readRunLog = (id: string, step: string, attempt?: number) =>
  read(Log)(
    "GET",
    `${runAt(id)}/log?step=${encodeURIComponent(step)}${attempt === undefined ? "" : `&attempt=${attempt}`}`,
  )
export const cancelRun = (id: string) => read(OneRun)("POST", `${runAt(id)}/cancel`, {})
export const retryRun = (id: string, fromStep?: string) =>
  read(OneRun)("POST", `${runAt(id)}/retry`, fromStep === undefined ? {} : { from_step: fromStep })
export const sendRunEvent = (id: string, topic: string, value: unknown) =>
  read(Anything)("POST", `${runAt(id)}/events`, { topic, value })

export const addTrigger = (name: string, kind: TriggerKind, config: unknown) =>
  read(Made)("POST", `${at(name)}/triggers`, { kind, config })
export const updateTrigger = (id: string, body: Record<string, unknown>) =>
  read(Anything)("PATCH", `/api/triggers/${encodeURIComponent(id)}`, body)
export const removeTrigger = (id: string) =>
  read(Anything)("DELETE", `/api/triggers/${encodeURIComponent(id)}`)
export const rotateWebhook = (id: string) =>
  read(Rotated)("POST", `/api/triggers/${encodeURIComponent(id)}/rotate`, {})
