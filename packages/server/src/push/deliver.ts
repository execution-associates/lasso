// Pushes on their way out, by the throne that holds the runner lease. Each
// target has one line: its oldest waiting item goes first, and what follows it
// in the burst goes with it in one message. A send that fails holds its line
// and is tried again, later each time; past the last try it is `failed`, kept
// for the person to send again, and the line moves on. An agent's line is
// event-delivery.ts's, which types into its terminal only while it is idle.
import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { hash } from "../gateway/events/model.ts"
import type { EventItem, EventProvider } from "../event-delivery.ts"
import { line, message, type Sent } from "./match.ts"
import type { Decision, Verdict } from "../decisions/rules.ts"
import type { Payload, PushItem, PushTarget, Route } from "./model.ts"
import { type PushStore, whoOfTarget } from "./store.ts"

/** The target is not there now, but may be again: tried on, never counted as a failure. */
export class Away extends Error {
  /** `again`: when to look again. */
  constructor(
    message: string,
    readonly again = 60_000,
  ) {
    super(message)
  }
}

export interface PushSenders {
  readonly bot: (id: string, event: { id: string; content: string }) => Promise<unknown>
  readonly duet: (channel: string, text: string) => Promise<unknown>
  readonly project: (id: string, text: string) => Promise<unknown>
  /** Starts a run of the job with the items as its input; the same `run` again is that run. */
  readonly job: (id: string, run: string, input: JobInput) => Promise<unknown>
  /** What becomes of an item by its route's decision. Never rejects: what cannot be judged is delivered. */
  readonly decide?: (
    item: PushItem,
    decision: Decision,
    where: { readonly source: string; readonly target: string; readonly excluded: boolean },
  ) => Promise<Verdict>
}

/** What a job's run is given of the items that started it. */
export interface JobInput {
  readonly source: string
  readonly items: ReadonlyArray<{
    readonly id?: string
    /** Its log entry, for read_log. */
    readonly entry: number | null
    readonly at: string
    readonly from?: string
    readonly title?: string
    readonly text: string
    readonly note?: string
    readonly data?: unknown
    readonly facts?: Record<string, unknown>
  }>
}

interface Undecided {
  id: number
  route: string
  payload: Payload | null
  decision: Decision | null
  outcome: Route["outcome"]
  target: PushTarget | null
}

interface Row {
  id: number
  route: string
  entry: number | null
  payload: Payload
  attempts: number
  due: number
  lease_until: number
  batch: string | null
  gather_key: string | null
  name: string
  target: PushTarget
  content: Route["content"]
  instructions: string | null
  outcome: Route["outcome"]
  digest: Route["digest"]
}

const tries = 12
/** The items one run of a job takes at once, and their size. */
const runItems = { most: 100, bytes: 4 * 1024 * 1024 }
/** Decisions asked for at once. */
const decidingMost = 8
/** Of those, one route's at most: a slow model holds up only the routes that ask it. */
const decidingOfRoute = 3
/** A push that has waited this long goes to an agent that is at work: it takes it at its next step. */
const patienceMs = 5 * 60_000
const leaseMs = 60_000
const limits = { bot: 48_000, duet: 19_500, project: 19_500 }
const backoff = (attempts: number) => Math.min(600_000, 2000 * 2 ** Math.min(attempts, 9))
const selected = "id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb))"

const sentOf = (row: Row): Sent => ({
  entry: row.entry,
  route: row.name,
  id: row.route,
  pointer: row.content === "pointer",
  payload: row.payload,
  instructions: row.instructions,
  digest: row.outcome === "digest" ? (row.digest?.zone ?? "UTC") : undefined,
})

/** The minutes of the day, `HH:MM`, it is at `at` in `zone`, with that day. */
function clockIn(zone: string, at: number): { day: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at)
  const of = (type: string) => parts.find((one) => one.type === type)?.value ?? ""
  return { day: `${of("year")}-${of("month")}-${of("day")}`, time: `${of("hour")}:${of("minute")}` }
}

/** The digest time last passed, as `<day> <time>`, or undefined before the day's first. */
export function lastSlot(times: ReadonlyArray<string>, zone: string, at: number) {
  const { day, time } = clockIn(zone, at)
  const passed = times.filter((one) => one <= time).toSorted()
  return passed.length === 0 ? undefined : `${day} ${passed.at(-1)}`
}

