// Pushes on their way out, by the lasso that holds the runner lease. Each
// target has one line: its oldest waiting item goes first, and what follows it
// in the burst goes with it in one message. A send that fails holds its line
// and is tried again, later each time; past the last try it is `failed`, kept
// for the person to send again, and the line moves on. An agent's line is
// event-delivery.ts's, which types into its terminal only while it is idle.
import { createHmac, randomBytes } from "node:crypto"
import { hash } from "../gateway/events/model.ts"
import type { EventItem, EventProvider } from "../event-delivery.ts"
import { line, message, type Sent } from "./match.ts"
import type { Decision, Verdict } from "../decisions/rules.ts"
import type { Payload, PushItem, PushTarget, Route } from "./model.ts"
import type { PushStore } from "./store.ts"

/** The target is not there now, but may be again: tried on, never counted as a failure. */
export class Away extends Error {}

export interface PushSenders {
  readonly bot: (id: string, event: { id: string; content: string }) => Promise<unknown>
  readonly duet: (channel: string, text: string) => Promise<unknown>
  /** What becomes of an item by its route's decision. Never rejects: what cannot be judged is delivered. */
  readonly decide?: (item: PushItem, decision: Decision) => Promise<Verdict>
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
  created: number
  name: string
  target: PushTarget
  content: Route["content"]
}

const tries = 12
/** Decisions asked for at once. */
const decidingMost = 8
/** A push that has waited this long goes to an agent that is at work: it takes it at its next step. */
const patienceMs = 5 * 60_000
const leaseMs = 60_000
const limits = { bot: 48_000, duet: 19_500 }
const backoff = (attempts: number) => Math.min(600_000, 2000 * 2 ** Math.min(attempts, 9))
const selected = "id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb))"

const sentOf = (row: Row): Sent => ({
  entry: row.entry,
  route: row.name,
  pointer: row.content === "pointer",
  payload: row.payload,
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

export class PushDelivery {
  private looking: Promise<void> | undefined
  /** The targets being sent to: a slow one holds up only itself. */
  private readonly sending = new Map<string, Promise<void>>()
  private readonly deciding = new Map<number, Promise<void>>()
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
    for (const row of await this.waiting("target->>'kind' IN ('bot','duet')")) {
      const key = JSON.stringify(row.target)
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
    const rows = await db.all<{ id: number; payload: Payload; decision: Decision | null }>(
      `SELECT d.id,d.payload,r.decision FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state='deciding' AND r.enabled=1 AND d.lease_until<=? ORDER BY d.id LIMIT ?`,
      this.now(),
      decidingMost * 2,
    )
    for (const row of rows.filter((one) => !this.deciding.has(one.id)).slice(0, free)) {
      const { changes } = await db.run(
        "UPDATE push_deliveries SET lease_until=? WHERE id=? AND state='deciding' AND lease_until<=?",
        this.now() + leaseMs,
        row.id,
        this.now(),
      )
      if (changes === 0) continue
      this.deciding.set(
        row.id,
        this.decideOne(row)
          .catch((error: unknown) => console.log(`push: ${row.id} was not decided: ${error}`))
          .finally(() => this.deciding.delete(row.id)),
      )
    }
  }

  private async decideOne(row: {
    id: number
    payload: Payload | null
    decision: Decision | null
  }): Promise<void> {
    // Its decision was taken off the route meanwhile, or there is nothing to judge by.
    const verdict: Verdict =
      row.decision === null || row.payload === null || !this.send.decide
        ? { outcome: "deliver", rule: null }
        : await this.send.decide(row.payload, row.decision).catch((error: unknown) => ({
            outcome: "deliver" as const,
            rule: null,
            unclassified: String(error),
          }))
    await this.store.decided(row.id, verdict)
  }

  private waiting(which: string): Promise<Row[]> {
    return this.store.db.all<Row>(
      `SELECT * FROM (
         SELECT d.id,d.route,d.entry,d.payload,d.attempts,d.due,d.lease_until,d.batch,d.created,r.name,r.target,r.content,
           row_number() OVER (PARTITION BY r.target ORDER BY d.batch IS NULL, d.id) AS place
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state='waiting' AND d.payload IS NOT NULL AND r.enabled=1 AND r.mode='live' AND r.target IS NOT NULL) w
       WHERE place<=50 AND ${which} ORDER BY place`,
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
    const { text, count } = message(group.map(sentOf), limits[target.kind], mark)
    const batch = group.slice(0, count)
    const ids = JSON.stringify(batch.map((row) => row.id))
    const id = first.batch ?? hash(batch.map((row) => row.id))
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
      else await this.send.duet(target.channel, text)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const counted = error instanceof Away ? 0 : 1
      const now = this.now()
      // Each by its own tries: one that joined late is not given up with the first.
      await db.run(
        `UPDATE push_deliveries SET lease_until=0,batch=NULL,attempts=attempts+?,error=?,due=?,
           state=CASE WHEN attempts+?>=? THEN 'failed' ELSE 'waiting' END,
           settled=CASE WHEN attempts+?>=? THEN ?::bigint END
           WHERE ${selected} AND state='waiting'`,
        counted,
        why.slice(0, 500),
        now + (counted === 0 ? 60_000 : backoff(first.attempts + 1)),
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
          "UPDATE push_deliveries SET state='waiting',due=? WHERE route=? AND state='digest'",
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
  ): EventProvider {
    const { db } = this.store
    const mine = (seqs: readonly number[]) => seqs[0]! < -base
    const ids = (seqs: readonly number[]) => JSON.stringify(seqs.map((seq) => -seq - base))
    const release = (seqs: readonly number[]) =>
      db.run(`UPDATE push_deliveries SET lease_until=0 WHERE ${selected}`, ids(seqs))
    return {
      items: async () => {
        const items: EventItem[] = [...(await rest.items())]
        if (!this.held()) return items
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
            mode: this.now() - row.created > patienceMs ? "now" : "idle",
            ...(row.lease_until > this.now() ? { until: row.lease_until } : {}),
          })
        }
        return items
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
