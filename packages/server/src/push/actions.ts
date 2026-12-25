// The tools and routes over pushes: what comes in, where it goes, and how it
// went. The person and agents manage all of them; a bot only its own, which
// go to itself.
import { Schema as S } from "effect"
import { action, ActionError, type ThroneAction } from "../actions.ts"
import { gatewayContext } from "../gateway/http.ts"
import type { Caller } from "../gateway/registry.ts"
import { signedHeaders } from "../jobs/hook.ts"
import { DecisionInput } from "../decisions/actions.ts"
import { asksModel, badDecision, type Decision } from "../decisions/rules.ts"
import { badCondition, instructionsCap } from "./match.ts"
import {
  type Condition,
  type Digest,
  type Gather,
  type PushItem,
  type PushTarget,
  type Route,
  type Source,
} from "./model.ts"
import { type WebhookDeps, webhookActions } from "./webhooks.ts"
import { PushError, type PushStore, type RouteFields, whoOfTarget } from "./store.ts"

export interface PushDeps {
  readonly store: PushStore
  /** Who a caller really is: a bot asking from its terminal is that bot. Undefined when throne cannot tell. */
  readonly acting: (caller: Caller) => Caller | undefined
  /** The live bot or agent a principal names; undefined when there is none. */
  readonly target: (principal: string) => Promise<PushTarget | undefined>
  /** The Claude project with that id or exactly that name; throws, saying which there are. */
  readonly project: (given: string) => Promise<{ readonly id: string; readonly name: string }>
  /** The job with that id or name, which runs and ends; throws when there is none such. */
  readonly job: (given: string) => Promise<BoundJob>
  /** Brings an event source's subscription up, or tells why it cannot be. */
  readonly watch: (source: Source, caller: Caller) => Promise<void>
  readonly unwatch: (source: Source) => Promise<void>
  /** Whether the caller may take that source's event itself. */
  readonly mayTake: (source: Source, caller: Caller) => Promise<boolean>
  /** An event source's subscription as it stands: `active`, or what is wrong with it. */
  readonly watching: (source: Source) => Promise<string>
  /** Runs a request through the webhook as a sender's would. */
  readonly hook: (request: Request, id: string) => Promise<Response>
  readonly poke: () => void
  /** Why a decision's questions cannot be asked of its model, or undefined. */
  readonly badModel: (decision: Decision) => Promise<string | undefined>
  readonly url: (path: string) => string
  /** The jobs bound to each source, by its id. */
  readonly bound: () => Promise<ReadonlyMap<string, ReadonlyArray<BoundJob>>>
  /** What the list of everything that comes in is made of beside the sources. */
  readonly rest: Pick<WebhookDeps, "log" | "jobHooks" | "bots">
}
export interface BoundJob {
  readonly id: string
  readonly name: string
}

