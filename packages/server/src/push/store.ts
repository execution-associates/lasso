// Pushes in the database: sources, routes, and each route's deliveries. An
// item is taken in one transaction, its log entry and its deliveries with it,
// so what a sender was told is accepted is neither lost nor taken twice.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type { Db } from "@lasso/chat-server/pg"
import type { HookAuth } from "../jobs/store.ts"
import type { EventLog } from "../log/log.ts"
import { readSecret, writeSecret } from "../secrets.ts"
import { passes } from "./match.ts"
import type {
  Condition,
  Delivery,
  Digest,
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
  readonly mode: Route["mode"]
  readonly content: Route["content"]
  readonly enabled: boolean
}

export class PushStore {
  constructor(
    readonly db: Db,
    private readonly log: Pick<EventLog, "record">,
    private readonly sealer: Sealing,
    private readonly now: () => number = Date.now,
  ) {}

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

  /** A new source, and for a webhook its key or signing secret, given this once. */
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
        input.kind === "webhook" ? (input.auth ?? "bearer") : null,
        input.event ? JSON.stringify(input.event) : null,
        this.now(),
      ))!
      const secret = input.kind === "webhook" ? await this.rotate(id) : undefined
      return { source: sourceOf(row), ...(secret === undefined ? {} : { secret }) }
    })
  }

  /** A new key or signing secret, optionally of another kind. The one before stops at once. */
  async rotate(id: string, auth?: HookAuth): Promise<string> {
    return this.db.tx(async () => {
      const row = await this.db.get<{ kind: string; auth: HookAuth }>(
        "SELECT kind, auth FROM push_sources WHERE id=? FOR UPDATE",
        id,
      )
      if (!row || row.kind !== "webhook") throw new PushError("no such webhook", 404)
      const how = auth ?? row.auth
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

  async saveRoute(source: string, fields: RouteFields, id = newId("rte")): Promise<Route> {
    const row = await this.db.get<Parameters<typeof routeOf>[0]>(
      `INSERT INTO push_routes(id,source,name,target,filter,outcome,digest,mode,content,enabled,created)
         VALUES (?,?,?,?::jsonb,?::jsonb,?,?::jsonb,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET name=excluded.name,target=excluded.target,filter=excluded.filter,
         outcome=excluded.outcome,digest=excluded.digest,mode=excluded.mode,content=excluded.content,
         enabled=excluded.enabled,problem=NULL
       RETURNING *`,
      id,
      source,
      fields.name,
      fields.target === null ? null : JSON.stringify(fields.target),
      JSON.stringify(fields.filter),
      fields.outcome,
      fields.digest === null ? null : JSON.stringify(fields.digest),
      fields.mode,
      fields.content,
      fields.enabled ? 1 : 0,
      this.now(),
    )
    return routeOf(row!)
  }

  async removeRoute(id: string): Promise<void> {
    await this.db.run("DELETE FROM push_routes WHERE id=?", id)
  }

  /** Turns a route off for good reason, and fails what waits on it. */
  async stopRoute(id: string, problem: string): Promise<void> {
    await this.db.tx(async () => {
      await this.db.run("UPDATE push_routes SET enabled=0, problem=? WHERE id=?", problem, id)
      await this.db.run(
        "UPDATE push_deliveries SET state='failed', error=?, settled=? WHERE route=? AND state IN ('waiting','digest')",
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
  accept(source: Source, item: PushItem): Promise<{ entry: number | null; duplicate: boolean }> {
    const now = this.now()
    const id = item.id ?? newId("itm")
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
        (one) => one.enabled && passes(item, one.filter),
      )
      const to = routes.map((one) => whoOfTarget(one.target)).filter((one) => one !== undefined)
      const headers = item.headers && keptHeaders(item.headers)
      const entry =
        (await this.log.record({
          at: item.at ?? now,
          kind: "push",
          source: `push:${source.name}`,
          externalId: `${source.id}:${id}`,
          from: item.from ?? source.name,
          to: to.join(" ") || source.owner,
          title: item.title,
          text: item.text,
          data: {
            ...(item.data === undefined ? {} : { data: item.data }),
            ...(item.facts === undefined ? {} : { facts: item.facts }),
            ...(headers === undefined ? {} : { headers }),
          },
        })) ?? null
      await this.db.run(
        "UPDATE push_seen SET entry=? WHERE source=? AND id=?",
        entry,
        source.id,
        id,
      )
      await this.db.run("UPDATE push_sources SET last=? WHERE id=?", now, source.id)
      const payload: Payload = {
        at: item.at ?? now,
        source: source.name,
        ...(item.from === undefined ? {} : { from: item.from }),
        ...(item.title === undefined ? {} : { title: item.title }),
        text: item.text.replaceAll("\0", ""),
      }
      for (const route of routes) await this.enqueue(route, entry, payload, now)
      return { entry, duplicate: false }
    })
  }

  private async enqueue(
    route: Route,
    entry: number | null,
    payload: Payload,
    now: number,
  ): Promise<void> {
    const outcome = route.target === null ? "log" : route.outcome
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
      state === "waiting"
        ? await this.db.get<{ due: number }>(
            "SELECT min(due) AS due FROM push_deliveries WHERE route=? AND state='waiting' AND attempts=0 AND due>?",
            route.id,
            now,
          )
        : undefined
    await this.db.run(
      `INSERT INTO push_deliveries(route,entry,payload,state,outcome,due,created,settled)
         VALUES (?,?,?::jsonb,?,?,?,?,?)`,
      route.id,
      entry,
      open ? JSON.stringify(payload) : null,
      state,
      outcome,
      first?.due ?? now + burstMs,
      now,
      open ? null : now,
    )
  }

  // ---- deliveries --------------------------------------------------------------

  async deliveries(route: string, limit = 20): Promise<Array<Omit<Delivery, "payload">>> {
    return this.db.all(
      `SELECT id,route,entry,state,outcome,due,lease_until,attempts,error,batch,created,settled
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
          `UPDATE push_deliveries SET state='waiting',attempts=0,due=?,error=NULL,settled=NULL,batch=NULL
             WHERE id=? AND route=? AND state='failed' AND payload IS NOT NULL`,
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
    await this.db.run("DELETE FROM push_seen WHERE at<?", this.now() - seenMs)
    await this.db.run("DELETE FROM push_deliveries WHERE settled<?", this.now() - settledMs)
  }
}

export const whoOfTarget = (target: PushTarget | null): string | undefined =>
  target === null
    ? undefined
    : target.kind === "bot"
      ? `bot:${target.name}`
      : target.kind === "agent"
        ? `agent:${target.address}`
        : `duet:${target.channel}`

/** The headers that say what a webhook is about; never one that could carry a credential. */
const keptHeaders = (headers: Headers): Record<string, string> =>
  Object.fromEntries(
    [...headers].filter(([name]) =>
      /^(?:x-[a-z0-9-]*(?:event|topic|delivery|action)(?:-id|-type)?|webhook-id|content-type|user-agent)$/.test(
        name,
      ),
    ),
  )
