// Pushes on their way out, by the lasso that holds the runner lease. Each
// target has one line: its oldest waiting item goes first, and what follows it
// in the burst goes with it in one message. A send that fails holds its line
// and is tried again, later each time; past the last try it is `failed`, kept
// for the person to send again, and the line moves on. An agent's line is
// event-delivery.ts's, which types into its terminal only while it is idle.
import { hash } from "../gateway/events/model.ts"
import type { EventItem, EventProvider } from "../event-delivery.ts"
import { line, message, type Sent } from "./match.ts"
import type { Payload, PushTarget, Route } from "./model.ts"
import type { PushStore } from "./store.ts"

/** The target is not there now, but may be again: tried on, never counted as a failure. */
export class Away extends Error {}

export interface PushSenders {
  readonly bot: (id: string, event: { id: string; content: string }) => Promise<unknown>
  readonly duet: (channel: string, text: string) => Promise<unknown>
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
  name: string
  target: PushTarget
  content: Route["content"]
}

const tries = 12
const leaseMs = 60_000
const limits = { bot: 48_000, duet: 19_500 }
const backoff = (attempts: number) => Math.min(600_000, 2000 * 2 ** Math.min(attempts, 9))
const selected = "id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb))"

const sentOf = (row: Row): Sent => ({
  entry: row.entry,
  route: row.name,
  pointer: row.content === "pointer" && row.entry !== null,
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
  private running: Promise<void> | undefined

  constructor(
    private readonly store: PushStore,
    private readonly send: PushSenders,
    private readonly held: () => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** One round; rounds never overlap. */
  tick(): Promise<void> {
    this.running ??= this.round().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async round(): Promise<void> {
    if (!this.held()) return
    await this.digests()
    const lines = new Map<string, Row[]>()
    for (const row of await this.waiting("target->>'kind' IN ('bot','duet')")) {
      const key = JSON.stringify(row.target)
      const line = lines.get(key)
      if (line) line.push(row)
      else lines.set(key, [row])
    }
    await Promise.all([...lines.values()].map((rows) => this.sendLine(rows)))
  }

  private waiting(which: string): Promise<Row[]> {
    return this.store.db.all<Row>(
      `SELECT * FROM (
         SELECT d.id,d.route,d.entry,d.payload,d.attempts,d.due,d.lease_until,d.batch,r.name,r.target,r.content,
           row_number() OVER (PARTITION BY r.target ORDER BY d.batch IS NULL, d.id) AS place
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE d.state='waiting' AND r.enabled=1 AND r.target IS NOT NULL) w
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
    const { text, count } = message(group.map(sentOf), limits[target.kind])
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
      await this.settle(batch.map((row) => row.id))
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const attempts = first.attempts + (error instanceof Away ? 0 : 1)
      const over = attempts >= tries
      await db.run(
        `UPDATE push_deliveries SET lease_until=0,batch=NULL,attempts=?,error=?,due=?,state=?,settled=?
           WHERE ${selected}`,
        attempts,
        why.slice(0, 500),
        this.now() + (error instanceof Away ? 60_000 : backoff(attempts)),
        over ? "failed" : "waiting",
        over ? this.now() : null,
        ids,
      )
    }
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
      `SELECT id,digest,slot FROM push_routes r WHERE enabled=1 AND digest IS NOT NULL
         AND EXISTS (SELECT 1 FROM push_deliveries WHERE route=r.id AND state='digest')`,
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
            mode: "idle",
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
             WHERE d.${selected} AND r.enabled=1`,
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
