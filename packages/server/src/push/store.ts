// Pushes in the database: sources, routes, and each route's deliveries. An
// item is taken in one transaction, its log entry and its deliveries with it,
// so what a sender was told is accepted is neither lost nor taken twice.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import type { Decision, Verdict } from "../decisions/rules.ts"
import type { HookAuth } from "../jobs/store.ts"
import type { EventLog } from "../log/log.ts"
import { readSecret, writeSecret } from "../secrets.ts"
import { fieldOf, jsonText, oneLine, passes, plain, timeOr, tooDeep } from "./match.ts"
import type {
  Condition,
  Delivery,
  Digest,
  Gather,
  Outcome,
  Payload,
  PushItem,
  PushTarget,
  Route,
  Source,
  SourceKind,
} from "./model.ts"

export interface Sealing {
  seal(plain: string): string
  open(sealed: string): string
}

export class PushError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`
const secretName = (id: string) => `push-source:${id}`

/** How long an item's id is remembered, so its sender's retries are taken once. */
const seenMs = 30 * 86_400_000
/** How long a settled delivery is listed. */
const settledMs = 30 * 86_400_000
/** How long an item waits for a target that is away, and how many wait on one route. */
const waitMs = 7 * 86_400_000
const waitMost = 5000
/** What a delivery keeps of an item: as much as is ever sent (match.ts, `inlineCap`). The log has it whole. */
const payloadCap = 5000
/** What is looked at to decide of it: as much as the log keeps. */
const judgedCap = 256 * 1024
/** Items of one burst go together: the first waits this long for the rest. */
export const burstMs = 10_000

const sourceOf = (row: Omit<Source, "enabled"> & { enabled: number }): Source => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  owner: row.owner,
  auth: row.auth,
  event: row.event,
  enabled: row.enabled === 1,
  created: row.created,
  last: row.last,
})
const routeOf = (row: Omit<Route, "enabled"> & { enabled: number }): Route => ({
  ...row,
  enabled: row.enabled === 1,
})

export interface NewSource {
  readonly name: string
  readonly kind: SourceKind
  readonly owner: string
  readonly auth?: HookAuth | undefined
  readonly event?: Source["event"] | undefined
}
export interface RouteFields {
  readonly name: string
  readonly target: PushTarget | null
  readonly filter: ReadonlyArray<Condition>
  readonly outcome: Outcome
  readonly digest: Digest | null
  readonly gather: Gather | null
  readonly decision: Decision | null
  readonly mode: Route["mode"]
  readonly content: Route["content"]
  readonly instructions: string | null
  readonly enabled: boolean
}

export class PushStore {
  constructor(
    readonly db: Db,
    private readonly log: Pick<EventLog, "record">,
    private readonly sealer: Sealing,
    private readonly now: () => number = Date.now,
    /** Whether that terminal is the target's own: its status would only wake it again. */
    private readonly own: (target: PushTarget, address: string) => boolean = () => false,
  ) {}

  /**
   * `accept` one at a time, for a caller in no transaction of its own (a
   * webhook): each reads and adds to the same rows of its route, so a burst
   * taken side by side would use up its transactions' retries and refuse some.
   */
  private taking: Promise<unknown> = Promise.resolve()
  acceptInTurn(source: Source, item: PushItem) {
    const turn = this.taking.then(() => this.accept(source, item))
    this.taking = turn.catch(() => undefined)
    return turn
  }

  // ---- sources -----------------------------------------------------------------

  async sources(owner?: string): Promise<Source[]> {
    const rows = await this.db.all<Parameters<typeof sourceOf>[0]>(
      "SELECT * FROM push_sources WHERE (?::text IS NULL OR owner=?) ORDER BY created, id",
      owner,
      owner,
    )
    return rows.map(sourceOf)
  }

  /** By id, or by name. */
  async source(ref: string): Promise<Source | undefined> {
    const row = await this.db.get<Parameters<typeof sourceOf>[0]>(
      "SELECT * FROM push_sources WHERE id=? OR name=? ORDER BY id=? DESC LIMIT 1",
      ref,
      ref,
      ref,
    )
    return row && sourceOf(row)
  }

  /** A new source, and for a webhook open to the outside its key or signing secret, given this once. */
  async addSource(input: NewSource): Promise<{ source: Source; secret?: string }> {
    const id = newId("src")
    return this.db.tx(async () => {
      if (await this.db.get("SELECT 1 FROM push_sources WHERE name=?", input.name))
        throw new PushError(`there is a push source named ${input.name} already`, 409)
      const row = (await this.db.get<Parameters<typeof sourceOf>[0]>(
        `INSERT INTO push_sources(id,name,kind,owner,auth,event,created)
           VALUES (?,?,?,?,?,?::jsonb,?) RETURNING *`,
        id,
        input.name,
        input.kind,
        input.owner,
        null,
        input.event ? JSON.stringify(input.event) : null,
        this.now(),
      ))!
      if (input.kind !== "webhook" || input.auth === undefined) return { source: sourceOf(row) }
      const secret = await this.rotate(id, input.auth)
      return { source: { ...sourceOf(row), auth: input.auth }, secret }
    })
  }

  /** Another name for a source: jobs and the log know it by its id. */
  async renameSource(id: string, name: string): Promise<void> {
    await this.db.tx(async () => {
      const row = await this.db.get<{ name: string }>(
        "SELECT name FROM push_sources WHERE id=? FOR UPDATE",
        id,
      )
      if (!row) throw new PushError("no such push source", 404)
      if (row.name === name) return
      if (await this.db.get("SELECT 1 FROM push_sources WHERE name=?", name))
        throw new PushError(`there is a push source named ${name} already`, 409)
      await this.db.run("UPDATE push_sources SET name=? WHERE id=?", name, id)
    })
  }

  /**
   * A new key or signing secret, optionally of another kind. The one before
   * stops at once. It opens a webhook that was closed to the outside.
   */
  async rotate(id: string, auth?: HookAuth): Promise<string> {
    return this.db.tx(async () => {
      const row = await this.db.get<{ kind: string; auth: HookAuth | null }>(
        "SELECT kind, auth FROM push_sources WHERE id=? FOR UPDATE",
        id,
      )
      if (!row || row.kind !== "webhook") throw new PushError("no such webhook", 404)
      const how = auth ?? row.auth ?? "bearer"
      const secret =
        how === "standard"
          ? `whsec_${randomBytes(32).toString("base64")}`
          : randomBytes(32).toString("base64url")
      await this.db.run(
        "UPDATE push_sources SET auth=?, key_hash=? WHERE id=?",
        how,
        how === "bearer" ? sha(secret) : null,
        id,
      )
      // A bearer key is kept as its hash alone; a signature is made with the secret itself.
      await writeSecret(this.db, secretName(id), how === "bearer" ? "" : this.sealer.seal(secret))
      return secret
    })
  }

  /** Closes a webhook to the outside: its address answers as if it were not there. Jobs still push to it. */
  async close(id: string): Promise<void> {
    await this.db.tx(async () => {
      await this.db.run("UPDATE push_sources SET auth=NULL,key_hash=NULL WHERE id=?", id)
      await writeSecret(this.db, secretName(id), "")
    })
  }

  async opens(id: string, key: string): Promise<boolean> {
    const row = await this.db.get<{ key_hash: string | null }>(
      "SELECT key_hash FROM push_sources WHERE id=?",
      id,
    )
    if (!row?.key_hash || key === "") return false
    return timingSafeEqual(Buffer.from(sha(key)), Buffer.from(row.key_hash))
  }

  async signingSecret(id: string): Promise<string | undefined> {
    const sealed = await readSecret(this.db, secretName(id))
    return sealed ? this.sealer.open(sealed) : undefined
  }

  async enableSource(id: string, enabled: boolean): Promise<void> {
    await this.db.run("UPDATE push_sources SET enabled=? WHERE id=?", enabled ? 1 : 0, id)
  }

  async removeSource(id: string): Promise<void> {
    await this.db.tx(async () => {
      await writeSecret(this.db, secretName(id), "")
      await this.db.run("DELETE FROM push_sources WHERE id=?", id)
    })
  }

  // ---- routes ------------------------------------------------------------------

  async routes(source?: string): Promise<Route[]> {
    const rows = await this.db.all<Parameters<typeof routeOf>[0]>(
      "SELECT * FROM push_routes WHERE (?::text IS NULL OR source=?) ORDER BY created, id",
      source,
      source,
    )
    return rows.map(routeOf)
  }

  async route(id: string): Promise<Route | undefined> {
    const row = await this.db.get<Parameters<typeof routeOf>[0]>(
      "SELECT * FROM push_routes WHERE id=?",
      id,
    )
    return row && routeOf(row)
  }

  /**
   * A route, new or changed. What already waits on it goes on by the route as
   * it now is: nothing is left waiting for what is no longer there.
   */
  saveRoute(
    source: string,
    fields: RouteFields,
    id = newId("rte"),
    /**
     * Why it is held from now on; `release` lets go of a hold it is under. Else
     * a hold stays, one that came after the caller looked at the route too.
     */
    hold: "release" | { readonly why: string } | null = null,
  ): Promise<Route> {
    return this.db.tx(async () => {
      const before = hold === "release" ? undefined : await this.route(id)
      const was = before?.held_to == null ? undefined : before
      let route = await this.writeRoute(source, was ? { ...fields, mode: "shadow" } : fields, id)
      const why = was ? was.problem : hold === "release" ? null : hold?.why
      if (why != null && route.target !== null) {
        await this.db.run(
          `UPDATE push_routes SET problem=?,held_to=COALESCE(?::bigint,
             (SELECT COALESCE(max(id),0) FROM push_deliveries)) WHERE id=?`,
          why,
          was?.held_to ?? null,
          id,
        )
        route = (await this.route(id))!
        // It waits, whatever else is changed; a digest it no longer gathers for waits with the rest.
        if (route.digest === null)
          await this.db.run(
            "UPDATE push_deliveries SET state='waiting',due=?,waiting_since=? WHERE route=? AND state='digest'",
            this.now(),
            this.now(),
            id,
          )
        return route
      }
      const ended = route.target === null ? "logged" : route.mode === "shadow" ? "shadow" : null
      if (ended !== null)
        await this.db.run(
          "UPDATE push_deliveries SET state=?,payload=NULL,settled=? WHERE route=? AND state IN ('deciding','waiting','digest')",
          ended,
          this.now(),
          id,
        )
      else if (route.digest === null)
        await this.db.run(
          "UPDATE push_deliveries SET state='waiting',due=?,waiting_since=? WHERE route=? AND state='digest'",
          this.now(),
          this.now(),
          id,
        )
      return route
    })
  }

  private async writeRoute(source: string, fields: RouteFields, id: string): Promise<Route> {
    const row = await this.db.get<Parameters<typeof routeOf>[0]>(
      `INSERT INTO push_routes(id,source,name,target,filter,outcome,digest,gather,decision,mode,content,instructions,enabled,created)
         VALUES (?,?,?,?::jsonb,?::jsonb,?,?::jsonb,?::jsonb,?::jsonb,?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET name=excluded.name,target=excluded.target,filter=excluded.filter,
         outcome=excluded.outcome,
         slot=CASE WHEN push_routes.digest IS DISTINCT FROM excluded.digest THEN NULL ELSE push_routes.slot END,
         digest=excluded.digest,gather=excluded.gather,decision=excluded.decision,mode=excluded.mode,content=excluded.content,
         instructions=excluded.instructions,enabled=excluded.enabled,problem=NULL,held_to=NULL
       RETURNING *`,
      id,
      source,
      fields.name,
      fields.target === null ? null : JSON.stringify(fields.target),
      JSON.stringify(fields.filter),
      fields.outcome,
      fields.digest === null ? null : JSON.stringify(fields.digest),
      fields.gather === null ? null : JSON.stringify(fields.gather),
      fields.decision === null ? null : JSON.stringify(fields.decision),
      fields.mode,
      fields.content,
      fields.instructions,
      fields.enabled ? 1 : 0,
      this.now(),
    )
    return routeOf(row!)
  }

  /** Holds the live routes these models decide for: null is the default one. */
  async holdDecided(models: ReadonlyArray<string | null>, problem: string): Promise<number> {
    if (models.length === 0) return 0
    return (
      await this.db.run(
        `UPDATE push_routes SET mode='shadow',problem=?,
             held_to=(SELECT COALESCE(max(id),0) FROM push_deliveries)
           WHERE mode='live' AND decision IS NOT NULL
           AND jsonb_path_exists(decision, '$.rules[*].answers[*]')
           AND (decision->>'model' IN (SELECT jsonb_array_elements_text(?::jsonb))
             OR (?=1 AND decision->>'model' IS NULL))`,
        problem,
        JSON.stringify(models.filter((one) => one !== null)),
        models.includes(null) ? 1 : 0,
      )
    ).changes
  }

  async removeRoute(id: string): Promise<void> {
    await this.db.run("DELETE FROM push_routes WHERE id=?", id)
  }

  /** Turns a route off for good reason, and fails what waits on it. */
  async stopRoute(id: string, problem: string): Promise<void> {
    await this.db.tx(async () => {
      await this.db.run("UPDATE push_routes SET enabled=0, problem=? WHERE id=?", problem, id)
      await this.db.run(
        "UPDATE push_deliveries SET state='failed', error=?, settled=? WHERE route=? AND state IN ('deciding','waiting','digest')",
        problem,
        this.now(),
        id,
      )
    })
  }

  // ---- what comes in -----------------------------------------------------------

  /**
   * Takes an item: into the log, and onto every route of its source whose
   * conditions it meets. The same id again changes nothing.
   */
  accept(source: Source, given: PushItem): Promise<{ entry: number | null; duplicate: boolean }> {
    const now = this.now()
    // A sender's names and times are its own: made ones here before anything reads them.
    const item: PushItem = {
      ...given,
      at: timeOr(given.at, now),
      data: tooDeep(given.data) ? undefined : given.data,
      facts: tooDeep(given.facts) ? undefined : given.facts,
      from: given.from === undefined ? undefined : oneLine(given.from),
      title: given.title === undefined ? undefined : oneLine(given.title),
    }
    const id =
      item.id === undefined
        ? newId("itm")
        : /^[\x21-\x7e]{1,256}$/.test(item.id)
          ? item.id
          : `sha256:${sha(item.id)}`
    return this.db.tx(async () => {
      const { changes } = await this.db.run(
        "INSERT INTO push_seen(source,id,at) VALUES (?,?,?) ON CONFLICT DO NOTHING",
        source.id,
        id,
        now,
      )
      if (changes === 0) {
        const had = await this.db.get<{ entry: number | null }>(
          "SELECT entry FROM push_seen WHERE source=? AND id=?",
          source.id,
          id,
        )
        return { entry: had?.entry ?? null, duplicate: true }
      }
      const routes = (await this.routes(source.id)).filter(
        (one) => one.enabled && passes(item, one.filter) && !this.wakesItself(source, one, item),
      )
      const to = new Set(
        routes.map((one) => whoOfTarget(one.target)).filter((one) => one !== undefined),
      )
      const headers = item.headers && keptHeaders(item.headers)
      const entry =
        (await this.log.record({
          at: item.at ?? now,
          kind: "push",
          source: `webhook:${source.id}`,
          via: `push:${source.name}`,
          externalId: `${source.id}:${id}`,
          from: item.from ?? source.name,
          to: [...to].join(" ") || source.owner,
          title: item.title,
          text: item.text,
          data: {
            ...(item.data === undefined ? {} : { data: item.data }),
            ...(item.facts === undefined ? {} : { facts: item.facts }),
            ...(headers === undefined ? {} : { headers }),
            ...(item.note === undefined ? {} : { note: item.note }),
          },
        })) ?? null
      const excluded =
        entry !== null &&
        (await this.db.get("SELECT 1 FROM log_entries WHERE id=? AND state='excluded'", entry)) !==
          undefined
      await this.db.run(
        "UPDATE push_seen SET entry=? WHERE source=? AND id=?",
        entry,
        source.id,
        id,
      )
      // Now and then: a burst of webhooks would only queue up for this one row.
      await this.db.run(
        "UPDATE push_sources SET last=? WHERE id=? AND (last IS NULL OR last<?)",
        now,
        source.id,
        now - 5000,
      )
      const payload: Payload = {
        at: item.at ?? now,
        source: source.name,
        ...(item.from === undefined ? {} : { from: item.from }),
        ...(item.title === undefined ? {} : { title: item.title }),
        text: plain(item.text.slice(0, payloadCap)),
        ...(item.note === undefined ? {} : { note: plain(item.note.slice(0, payloadCap)) }),
      }
      for (const route of routes)
        await this.enqueue(
          route,
          entry,
          route.decision === null && route.target?.kind !== "job"
            ? payload
            : {
                ...payload,
                ...(route.target?.kind === "job" && item.id !== undefined ? { id: item.id } : {}),
                ...(item.data === undefined ? {} : { data: item.data }),
                ...(item.facts === undefined ? {} : { facts: item.facts }),
                text: plain(item.text.slice(0, judgedCap)),
                ...(route.decision === null
                  ? {}
                  : { headers: ruledHeaders(route.decision, item.headers) }),
                ...(excluded ? { excluded: true as const } : {}),
              },
          now,
          route.gather === null ? null : gatherKey(item, route.gather.by),
        )
      return { entry, duplicate: false }
    })
  }

  /** An agent's status sent to that agent would wake it, which is a status again. */
  private wakesItself(source: Source, { target }: Route, { data }: PushItem): boolean {
    const address = (data as { address?: unknown } | null | undefined)?.address
    return (
      source.event?.name === "lasso.agent.status" &&
      target !== null &&
      typeof address === "string" &&
      this.own(target, address)
    )
  }

  private async enqueue(
    route: Route,
    entry: number | null,
    payload: Payload,
    now: number,
    key: string | null,
  ): Promise<void> {
    const outcome = route.target === null ? "log" : route.outcome
    if (route.decision !== null) {
      // The model is asked outside this transaction (deliver.ts): a sender never waits for it.
      await this.db.run(
        `INSERT INTO push_deliveries(route,entry,payload,state,outcome,due,created)
           VALUES (?,?,?::jsonb,'deciding',?,?,?)`,
        route.id,
        entry,
        jsonText(payload),
        outcome,
        now,
        now,
      )
      return
    }
    const state =
      route.mode === "shadow"
        ? "shadow"
        : outcome === "log"
          ? "logged"
          : outcome === "digest"
            ? "digest"
            : "waiting"
    const open = state === "waiting" || state === "digest"
    // The burst's window opened with its first item: a stream of them does not put it off.
    const first =
      state === "waiting" && route.target?.kind !== "job"
        ? await this.db.get<{ due: number }>(
            "SELECT min(due) AS due FROM push_deliveries WHERE route=? AND state='waiting' AND attempts=0 AND due>?",
            route.id,
            now,
          )
        : undefined
    let due = first?.due ?? now + (route.target?.kind === "job" ? 0 : burstMs)
    let since = now
    if (state === "waiting" && route.gather !== null && key !== null) {
      // Those of its kind not sent yet wait with it, but none past the first one's most.
      const { quiet_seconds: quiet, most_seconds: most } = route.gather
      const its =
        "route=? AND gather_key=? AND state='waiting' AND batch IS NULL AND attempts=0 AND error IS NULL"
      const had = await this.db.get<{ created: number | null }>(
        `SELECT min(created) AS created FROM push_deliveries WHERE ${its}`,
        route.id,
        key,
      )
      due = Math.min(now + quiet * 1000, (had?.created ?? now) + most * 1000)
      // It is late only from then on (trouble.ts).
      since = due
      await this.db.run(
        `UPDATE push_deliveries SET due=?,waiting_since=? WHERE ${its}`,
        due,
        since,
        route.id,
        key,
      )
    }
    await this.db.run(
      `INSERT INTO push_deliveries(route,entry,payload,state,outcome,due,created,settled,waiting_since,gather_key)
         VALUES (?,?,?::jsonb,?,?,?,?,?,?,?)`,
      route.id,
      entry,
      open ? jsonText(payload) : null,
      state,
      outcome,
      due,
      now,
      open ? null : now,
      state === "waiting" ? since : null,
      key,
    )
  }

  /** What a decision came to: the delivery goes on by it, or ends there. */
  async decided(id: number, verdict: Verdict): Promise<void> {
    await this.db.tx(async () => {
      const row = await this.db.get<{ route: string; payload: Payload }>(
        "SELECT route,payload FROM push_deliveries WHERE id=? AND state='deciding' FOR UPDATE",
        id,
      )
      const route = row && (await this.route(row.route))
      if (!row || !route) return
      // Held while it was being asked about: the answer is the other model's, so it waits to be asked again.
      if (route.held_to !== null && id <= route.held_to) {
        await this.db.run("UPDATE push_deliveries SET lease_until=0 WHERE id=?", id)
        return
      }
      const now = this.now()
      const outcome =
        route.target === null
          ? "log"
          : verdict.outcome === "digest" && route.digest === null
            ? "deliver"
            : verdict.outcome
      const state =
        route.mode === "shadow"
          ? "shadow"
          : outcome === "log"
            ? "logged"
            : outcome === "digest"
              ? "digest"
              : "waiting"
      const open = state === "waiting" || state === "digest"
      const { data, facts, headers: _headers, excluded: _excluded, ...rest } = row.payload
      // A route pointed at a job since it was asked about: a job is given it whole.
      const whole = route.target?.kind === "job"
      const why = verdict.unclassified === undefined ? verdict.rule : "could not be judged"
      const payload: Payload = {
        ...rest,
        ...(whole && data !== undefined ? { data } : {}),
        ...(whole && facts !== undefined ? { facts } : {}),
        text: whole ? rest.text : rest.text.slice(0, payloadCap),
        ...(why === null ? {} : { why }),
      }
      await this.db.run(
        `UPDATE push_deliveries SET state=?,outcome=?,verdict=?::jsonb,payload=?::jsonb,lease_until=0,due=?,settled=?,waiting_since=?
           WHERE id=?`,
        state,
        outcome,
        jsonText(verdict),
        open ? jsonText(payload) : null,
        now + burstMs,
        open ? null : now,
        state === "waiting" ? now : null,
        id,
      )
    })
  }

  // ---- deliveries --------------------------------------------------------------

  async deliveries(route: string, limit = 20): Promise<Array<Omit<Delivery, "payload">>> {
    return this.db.all(
      `SELECT id,route,entry,state,outcome,due,lease_until,attempts,error,batch,created,settled,verdict
         FROM push_deliveries WHERE route=? ORDER BY id DESC LIMIT ?`,
      route,
      Math.min(Math.max(1, limit), 100),
    )
  }

  /** Sends a failed delivery again. */
  async retry(route: string, id: number): Promise<boolean> {
    return (
      (
        await this.db.run(
          `UPDATE push_deliveries SET state='waiting',attempts=0,due=?,waiting_since=?,error=NULL,settled=NULL,batch=NULL
             WHERE id=? AND route=? AND state='failed' AND payload IS NOT NULL`,
          this.now(),
          this.now(),
          id,
          route,
        )
      ).changes > 0
    )
  }

  async prune(): Promise<void> {
    await this.db.run(
      "UPDATE push_deliveries SET payload=NULL WHERE state='delivered' AND payload IS NOT NULL AND settled<?",
      this.now() - 600_000,
    )
    await this.db.run(
      "UPDATE push_deliveries SET state='failed',error='it could not be delivered in seven days',settled=? WHERE state IN ('deciding','waiting') AND created<?",
      this.now(),
      this.now() - waitMs,
    )
    await this.db.run(
      `UPDATE push_deliveries SET state='failed',payload=NULL,settled=?,error='too many were waiting'
         WHERE id IN (SELECT id FROM (SELECT id,row_number() OVER (PARTITION BY route ORDER BY id DESC) AS n
           FROM push_deliveries WHERE state IN ('waiting','digest')) w WHERE n>?)`,
      this.now(),
      waitMost,
    )
    await this.db.run("DELETE FROM push_seen WHERE at<?", this.now() - seenMs)
    await this.db.run("DELETE FROM push_deliveries WHERE settled<?", this.now() - settledMs)
  }
}

/** What an item is gathered by: its field's value, or null for one that has none. */
function gatherKey(item: PushItem, by: string): string | null {
  const value = fieldOf(item, by)
  return typeof value === "string" || typeof value === "number" ? sha(String(value)) : null
}

/** The headers a route's rules look at, but one that proves a caller. */
function ruledHeaders(decision: Decision, headers: Headers | undefined): Record<string, string> {
  const named = decision.rules.flatMap((rule) =>
    (rule.item ?? []).flatMap(({ field }) =>
      field.startsWith("header:") ? [field.slice(7).trim().toLowerCase()] : [],
    ),
  )
  return Object.fromEntries(
    [...new Set(named)].flatMap((name) => {
      const value = provesCaller.test(name) ? null : headers?.get(name)
      return value == null ? [] : [[name, value.slice(0, 1000)] as const]
    }),
  )
}
export const provesCaller =
  /^(?:authorization|proxy-authorization|cookie)$|signature|token|secret|api-?key/

export const whoOfTarget = (target: PushTarget | null): string | undefined =>
  target === null
    ? undefined
    : target.kind === "bot"
      ? `bot:${target.name}`
      : target.kind === "agent"
        ? `agent:${target.address}`
        : target.kind === "duet"
          ? `duet:${target.channel}`
          : `${target.kind}:${target.name}`

/** The headers that say what a webhook is about; never one that could carry a credential. */
const keptHeaders = (headers: Headers): Record<string, string> =>
  Object.fromEntries(
    [...headers].filter(([name]) =>
      /^(?:x-[a-z0-9-]*(?:event|topic|delivery|action)(?:-id|-type)?|webhook-id|content-type|user-agent)$/.test(
        name,
      ),
    ),
  )
