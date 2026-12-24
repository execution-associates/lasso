// Throne's log as its API answers it (packages/server/src/log): entries, found
// by words and filters; one entry whole; and what is kept.
import { Schema } from "effect"
import { send } from "../settings/client.ts"

export const LogKind = Schema.Literals(["push", "message", "tool_call"])
export type LogKind = typeof LogKind.Type
export const LogState = Schema.Literals(["full", "masked", "excluded", "names"])

const entry = {
  id: Schema.Number,
  at: Schema.String,
  kind: LogKind,
  source: Schema.String,
  /** What the webhook it came by is called now. */
  via: Schema.optionalKey(Schema.String),
  from: Schema.String,
  to: Schema.String,
  thread: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  state: LogState,
  why: Schema.optionalKey(Schema.String),
}
export const LogHit = Schema.Struct({ ...entry, snippet: Schema.String })
export type LogHit = typeof LogHit.Type
export const LogWhole = Schema.Struct({
  ...entry,
  text: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
  cut: Schema.optionalKey(Schema.Boolean),
})
export type LogWhole = typeof LogWhole.Type

const Page = Schema.Struct({
  entries: Schema.Array(LogHit),
  next: Schema.optionalKey(Schema.Number),
})

export const searchLog = (q: {
  readonly query: string
  readonly kind: LogKind | null
  readonly before?: number
}) => {
  const params = new URLSearchParams({ limit: "50" })
  if (q.query.trim() !== "") params.set("query", q.query.trim())
  if (q.kind !== null) params.set("kind", q.kind)
  if (q.before !== undefined) params.set("before", String(q.before))
  return send(Schema.decodeUnknownSync(Page))("GET", `/api/log?${params}`)
}
export const readEntry = (id: number) =>
  send(Schema.decodeUnknownSync(LogWhole))("GET", `/api/log/entries/${id}`)

export const Keep = Schema.Literals(["full", "names", "off"])
export type Keep = typeof Keep.Type
const Days = Schema.NullOr(Schema.Number)
export const Term = Schema.Struct({
  kind: Schema.Literals(["word", "address", "pattern"]),
  value: Schema.String,
})
export type Term = typeof Term.Type
export const Exclusion = Schema.Struct({ name: Schema.String, terms: Schema.Array(Term) })
export type Exclusion = typeof Exclusion.Type
export const LogSettings = Schema.Struct({
  kinds: Schema.Struct({
    push: Schema.Boolean,
    message: Schema.Boolean,
    tool_call: Schema.Boolean,
  }),
  serversDefault: Schema.Literals(["all", "none"]),
  servers: Schema.Record(Schema.String, Keep),
  namesOnlyTools: Schema.Array(Schema.String),
  exclusions: Schema.Array(Exclusion),
  keepDays: Schema.Struct({ push: Days, message: Days, tool_call: Days }),
  wholeLogBots: Schema.Array(Schema.String),
  dropped: Schema.Number,
})
export type LogSettings = typeof LogSettings.Type

const settings = send(Schema.decodeUnknownSync(LogSettings))
export const readLogSettings = () => settings("GET", "/api/log/settings")
export const changeLogSettings = (change: unknown) => settings("PUT", "/api/log/settings", change)

const eventServers = send(
  Schema.decodeUnknownSync(Schema.Struct({ off: Schema.Array(Schema.String) })),
)
/** The servers whose events nobody takes. */
export const readEventServers = () => eventServers("GET", "/api/mcp-events/servers")
export const setEventServer = (id: string, on: boolean) =>
  eventServers("PUT", `/api/mcp-events/servers/${encodeURIComponent(id)}`, { on })