const optional = S.optionalKey
const Auth = S.Literals(["bearer", "standard", "github"])
const ConditionInput = S.Struct({
  field: S.String.annotate({
    description:
      "text, title, from, header:<name>, facts.<path>, or a path in the JSON that came in, such as pull_request.merged.",
  }),
  op: S.Literals(["is", "is_not", "contains", "matches", "exists"]),
  value: optional(S.Union([S.String, S.Array(S.String)])),
})
const To = S.Struct({
  bot: optional(S.String),
  agent: optional(S.String),
  duet: optional(
    S.String.annotate({ description: "A Duet channel; Claude is the person's main one." }),
  ),
  project: optional(
    S.String.annotate({
      description:
        "A Claude project, by its id (chan_…) or exact name: its coordinator. list_coordinators has them.",
    }),
  ),
  job: optional(
    S.String.annotate({
      description:
        "A job, by its name or id, that runs and ends: each message starts a run, its input {source, items: [{id, entry, at, from, title, text, note, data, facts}]}, whole. It decides for itself, so the route takes no decision, digest or instructions.",
    }),
  ),
}).annotate({ description: "One of them. Left out, what comes in is only kept in the log." })
const DigestInput = S.Struct({
  times: S.Array(S.String).annotate({ description: "HH:MM, each time of day it is sent." }),
  zone: optional(S.String.annotate({ description: "Such as America/Los_Angeles." })),
})
const GatherInput = S.Struct({
  by: S.String.annotate({ description: "A field, as a condition names one: facts.thread." }),
  quiet_seconds: S.Number,
  most_seconds: optional(
    S.Number.annotate({ description: "Ten times quiet_seconds if left out." }),
  ),
})
const routeInput = {
  to: optional(S.NullOr(To)),
  filter: optional(
    S.Array(ConditionInput).annotate({
      description:
        "All must hold. is, is_not, contains and matches take one value or several; matches is text with * for anything.",
    }),
  ),
  digest: optional(
    S.NullOr(DigestInput).annotate({
      description: "Send what gathers at these times as one message, instead of as it comes.",
    }),
  ),
  gather: optional(
    S.NullOr(GatherInput).annotate({
      description:
        "To a job only: items with the same value in a field go as one run, once none has come for quiet_seconds, or most_seconds after the first.",
    }),
  ),
  decision: optional(
    S.NullOr(DecisionInput).annotate({
      description:
        "Decide each item's outcome: rules in order, the first that holds, on the item, on a decision model's answers, or both. What the model does not answer is delivered.",
    }),
  ),
  shadow: optional(S.Boolean.annotate({ description: "Decide and record, and send nothing." })),
  content: optional(
    S.Literals(["inline", "pointer"]).annotate({
      description: "inline: what came in, up to 4000 characters. pointer: only its log id.",
    }),
  ),
  instructions: optional(
    S.NullOr(S.String).annotate({
      description:
        "What to do with what arrives, in your words, up to 1000 characters: said once with each message, outside the marks around the data.",
    }),
  ),
  enabled: optional(S.Boolean),
}
/** Why a route only watches though nobody asked it to. */
export const modelChanged =
  "its model changed, and numbers set for one do not hold for another: look at what it decides, then let it send"
const nameRule = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/

