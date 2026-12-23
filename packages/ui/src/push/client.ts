// Pushes as lasso's API answers them (packages/server/src/push/actions.ts).
import { Schema as S } from "effect"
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
  filter: S.Array(Condition),
  digest: S.NullOr(S.Struct({ times: S.Array(S.String), zone: S.String })),
  shadow: S.Boolean,
  decision: S.optionalKey(
    S.Struct({ model: S.NullOr(S.String), rules: S.Array(S.Unknown), otherwise: S.String }),
  ),
  content: S.Literals(["inline", "pointer"]),
  enabled: S.Boolean,
  problem: S.optionalKey(S.String),
  held: S.optionalKey(S.Boolean),
})
export type Route = typeof Route.Type
export const Source = S.Struct({
  id: S.String,
  name: S.String,
  kind: S.Literals(["webhook", "event", "job"]),
  owner: S.String,
  enabled: S.Boolean,
  last: S.NullOr(S.String),
  url: S.optionalKey(S.String),
  auth: S.optionalKey(S.NullOr(Auth)),
  event: S.optionalKey(S.Struct({ name: S.String, arguments: S.Record(S.String, S.Unknown) })),
  state: S.optionalKey(S.String),
  routes: S.Array(Route),
})
export type Source = typeof Source.Type
export const Delivery = S.Struct({
  id: S.Number,
  entry: S.NullOr(S.Number),
  state: S.String,
  at: S.String,
  error: S.optionalKey(S.String),
  outcome: S.optionalKey(S.String),
  verdict: S.optionalKey(
    S.Struct({
      rule: S.NullOr(S.String),
      unclassified: S.optionalKey(S.String),
    }),
  ),
})
export type Delivery = typeof Delivery.Type
const Made = S.Struct({
  source: Source,
  secret: S.optionalKey(S.String),
  how: S.optionalKey(S.String),
})
export type Made = typeof Made.Type

const base = "/api/pushes"
const id = encodeURIComponent
const made = send(S.decodeUnknownSync(Made))
const done = send(() => undefined)
export const listPushes = () =>
  send(S.decodeUnknownSync(S.Struct({ sources: S.Array(Source) })))("GET", base)
export const createPush = (input: unknown) => made("POST", base, input)
export const changeRoute = (route: string, change: unknown) =>
  made("PATCH", `${base}/routes/${id(route)}`, change)
export const removeSource = (source: string) => done("DELETE", `${base}/sources/${id(source)}`)
export const removeRoute = (route: string) =>
  send(() => undefined)("DELETE", `${base}/routes/${id(route)}`)
export const renameSource = (source: string, name: string) =>
  made("PATCH", `${base}/sources/${id(source)}`, { name })
export const rotate = (source: string, auth?: Auth) =>
  made("POST", `${base}/sources/${id(source)}/rotate`, auth === undefined ? {} : { auth })
export const testPush = (source: string) => done("POST", `${base}/sources/${id(source)}/test`, {})
export const listDeliveries = (route: string) =>
  send(S.decodeUnknownSync(S.Struct({ deliveries: S.Array(Delivery) })))(
    "GET",
    `${base}/routes/${id(route)}/deliveries?limit=8`,
  )
export const retryDelivery = (route: string, delivery: number) =>
  done("POST", `${base}/routes/${id(route)}/deliveries/${delivery}/retry`, {})
export const listEvents = () =>
  send(
    S.decodeUnknownSync(
      S.Struct({
        events: S.Array(S.Struct({ name: S.String, description: S.optionalKey(S.String) })),
      }),
    ),
  )("GET", "/api/mcp-events")
