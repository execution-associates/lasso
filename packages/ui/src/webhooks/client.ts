// What comes into throne as its API answers it (packages/server/src/push/actions.ts, webhooks.ts).
import { Schema as S } from "effect"
import { LogHit } from "../log/client.ts"
import { send } from "../settings/client.ts"

export const Auth = S.Literals(["bearer", "standard", "github"])
export type Auth = typeof Auth.Type
export const Condition = S.Struct({
  field: S.String,
  op: S.Literals(["is", "is_not", "contains", "matches", "exists"]),
  value: S.optionalKey(S.Union([S.String, S.Array(S.String)])),
})
export type Condition = typeof Condition.Type
export const Route = S.Struct({
  id: S.String,
  name: S.String,
  to: S.NullOr(S.String),
  /** The id of the Claude project it goes to, whose name may have changed since. */
  project: S.optionalKey(S.String),
  filter: S.Array(Condition),
  digest: S.NullOr(S.Struct({ times: S.Array(S.String), zone: S.String })),
  shadow: S.Boolean,
  decision: S.optionalKey(
    S.Struct({ model: S.NullOr(S.String), rules: S.Array(S.Unknown), otherwise: S.String }),
  ),
  content: S.Literals(["inline", "pointer"]),
  instructions: S.optionalKey(S.String),
  enabled: S.Boolean,
  problem: S.optionalKey(S.String),
  held: S.optionalKey(S.Boolean),
  /** Of the last seven days. */
  failed: S.optionalKey(S.Number),
  waiting: S.optionalKey(S.Number),
})
export type Route = typeof Route.Type
const Job = S.Struct({ id: S.String, name: S.String })
/** A webhook, an MCP event, a webhook that starts a job (job) or a bot's channel server (channel). */
export const Source = S.Struct({
  id: S.String,
  name: S.String,
  kind: S.Literals(["webhook", "event", "job", "channel"]),
  owner: S.String,
  enabled: S.Boolean,
  last: S.NullOr(S.String),
  url: S.optionalKey(S.String),
  auth: S.optionalKey(S.NullOr(Auth)),
  event: S.optionalKey(S.Struct({ name: S.String, arguments: S.Record(S.String, S.Unknown) })),
  state: S.optionalKey(S.String),
  routes: S.Array(Route),
  /** The jobs that push to it. */
  jobs: S.Array(Job),
  /** The job it starts. */
  starts: S.optionalKey(Job),
  /** The bot a channel or a job's webhook is for. */
  bot: S.optionalKey(S.String),
})
export type Source = typeof Source.Type
/** What became of an arrival on one of the ways out. */
export const Became = S.Struct({
  id: S.Number,
  route: S.String,
  to: S.NullOr(S.String),
  state: S.String,
  outcome: S.String,
  error: S.optionalKey(S.String),
  rule: S.optionalKey(S.NullOr(S.String)),
  unclassified: S.optionalKey(S.String),
})
export type Became = typeof Became.Type
export const Arrival = S.Struct({
  ...LogHit.fields,
  became: S.Array(Became),
  run: S.optionalKey(S.Struct({ id: S.String, status: S.String, error: S.optionalKey(S.String) })),
})
export type Arrival = typeof Arrival.Type
const Made = S.Struct({
  source: S.Struct({ id: S.String }),
  secret: S.optionalKey(S.String),
  how: S.optionalKey(S.String),
})
export type Made = typeof Made.Type

const base = "/api/pushes"
const id = encodeURIComponent
const made = send(S.decodeUnknownSync(Made))
const done = send(() => undefined)
export const listWebhooks = () =>
  send(S.decodeUnknownSync(S.Struct({ webhooks: S.Array(Source) })))("GET", "/api/webhooks")
export const listArrivals = (source: string, query: string, before: number | null) => {
  const params = new URLSearchParams({ limit: "30" })
  if (query.trim() !== "") params.set("query", query.trim())
  if (before !== null) params.set("before", String(before))
  return send(
    S.decodeUnknownSync(S.Struct({ entries: S.Array(Arrival), next: S.optionalKey(S.Number) })),
  )("GET", `/api/webhooks/${id(source)}/log?${params}`)
}
export const createPush = (input: unknown) => made("POST", base, input)
export const changeRoute = (route: string, change: unknown) =>
  made("PATCH", `${base}/routes/${id(route)}`, change)
/** With the jobs that push to it named to the person first. */
export const removeSource = (source: string) =>
  done("DELETE", `${base}/sources/${id(source)}?anyway=true`)
export const closeSource = (source: string) =>
  made("PATCH", `${base}/sources/${id(source)}`, { outside: false })
export const removeRoute = (route: string) =>
  send(() => undefined)("DELETE", `${base}/routes/${id(route)}`)
export const renameSource = (source: string, name: string) =>
  made("PATCH", `${base}/sources/${id(source)}`, { name })
export const rotate = (source: string, auth?: Auth) =>
  made("POST", `${base}/sources/${id(source)}/rotate`, auth === undefined ? {} : { auth })
export const testPush = (source: string) => done("POST", `${base}/sources/${id(source)}/test`, {})
export const retryDelivery = (route: string, delivery: number) =>
  done("POST", `${base}/routes/${id(route)}/deliveries/${delivery}/retry`, {})
/** The Duet channels and Claude projects a push can go to; null for one that could not be read. */
export const listCoordinators = () =>
  send(
    S.decodeUnknownSync(
      S.Struct({
        duet: S.NullOr(S.Array(S.Struct({ channel: S.String }))),
        projects: S.NullOr(S.Array(S.Struct({ id: S.String, name: S.String }))),
        problem: S.optionalKey(S.String),
      }),
    ),
  )("GET", "/api/coordinators")
export const listEvents = () =>
  send(
    S.decodeUnknownSync(
      S.Struct({
        events: S.Array(S.Struct({ name: S.String, description: S.optionalKey(S.String) })),
      }),
    ),
  )("GET", "/api/mcp-events")