export function pushActions(deps: PushDeps): ReadonlyArray<ThroneAction> {
  const { store } = deps

  /** The bot asking, which works on its own pushes only; null for the person and agents. */
  const asking = (): string | null => {
    const { principal } = acting()
    return principal?.startsWith("bot:") ? principal : null
  }
  const acting = (): Caller => {
    const caller = gatewayContext.getStore()
    if (!caller) throw new ActionError("pushes need a caller throne knows", 403)
    const who = deps.acting(caller)
    if (!who) throw new ActionError("throne cannot tell who this agent works for", 503)
    return who
  }
  const said = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof PushError) throw new ActionError(error.message, error.status)
      throw error
    }
  }
  const sourceFor = async (ref: string): Promise<Source> => {
    const self = asking()
    const found = await store.source(ref)
    if (!found || (self !== null && found.owner !== self))
      throw new ActionError(`no push source ${ref}`, 404)
    return found
  }
  const routeFor = async (id: string): Promise<{ route: Route; source: Source }> => {
    const route = await store.route(id)
    if (!route) throw new ActionError(`no push route ${id}`, 404)
    return { route, source: await sourceFor(route.source) }
  }

  /** Whether the caller may say where a source's items go. */
  const mayAim = async (source: Source): Promise<void> => {
    // A bot's own pushes go to that bot alone, so what it may change is only its own.
    if (source.owner !== (asking() ?? "you"))
      throw new ActionError(`${source.name} is ${source.owner}'s own; make another`, 403)
    if (source.kind === "event" && !(await deps.mayTake(source, acting())))
      throw new ActionError(`${source.event!.name} is not for this caller`, 403)
  }

  const targetOf = async (to: typeof To.Type | null | undefined): Promise<PushTarget | null> => {
    const self = asking()
    const named = Object.entries(to ?? {}).filter(([, value]) => value !== undefined)
    if (named.length > 1)
      throw new ActionError("a route goes to one bot, agent, Duet channel, Claude project or job")
    if (named.length === 0) {
      if (self === null) return null
      return targetNamed(self)
    }
    const [kind, value] = named[0] as [string, string]
    if (kind === "duet") {
      if (self !== null) throw new ActionError("a bot's pushes go to itself", 403)
      const channel = value.trim() || "Claude"
      if (channel.length > 80 || /["\r\n\t]/.test(channel))
        throw new ActionError("not a Duet channel's name")
      return { kind: "duet", channel }
    }
    if (kind === "project") {
      if (self !== null) throw new ActionError("a bot's pushes go to itself", 403)
      const { id, name } = await deps.project(value)
      return { kind: "project", id, name }
    }
    if (kind === "job") {
      if (self !== null) throw new ActionError("a bot's pushes go to itself", 403)
      const { id, name } = await deps.job(value)
      return { kind: "job", id, name }
    }
    const principal = `${kind}:${value}`
    if (self !== null && principal !== self)
      throw new ActionError("a bot's pushes go to itself", 403)
    return targetNamed(principal)
  }
  const targetNamed = async (principal: string): Promise<PushTarget> => {
    const found = await deps.target(principal)
    if (!found) throw new ActionError(`no live ${principal.replace(":", " ")}`, 404)
    return found
  }
  const conditions = (filter: ReadonlyArray<Condition>) => {
    if (filter.length > 20) throw new ActionError("a route has at most 20 conditions")
    for (const one of filter) {
      const why = badCondition(one)
      if (why) throw new ActionError(why)
    }
    return filter
  }
  const digestOf = (given: typeof DigestInput.Type | null): Digest | null => {
    if (given === null) return null
    const zone = given.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone })
    } catch {
      throw new ActionError(`${zone} is not a time zone`)
    }
    const times = [...new Set(given.times)].toSorted()
    if (times.length === 0 || times.some((one) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(one)))
      throw new ActionError("a digest's times are HH:MM, on a 24-hour clock")
    return { times, zone }
  }

  const gatherOf = (given: typeof GatherInput.Type | null): Gather | null => {
    if (given === null) return null
    const { by, quiet_seconds: quiet } = given
    const most = given.most_seconds ?? quiet * 10
    const bad = badCondition({ field: by, op: "exists" })
    if (bad) throw new ActionError(bad)
    if (!(quiet >= 1 && quiet <= 3600 && most >= quiet && most <= 86_400))
      throw new ActionError(
        "quiet_seconds is 1 to 3600, and most_seconds from quiet_seconds to 86400",
      )
    return { by, quiet_seconds: quiet, most_seconds: most }
  }

  const instructionsOf = (given: string | null | undefined, was?: Route): string | null => {
    if (given === undefined) return was?.instructions ?? null
    const text = given?.trim() ?? ""
    if (text.length > instructionsCap)
      throw new ActionError(`instructions are at most ${instructionsCap} characters`)
    return text === "" ? null : text
  }

  type RouteInput = {
    readonly [K in keyof typeof routeInput]?: (typeof routeInput)[K]["Type"] | undefined
  }
  const fields = async (
    name: string,
    given: RouteInput,
    was?: Route,
    from?: Source,
  ): Promise<RouteFields> => {
    const target = given.to === undefined && was ? was.target : await targetOf(given.to)
    const kept = target?.kind === "job" ? (was?.gather ?? null) : null
    const gather = given.gather === undefined ? kept : gatherOf(given.gather)
    if (gather !== null && target?.kind !== "job")
      throw new ActionError("only a route to a job gathers")
    if (target?.kind === "job") {
      const { decision, digest, instructions, content } = { ...was, ...given }
      if (decision != null || digest != null || (instructions ?? "") !== "")
        throw new ActionError(
          "a job decides for itself: its route takes no decision, digest or instructions",
        )
      if (content === "pointer")
        throw new ActionError("a job is given what came in, not its log id: content is inline")
      // One there already can still be turned off, or changed otherwise.
      const aims = given.to !== undefined || given.enabled === true
      const pushes = from && aims ? ((await deps.bound()).get(from.id) ?? []) : []
      if (pushes.some((one) => one.id === target.id))
        throw new ActionError(`${target.name} pushes to ${from!.name}: it would start itself`, 409)
    }
    const digest = given.digest === undefined ? (was?.digest ?? null) : digestOf(given.digest)
    const decision =
      given.decision === undefined ? (was?.decision ?? null) : (given.decision as Decision | null)
    if (decision !== null && given.decision !== undefined) {
      const bad = badDecision(decision) ?? (await deps.badModel(decision))
      if (bad) throw new ActionError(bad)
    }
    const gathers =
      decision?.otherwise === "digest" || decision?.rules.some((one) => one.outcome === "digest")
    if (gathers && digest === null)
      throw new ActionError("a rule puts items in a digest: give the digest its times")
    // Another model means its numbers otherwise: it only watches until it is let send.
    const changed =
      was?.decision != null &&
      decision !== null &&
      asksModel(decision) &&
      was.decision.model !== decision.model
    return {
      name,
      decision,
      target,
      gather,
      filter: conditions(given.filter ?? was?.filter ?? []),
      digest,
      outcome: digest === null ? "deliver" : "digest",
      mode:
        given.shadow === undefined
          ? changed
            ? "shadow"
            : (was?.mode ?? "live")
          : given.shadow
            ? "shadow"
            : "live",
      content: given.content ?? was?.content ?? "inline",
      instructions: instructionsOf(given.instructions, was),
      enabled: given.enabled ?? was?.enabled ?? true,
    }
  }

  const routeView = (route: Route) => ({
    id: route.id,
    name: route.name,
    to: whoOfTarget(route.target) ?? null,
    // `to` has the name it had then; this is the project it is.
    ...(route.target?.kind === "project" ? { project: route.target.id } : {}),
    filter: route.filter,
    digest: route.digest,
    ...(route.gather === null ? {} : { gather: route.gather }),
    ...(route.decision === null ? {} : { decision: route.decision }),
    shadow: route.mode === "shadow",
    content: route.content,
    ...(route.instructions === null ? {} : { instructions: route.instructions }),
    enabled: route.enabled,
    ...(route.problem === null ? {} : { problem: route.problem }),
    ...(route.held_to === null ? {} : { held: true }),
  })
  const sourceView = async (source: Source) => ({
    id: source.id,
    name: source.name,
    kind: source.kind,
    owner: source.owner,
    enabled: source.enabled,
    last: source.last === null ? null : new Date(source.last).toISOString(),
    // Closed to the outside, a webhook has no address to give.
    ...(source.kind === "webhook"
      ? {
          auth: source.auth,
          ...(source.auth === null ? {} : { url: deps.url(`/hooks/in/${source.id}`) }),
        }
      : {}),
    ...(source.event === null ? {} : { event: source.event, state: await deps.watching(source) }),
    routes: (await store.routes(source.id)).map(routeView),
  })
  const how = (source: Source) =>
    source.auth === "bearer"
      ? "Send it as authorization: Bearer <secret>."
      : source.auth === "github"
        ? "Give it to GitHub as the webhook's secret."
        : "It signs each request as Standard Webhooks do."

  return [
    ...webhookActions({
      ...deps.rest,
      db: store.db,
      store,
      asking,
      sourceView,
      bound: deps.bound,
      url: deps.url,
    }),
    action({
      name: "list_pushes",
      description:
        "What is pushed into throne and where it goes: each source (a webhook, an MCP event) with its routes to bots, agents, Duet, Claude projects and jobs. A bot sees its own.",
      method: "GET",
      path: "pushes",
      run: async () => {
        const self = asking()
        return {
          sources: await Promise.all((await store.sources(self ?? undefined)).map(sourceView)),
        }
      },
    }),
    action({
      name: "create_push",
      description:
        "Push something into a long-running bot, an agent, a Duet channel, the coordinator of a Claude project or a job as it happens. from: job makes a webhook only throne's jobs push to, by a binding (create_job's settings.hooks); webhook makes one that is also open to the outside, at an address anything can POST to (its secret is in the answer, this once); event takes an MCP event by its name in list_mcp_events; source adds a route to one there already. What comes in is kept in the log and arrives marked as data.",
      method: "POST",
      path: "pushes",
      strict: true,
      input: S.Struct({
        name: S.String.annotate({ description: "What it is, such as Deploys. Shown on arrival." }),
        from: S.Struct({
          webhook: optional(
            Auth.annotate({
              description:
                "How senders prove themselves: bearer (a key), standard (Standard Webhooks signature), github.",
            }),
          ),
          event: optional(
            S.Struct({
              name: S.String,
              arguments: optional(S.Record(S.String, S.Unknown)),
            }),
          ),
          job: optional(S.Boolean),
          source: optional(S.String.annotate({ description: "A source's id or name." })),
        }),
        ...routeInput,
      }),
      run: ({ name: given, from, ...route }) =>
        said(async () => {
          const name = given.trim()
          if (!nameRule.test(name))
            throw new ActionError("a push's name is letters, digits, spaces, . _ or -, at most 64")
          const kinds = [from.webhook, from.event, from.job || undefined, from.source].filter(
            (one) => one !== undefined,
          )
          if (kinds.length !== 1)
            throw new ActionError("from is one of webhook, event, job or source")
          // Everything is checked before anything is made.
          const source = from.source === undefined ? undefined : await sourceFor(from.source)
          const made = await fields(name, route, undefined, source)
          if (source !== undefined) {
            await mayAim(source)
            await store.saveRoute(source.id, made)
            return { source: await sourceView(source) }
          }
          const { source: added, secret } = await store.addSource({
            name,
            owner: asking() ?? "you",
            kind: from.event ? "event" : "webhook",
            auth: from.webhook,
            event: from.event && {
              name: from.event.name,
              arguments: from.event.arguments ?? {},
            },
          })
          try {
            await store.saveRoute(added.id, made)
            if (added.kind === "event") await deps.watch(added, acting())
          } catch (error) {
            await store.removeSource(added.id)
            throw error
          }
          return {
            source: await sourceView(added),
            ...(secret === undefined ? {} : { secret, how: how(added) }),
          }
        }),
    }),
    action({
      name: "update_push_route",
      description: "Change a push's route: only the fields given.",
      method: "PATCH",
      path: "pushes/routes/:id",
      strict: true,
      input: S.Struct({ id: S.String, name: optional(S.String), ...routeInput }),
      run: ({ id, name, ...change }) =>
        said(async () => {
          const { route, source } = await routeFor(id)
          if (change.to !== undefined) await mayAim(source)
          const next = name?.trim() ?? route.name
          if (!nameRule.test(next)) throw new ActionError("not a push's name")
          const made = await fields(next, change, route, source)
          // Held until it is let send in so many words: nothing else that is changed lets go of it.
          const hold =
            change.shadow !== undefined
              ? "release"
              : made.mode === "shadow" && route.mode === "live"
                ? { why: modelChanged }
                : null
          await store.saveRoute(source.id, made, route.id, hold)
          deps.poke()
          return { source: await sourceView(source) }
        }),
    }),
    action({
      name: "delete_push_route",
      description: "Stop a push's route. Its source stays, and so does what the log has of it.",
      method: "DELETE",
      path: "pushes/routes/:id",
      strict: true,
      input: S.Struct({ id: S.String }),
      run: ({ id }) =>
        said(async () => {
          const { route, source } = await routeFor(id)
          await store.removeRoute(route.id)
          return { source: await sourceView(source) }
        }),
    }),
    action({
      name: "delete_push_source",
      description:
        "Remove a push source and its routes: its webhook answers 404 from then on, its event is unsubscribed. What the log has of it stays. Refused while jobs are bound to it, naming them, unless anyway.",
      method: "DELETE",
      path: "pushes/sources/:id",
      strict: true,
      input: S.Struct({ id: S.String, anyway: optional(S.Union([S.Boolean, S.String])) }),
      run: ({ id, anyway }) =>
        said(async () => {
          const source = await sourceFor(id)
          const jobs = (await deps.bound()).get(source.id) ?? []
          if (jobs.length > 0 && String(anyway) !== "true")
            throw new ActionError(
              asking() === null
                ? `${jobs.map((one) => one.name).join(", ")} push${jobs.length === 1 ? "es" : ""} to ${source.name}: a run that does would fail`
                : `jobs push to ${source.name}, and their runs would fail`,
              409,
            )
          if (source.kind === "event") await deps.unwatch(source)
          await store.removeSource(source.id)
          return { ok: true }
        }),
    }),
    action({
      name: "update_push_source",
      description:
        "Rename a push source (its address, its secret, the jobs bound to it and its log stay), or open a webhook to the outside or close it. outside: bearer, standard or github gives it an address with a new secret, in the answer this once; false closes it, and only jobs push to it.",
      method: "PATCH",
      path: "pushes/sources/:id",
      strict: true,
      input: S.Struct({
        id: S.String,
        name: optional(S.String),
        outside: optional(S.Union([Auth, S.Literal(false)])),
      }),
      run: ({ id, name: given, outside }) =>
        said(async () => {
          const name = given?.trim()
          if (name !== undefined && !nameRule.test(name))
            throw new ActionError("a push's name is letters, digits, spaces, . _ or -, at most 64")
          const source = await sourceFor(id)
          if (outside !== undefined && source.kind !== "webhook")
            throw new ActionError("an event has no address to open")
          if (name !== undefined) await store.renameSource(source.id, name)
          if (outside === false) await store.close(source.id)
          const secret = outside ? await store.rotate(source.id, outside) : undefined
          const now = await sourceFor(source.id)
          return {
            source: await sourceView(now),
            ...(secret === undefined ? {} : { secret, how: how(now) }),
          }
        }),
    }),
    action({
      name: "rotate_push_secret",
      description:
        "A new secret for a webhook source, in the answer this once; the one before stops working at once. auth changes how senders prove themselves.",
      method: "POST",
      path: "pushes/sources/:id/rotate",
      strict: true,
      input: S.Struct({ id: S.String, auth: optional(Auth) }),
      run: ({ id, auth }) =>
        said(async () => {
          const secret = await store.rotate((await sourceFor(id)).id, auth)
          const source = await sourceFor(id)
          return { source: await sourceView(source), secret, how: how(source) }
        }),
    }),
    action({
      name: "test_push",
      description:
        "Send a source something as if it had come in, through the same checks: it is kept, routed and delivered like any other.",
      method: "POST",
      path: "pushes/sources/:id/test",
      strict: true,
      input: S.Struct({ id: S.String, body: optional(S.Unknown) }),
      run: ({ id, body }) =>
        said(async () => {
          const source = await sourceFor(id)
          const data = body ?? { type: "test", message: `A test of ${source.name}` }
          const item: PushItem = {
            title: "test",
            text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
            ...(typeof data === "object" ? { data } : {}),
          }
          const secret =
            source.auth === "standard" || source.auth === "github"
              ? await store.signingSecret(source.id)
              : undefined
          if (secret !== undefined && source.auth !== null && source.auth !== "bearer") {
            const bytes = new TextEncoder().encode(JSON.stringify(data))
            const answer = await deps.hook(
              new Request(`http://throne/hooks/in/${source.id}`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  ...signedHeaders(source.auth, secret, bytes, `test_${crypto.randomUUID()}`),
                },
                body: bytes,
              }),
              source.id,
            )
            const got = (await answer.json()) as { entry?: number; error?: string }
            if (!answer.ok) throw new ActionError(got.error ?? "refused", answer.status)
            return { entry: got.entry ?? null }
          }
          // A bearer key is kept only as its hash: everything past it is the same.
          const { entry } = await store.accept(source, item)
          deps.poke()
          return { entry }
        }),
    }),
    action({
      name: "list_push_deliveries",
      description:
        "How a route's last items went: waiting, digest, delivered, logged, shadow or failed, with why, and each one's log entry.",
      method: "GET",
      path: "pushes/routes/:id/deliveries",
      strict: true,
      input: S.Struct({ id: S.String, limit: optional(S.Union([S.Number, S.String])) }),
      run: ({ id, limit }) =>
        said(async () => {
          const { route } = await routeFor(id)
          const n = Number(limit ?? 20)
          return {
            deliveries: (await store.deliveries(route.id, Number.isInteger(n) ? n : 20)).map(
              (one) => ({
                id: one.id,
                entry: one.entry,
                state: one.state,
                at: new Date(one.created).toISOString(),
                ...(one.verdict === null ? {} : { verdict: one.verdict, outcome: one.outcome }),
                ...(one.error === null ? {} : { error: one.error, attempts: one.attempts }),
              }),
            ),
          }
        }),
    }),
    action({
      name: "retry_push_delivery",
      description: "Send a failed push delivery again.",
      method: "POST",
      path: "pushes/routes/:route/deliveries/:id/retry",
      strict: true,
      input: S.Struct({ route: S.String, id: S.Union([S.Number, S.String]) }),
      run: ({ route: ref, id }) =>
        said(async () => {
          const { route } = await routeFor(ref)
          if (!(await store.retry(route.id, Number(id))))
            throw new ActionError("no such failed delivery", 404)
          deps.poke()
          return { ok: true }
        }),
    }),
  ]
}