/** How many of a line's items one run takes. */
function fitting(rows: ReadonlyArray<Row>): number {
  let bytes = 0
  const over = rows.findIndex(
    (row, at) =>
      at >= runItems.most ||
      ((bytes += JSON.stringify(row.payload).length) > runItems.bytes && at > 0),
  )
  return over === -1 ? rows.length : over
}

export class PushDelivery {
  private looking: Promise<void> | undefined
  /** The targets being sent to: a slow one holds up only itself. */
  private readonly sending = new Map<string, Promise<void>>()
  private readonly deciding = new Map<number, Promise<void>>()
  /** How many of a route's are being decided. */
  private readonly asking = new Map<string, number>()
  // What came in is put between marks made with this, which nobody outside can guess.
  private readonly salt = randomBytes(16)

  constructor(
    private readonly store: PushStore,
    private readonly send: PushSenders,
    private readonly held: () => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** Starts what is due, and waits for what it started. */
  async tick(): Promise<void> {
    this.looking ??= this.look().finally(() => {
      this.looking = undefined
    })
    await this.looking
    await Promise.all([...this.sending.values(), ...this.deciding.values()])
  }

  private async look(): Promise<void> {
    if (!this.held()) return
    await this.digests()
    await this.decisions()
    const lines = new Map<string, Row[]>()
    for (const row of await this.waiting("target->>'kind' IN ('bot','duet','project','job')")) {
      // What a job gathers is a line of its own: one chat's burst holds up no other's.
      const key = JSON.stringify(
        row.target.kind === "job" ? [row.target, row.route, row.gather_key] : row.target,
      )
      const line = lines.get(key)
      if (line) line.push(row)
      else lines.set(key, [row])
    }
    for (const [key, rows] of lines) {
      if (this.sending.has(key)) continue
      const sent = this.sendLine(rows)
        .catch((error: unknown) => console.log(`push: ${key} was not sent to: ${error}`))
        .finally(() => this.sending.delete(key))
      this.sending.set(key, sent)
    }
  }

  /** Asks for what is to be decided, oldest first, a few at a time. */
  private async decisions(): Promise<void> {
    const free = decidingMost - this.deciding.size
    if (free <= 0) return
    const { db } = this.store
    const rows = await db.all<Undecided>(
      // Routes in turn: a burst on one does not hold up the others.
      `SELECT * FROM (SELECT d.id,d.route,d.payload,r.decision,r.outcome,r.name,r.target,
           row_number() OVER (PARTITION BY d.route ORDER BY d.id) AS place
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state='deciding' AND r.enabled=1 AND d.lease_until<=?
           AND (r.held_to IS NULL OR d.id>r.held_to)) w
       ORDER BY place,id LIMIT ?`,
      this.now(),
      decidingMost * 2,
    )
    let left = free
    for (const row of rows) {
      if (left === 0) break
      if (this.deciding.has(row.id) || (this.asking.get(row.route) ?? 0) >= decidingOfRoute)
        continue
      const { changes } = await db.run(
        "UPDATE push_deliveries SET lease_until=? WHERE id=? AND state='deciding' AND lease_until<=?",
        this.now() + leaseMs,
        row.id,
        this.now(),
      )
      if (changes === 0) continue
      left--
      this.asking.set(row.route, (this.asking.get(row.route) ?? 0) + 1)
      this.deciding.set(
        row.id,
        this.decideOne(row)
          .catch((error: unknown) => console.log(`push: ${row.id} was not decided: ${error}`))
          .finally(() => {
            this.deciding.delete(row.id)
            this.asking.set(row.route, (this.asking.get(row.route) ?? 1) - 1)
          }),
      )
    }
  }

  private async decideOne(row: Undecided): Promise<void> {
    const { decision, payload } = row
    let verdict: Verdict
    if (decision === null || payload === null || !this.send.decide)
      // Its decision was taken off the route meanwhile: it goes as the route's others do.
      verdict = { outcome: row.outcome, rule: null }
    else {
      const { headers, excluded: _excluded, ...item } = payload
      try {
        verdict = await this.send.decide(
          { ...item, ...(headers === undefined ? {} : { headers: new Headers(headers) }) },
          decision,
          {
            source: payload.source,
            target: whoOfTarget(row.target) ?? "",
            excluded: payload.excluded === true,
          },
        )
      } catch (error) {
        verdict = { outcome: "deliver", rule: null, unclassified: String(error).slice(0, 300) }
      }
    }
    await this.store.decided(row.id, verdict)
  }

  private waiting(which: string): Promise<Row[]> {
    return this.store.db.all<Row>(
      `SELECT * FROM (
         SELECT d.id,d.route,d.entry,d.payload,d.attempts,d.due,d.lease_until,d.batch,d.gather_key,d.outcome,r.name,r.target,r.content,
           r.instructions,r.digest,
           row_number() OVER (PARTITION BY r.target,
             CASE WHEN r.target->>'kind'='job' THEN d.route || coalesce(':' || d.gather_key, '') END
             ORDER BY d.batch IS NULL, d.id) AS place
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state='waiting' AND d.payload IS NOT NULL AND r.enabled=1 AND r.mode='live' AND r.target IS NOT NULL
           -- What a job is given can be large, and may gather for long: only what is due is read.
           AND (r.target->>'kind'<>'job' OR d.due<=?)) w
       WHERE place<=200 AND ${which} ORDER BY place`,
      this.now(),
    )
  }

  private async sendLine(rows: Row[]): Promise<void> {
    const now = this.now()
    const first = rows[0]!
    if (first.due > now || rows.some((row) => row.lease_until > now) || !this.held()) return
    const target = first.target
    if (target.kind === "agent") return
    // A batch that was sent and not marked goes again as it was, under the same id.
    const group = first.batch === null ? rows : rows.filter((row) => row.batch === first.batch)
    const mark = createHmac("sha256", this.salt)
      .update(String(group[0]!.id))
      .digest("hex")
      .slice(0, 12)
    const { text, count } =
      target.kind === "job"
        ? { text: "", count: fitting(group) }
        : message(group.map(sentOf), limits[target.kind], mark)
    const batch = group.slice(0, count)
    const ids = JSON.stringify(batch.map((row) => row.id))
    // A job's run is known by it: kept before the run starts, so a crash finds that
    // run again, and new for each other try, whose run would else be taken for this one.
    const id =
      first.batch ?? (target.kind === "job" ? randomUUID() : hash(batch.map((row) => row.id)))
    const { db } = this.store
    const claimed = await db.run(
      `UPDATE push_deliveries SET lease_until=?,batch=? WHERE ${selected} AND state='waiting' AND lease_until<=?`,
      now + leaseMs,
      id,
      ids,
      now,
    )
    if (claimed.changes !== batch.length) return
    try {
      if (target.kind === "bot") await this.send.bot(target.id, { id, content: text })
      else if (target.kind === "duet") await this.send.duet(target.channel, text)
      else if (target.kind === "project") await this.send.project(target.id, text)
      else
        await this.send.job(target.id, `run_push_${id}`, {
          source: first.payload.source,
          items: batch.map(({ entry, payload: { source: _source, at, ...item } }) => ({
            ...item,
            entry,
            at: new Date(at).toISOString(),
          })),
        })
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const counted = error instanceof Away ? 0 : 1
      const now = this.now()
      // Each by its own tries: one that joined late is not given up with the first.
      await db.run(
        `UPDATE push_deliveries SET lease_until=0,batch=?,attempts=attempts+?,error=?,due=?,
           state=CASE WHEN attempts+?>=? THEN 'failed' ELSE 'waiting' END,
           settled=CASE WHEN attempts+?>=? THEN ?::bigint END
           WHERE ${selected} AND state='waiting'`,
        // Its run may have begun before a crash: while throne cannot look, it stays that run's.
        counted === 0 && target.kind === "job" ? first.batch : null,
        counted,
        why.slice(0, 500),
        now + (error instanceof Away ? error.again : backoff(first.attempts + 1)),
        counted,
        tries,
        counted,
        tries,
        now,
        ids,
      )
      return
    }
    // Not marked, it stays claimed as this batch and goes again under the same id, which a bot takes once.
    await this.settle(batch.map((row) => row.id))
  }

  /** What was delivered: its content goes, as the log has it, but a terminal can still give it back. */
  private async settle(ids: ReadonlyArray<number>, recall = false): Promise<void> {
    await this.store.db.run(
      `UPDATE push_deliveries SET state='delivered',${recall ? "" : "payload=NULL,"}lease_until=0,error=NULL,settled=? WHERE ${selected}`,
      this.now(),
      JSON.stringify(ids),
    )
  }

  /** At a digest's times, what it gathered waits to be sent with the rest. */
  private async digests(): Promise<void> {
    const { db } = this.store
    for (const route of await db.all<{ id: string; digest: Route["digest"]; slot: string | null }>(
      // Each, whether or not anything waits: the time that passed with nothing is passed.
      "SELECT id,digest,slot FROM push_routes WHERE enabled=1 AND digest IS NOT NULL",
    )) {
      const { times, zone } = route.digest!
      const slot = lastSlot(times, zone, this.now())
      if (slot === route.slot || (slot === undefined && route.slot !== null)) continue
      await db.tx(async () => {
        await db.run(
          "UPDATE push_routes SET slot=? WHERE id=?",
          slot ?? "before the first",
          route.id,
        )
        // A route's first look only sets where it is in the day.
        if (route.slot === null) return
        await db.run(
          "UPDATE push_deliveries SET state='waiting',due=?,waiting_since=? WHERE route=? AND state='digest'",
          this.now(),
          this.now(),
          route.id,
        )
      })
    }
  }

  // ---- agents ------------------------------------------------------------------

  /** `rest`'s items and the agents' pushes. A push's `seq` is below `-base`. */
  provider(
    rest: EventProvider,
    live: (target: Extract<PushTarget, { kind: "agent" }>) => "here" | "gone" | "unknown",
    page: (address: string) => string | undefined,
    /** Whether the agent is at work: only then does patience run out. */
    working: (address: string) => boolean = () => false,
  ): EventProvider {
    const { db } = this.store
    const mine = (seqs: readonly number[]) => seqs[0]! < -base
    const ids = (seqs: readonly number[]) => JSON.stringify(seqs.map((seq) => -seq - base))
    const release = (seqs: readonly number[]) =>
      db.run(`UPDATE push_deliveries SET lease_until=0 WHERE ${selected}`, ids(seqs))
    return {
      items: async () => {
        const others = await rest.items()
        const items: EventItem[] = []
        if (!this.held()) return others
        for (const row of await this.waiting("target->>'kind'='agent'")) {
          const target = row.target
          if (target.kind !== "agent" || row.due > this.now()) continue
          const state = live(target)
          // Another agent at the same address is not the one this was for.
          if (state === "gone") await this.store.stopRoute(row.route, "the agent is gone")
          const key = page(target.address)
          if (state !== "here" || !key) continue
          items.push({
            store: "push",
            key,
            address: target.address,
            createdMs: target.createdMs,
            seq: -row.id - base,
            line: line(sentOf(row)),
            mode: this.now() - row.due > patienceMs && working(target.address) ? "now" : "idle",
            ...(row.lease_until > this.now() ? { until: row.lease_until } : {}),
          })
        }
        const late = items.filter((one) => one.mode === "now")
        return [...late, ...others, ...items.filter((one) => one.mode !== "now")]
      },
      hold: async (seqs, ms) => {
        if (!mine(seqs)) return rest.hold(seqs, ms)
        const { changes } = await db.run(
          `UPDATE push_deliveries SET lease_until=? WHERE ${selected} AND state='waiting' AND lease_until<=?`,
          this.now() + ms,
          ids(seqs),
          this.now(),
        )
        return changes === seqs.length
      },
      valid: async (seqs) => {
        if (!mine(seqs)) return (await rest.valid?.(seqs)) ?? true
        const row = await db.get<{ n: number }>(
          `SELECT count(*) AS n FROM push_deliveries d JOIN push_routes r ON r.id=d.route
             WHERE d.${selected} AND r.enabled=1 AND r.mode='live'`,
          ids(seqs),
        )
        return row?.n === seqs.length
      },
      release: async (seqs) => {
        if (mine(seqs)) await release(seqs)
        else await rest.release(seqs)
      },
      delivered: (seqs) =>
        mine(seqs)
          ? this.settle(
              seqs.map((seq) => -seq - base),
              true,
            )
          : rest.delivered(seqs),
      // The person is typing: it waits for them, as an MCP wake does.
      holdForPull: async (address, seqs) => {
        if (!mine(seqs)) await rest.holdForPull(address, seqs)
      },
      requeue: async (seqs) => {
        if (!mine(seqs)) return rest.requeue(seqs)
        await db.run(
          `UPDATE push_deliveries SET state='waiting',lease_until=0,settled=NULL WHERE ${selected} AND payload IS NOT NULL`,
          ids(seqs),
        )
      },
      notice: (key, address) => rest.notice(key, address),
      announced: (key, address, through, by) => rest.announced(key, address, through, by),
    }
  }
}

/** Where pushes' numbers start, past every page event's and MCP wake's. */
const base = 2 ** 50
