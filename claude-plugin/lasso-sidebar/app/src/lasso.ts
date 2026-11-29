// lasso's /api as Effect services: the Schemas of what the sidebar reads,
// the Queries that keep it live, and the Commands its buttons run.
//
// The mod runtime has no fetch of its own. The mod hands the app one request
// function over `$.http.fetch` (to lasso's local listener), which the `Lasso`
// service wraps, so everything here is plain Effect code a test can fake.
import { Command, Component, Query } from "@effect/ui"
import { Context, Data, Effect, Layer, Schema, Stream } from "effect"

// ------------------------------------------------------------------ service

export type Request = (
  method: "GET" | "POST",
  path: string,
  body?: unknown
) => Promise<{ status: number; text: string }>

export class LassoError extends Data.TaggedError("LassoError")<{ readonly message: string }> {}

export class Lasso extends Context.Service<Lasso, {
  readonly get: <S extends Schema.Top>(path: string, schema: S) => Effect.Effect<S["Type"], LassoError, S["DecodingServices"]>
  readonly post: (path: string, body: unknown) => Effect.Effect<void, LassoError>
}>()("lasso-sidebar/Lasso") {}

const call = (request: Request, method: "GET" | "POST", path: string, body?: unknown) =>
  Effect.tryPromise({
    try: () => request(method, path, body),
    catch: (e) => new LassoError({ message: `lasso is not reachable (${String(e)})` })
  }).pipe(
    Effect.flatMap((r) =>
      r.status >= 200 && r.status < 300
        ? Effect.succeed(r.text)
        : Effect.fail(new LassoError({ message: `${r.status}: ${r.text.trim().slice(0, 200)}` }))
    )
  )

export const lassoLayer = (request: Request) =>
  Layer.succeed(Lasso, {
    get: (path, schema) =>
      call(request, "GET", path).pipe(
        Effect.flatMap((text) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
            Effect.mapError((e) => new LassoError({ message: `unexpected answer from ${path}: ${String(e)}` }))
          )
        )
      ),
    post: (path, body) => Effect.asVoid(call(request, "POST", path, body))
  })

// ------------------------------------------------------------------ schemas

const opt = <S extends Schema.Top>(s: S) => Schema.optional(Schema.NullOr(s))

export const HostPane = Schema.Struct({
  host: Schema.String,
  host_label: opt(Schema.String),
  pane_id: Schema.String,
  workspace_id: opt(Schema.String),
  workspace_label: opt(Schema.String),
  pane_label: opt(Schema.String),
  tab_label: opt(Schema.String),
  terminal_title: opt(Schema.String),
  repo: opt(Schema.String),
  agent: opt(Schema.String),
  agent_status: opt(Schema.String),
  has_agent: opt(Schema.Boolean),
  focused: opt(Schema.Boolean),
  transcript_at: opt(Schema.Number)
})
export type HostPane = typeof HostPane.Type

export const Panes = Schema.Struct({
  panes: opt(Schema.Array(HostPane)),
  errors: opt(Schema.Record(Schema.String, Schema.String))
})
export type Panes = typeof Panes.Type

export const AskOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  default: opt(Schema.Boolean),
  detail: opt(Schema.String)
})

export const Ask = Schema.Struct({
  id: Schema.String,
  bot: Schema.String,
  agent: opt(Schema.Struct({ name: opt(Schema.String), host: Schema.String, pane_id: Schema.String })),
  area: opt(Schema.String),
  subject: opt(Schema.String),
  blocking: Schema.String,
  question: Schema.String,
  why: opt(Schema.String),
  options: opt(Schema.Array(AskOption)),
  allow_other: opt(Schema.Boolean),
  deadline: opt(Schema.String),
  state: Schema.String,
  snoozed_until: opt(Schema.String),
  created_at: Schema.String
})
export type Ask = typeof Ask.Type

export const AskInbox = Schema.Struct({
  asks: opt(Schema.Array(Ask)),
  counts: opt(Schema.Struct({ waiting: Schema.Number, snoozed: Schema.Number })),
  reason: opt(Schema.String)
})
export type AskInbox = typeof AskInbox.Type

export const UsageLimit = Schema.Struct({
  label: Schema.String,
  percent: Schema.Number,
  resetsAt: opt(Schema.String),
  countdown: opt(Schema.Boolean),
  elapsedPct: Schema.Number
})
export type UsageLimit = typeof UsageLimit.Type

export const UsageProvider = Schema.Struct({
  name: Schema.String,
  plan: opt(Schema.String),
  limits: opt(Schema.Array(UsageLimit)),
  err: opt(Schema.String)
})
export type UsageProvider = typeof UsageProvider.Type

export const Usage = Schema.Struct({
  providers: opt(Schema.Array(UsageProvider)),
  updatedAt: opt(Schema.String)
})
export type Usage = typeof Usage.Type

// ------------------------------------------------------------------ queries

// Each query follows lasso by polling: a stream that fetches now and then on
// every tick, each element replacing the entry. A failed fetch is an element
// too (`error`), so one hiccup does not end the stream.
export type Live<A> = { readonly value?: A; readonly error?: string }

const live = <S extends Schema.Top>(path: string, schema: S, every: `${number} seconds`) =>
  Effect.gen(function*() {
    const lasso = yield* Lasso
    return () =>
      Stream.tick(every).pipe(
        Stream.mapEffect(() =>
          lasso.get(path, schema).pipe(
            Effect.map((value): Live<S["Type"]> => ({ value })),
            Effect.catch((e: LassoError) => Effect.succeed<Live<S["Type"]>>({ error: e.message }))
          )
        )
      )
  })

const LiveOf = <S extends Schema.Top>(s: S) =>
  Schema.Struct({ value: Schema.optional(s), error: Schema.optional(Schema.String) })

export class FleetPanes extends Query.StreamService<FleetPanes>()("lasso/FleetPanes", {
  success: LiveOf(Panes)
}) {
  static readonly layer = this.toLayer(live("/api/all-panes", Panes, "3 seconds"))
}

export class Inbox extends Query.StreamService<Inbox>()("lasso/Inbox", {
  success: LiveOf(AskInbox)
}) {
  static readonly layer = this.toLayer(live("/api/asks?state=all", AskInbox, "4 seconds"))
}

export class UsageNow extends Query.StreamService<UsageNow>()("lasso/Usage", {
  success: LiveOf(Usage)
}) {
  static readonly layer = this.toLayer(live("/api/usage", Usage, "30 seconds"))
}

// ------------------------------------------------------------------ commands

// What a Command reports back: which one, on what, and whether lasso took it.
export const Outcome = Schema.Struct({
  action: Schema.Literals(["focus", "answer", "snooze", "drop"]),
  target: Schema.String,
  error: Schema.optional(Schema.String)
})
export type Outcome = typeof Outcome.Type

const report = (action: Outcome["action"], target: string) =>
  Effect.match({
    onSuccess: (): Outcome => ({ action, target }),
    onFailure: (e: LassoError): Outcome => ({ action, target, error: e.message })
  })

export class FocusPane extends Command.Service<FocusPane>()("lasso/FocusPane", {
  args: { host: Schema.String, pane_id: Schema.String, workspace_id: Schema.optional(Schema.String) },
  success: Outcome
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const lasso = yield* Lasso
      return ({ host, pane_id, workspace_id }) =>
        lasso.post(`/api/focus?host=${encodeURIComponent(host)}`, { pane_id, workspace_id }).pipe(
          report("focus", pane_id)
        )
    })
  )
}

export class AnswerAsk extends Command.Service<AnswerAsk>()("lasso/AnswerAsk", {
  args: { id: Schema.String, choice: Schema.optional(Schema.String), other: Schema.optional(Schema.String) },
  success: Outcome
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const lasso = yield* Lasso
      return ({ id, choice, other }) =>
        lasso.post(`/api/asks/${encodeURIComponent(id)}/answer`, { choice, other, via: "tap" }).pipe(
          report("answer", id)
        )
    })
  )
}

export class SnoozeAsk extends Command.Service<SnoozeAsk>()("lasso/SnoozeAsk", {
  args: { id: Schema.String, until: Schema.String },
  success: Outcome
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const lasso = yield* Lasso
      return ({ id, until }) =>
        lasso.post(`/api/asks/${encodeURIComponent(id)}/snooze`, { until }).pipe(report("snooze", id))
    })
  )
}

export class DropAsk extends Command.Service<DropAsk>()("lasso/DropAsk", {
  args: { id: Schema.String },
  success: Outcome
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function*() {
      const lasso = yield* Lasso
      return ({ id }) => lasso.post(`/api/asks/${encodeURIComponent(id)}/drop`, {}).pipe(report("drop", id))
    })
  )
}

export const layers = (request: Request) =>
  Layer.mergeAll(
    FleetPanes.layer,
    Inbox.layer,
    UsageNow.layer,
    FocusPane.layer,
    AnswerAsk.layer,
    SnoozeAsk.layer,
    DropAsk.layer
  ).pipe(Layer.provide(lassoLayer(request)))

export { Component }
