import type { Db } from "@throne/chat-server/pg"
import { eventBatchBytes, type EventItem, type EventProvider } from "./event-delivery.ts"
import {
  validatedEvent,
  defaultDelivery,
  type Delivery,
  type PageEvent,
  type PageEventsConfig,
  type PageEventSink,
} from "./page-event-types.ts"

type Snapshot = () => Promise<
  (
    page: string,
    id: string,
  ) => { createdMs?: number | undefined; title: string | undefined; address: string | undefined }
>

// Db takes scalar parameters. Bind each batch as a single Postgres array literal.
const sequences = (seq: number | readonly number[]) =>
  `{${typeof seq === "number" ? seq : seq.join(",")}}`

interface Deps {
  db: Db
  config: (
    page: string,
    id: string,
  ) => PageEventsConfig | undefined | Promise<PageEventsConfig | undefined>
  title: (page: string, id: string) => string | undefined | Promise<string | undefined>
  now?: () => number
  changed?: () => void
  push?: boolean
}

type State = "queued" | "held" | "delivered" | "dropped"
export interface StoredEvent extends PageEvent {
  seq: number
  at: number
  delivery: Delivery
  state: State
  count: number | null
  via: "push" | "pull" | null
  until: number
}
export interface EventRead {
  ownerRef?: string | undefined
  page: string
  id?: string
  /** Exclusive sequence cursor. */
  since?: number
  limit?: number
  state?: State
}

// A terminal can exit without closing its pane. Do not push stale events to a later owner.
const maxQueuedAge = 24 * 60 * 60 * 1000

const columns = `seq, page, page_id AS id, name, data, who, at, delivery, state, count, via, until`
const decode = (row: StoredEvent): StoredEvent => ({ ...row, data: JSON.parse(row.data as string) })

const clean = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim()

// Both editors interpret raw @paths as file mentions. Keep the JSON value intact.
const promptJson = (json: string) => json.replaceAll("@", "\\u0040")

export function pageEventLine(title: string, event: PageEvent & { count?: number | null }): string {
  const prefix = `[throne page] ${promptJson(JSON.stringify(clean(title)))} (${clean(event.id)}) ${clean(event.name)}`
  const who = `by ${promptJson(clean(event.who))}`
  if (event.count) return `${prefix} ×${event.count} ${who}`
  const data = JSON.stringify(event.data ?? null, (_, value) =>
    typeof value === "string" ? clean(value) : value,
  )
  return `${prefix} ${who}: ${promptJson(clean(data))}`
}

export class PageEvents implements PageEventSink {
  private readonly db: Db
  private readonly now: () => number

  constructor(private readonly deps: Deps) {
    this.db = deps.db
    this.now = deps.now ?? Date.now
  }

  async accept(
    event: PageEvent,
    held = false,
    count?: number,
    share?: { slug: string; audience: string },
  ): ReturnType<PageEventSink["accept"]> {
    const { page, id, name, who } = event
    const audience = share?.audience ?? "local"
    const config = await this.deps.config(page, id)
    if (!config)
      return {
        accepted: false,
        reason: (await this.deps.title(page, id)) === undefined ? "no-page" : "undeclared",
      }
    const checked = validatedEvent(config, name, event.data)
    if (!checked.accepted) return checked
    const delivery =
      held || this.deps.push === false
        ? "hold"
        : config.deliver && Object.hasOwn(config.deliver, name)
          ? config.deliver[name]!
          : (config.deliver?.["*"] ?? defaultDelivery)
    const state = delivery === "hold" ? "held" : "queued"
    const data = JSON.stringify(checked.data)
    const at = this.now()
    const inserted = await this.db.tx(async () => {
      // Wait out the window before typing its count. A mixed burst takes the most
      // restrictive delivery so a held event can never cause a push.
      const merged = await this.db.run(
        `UPDATE page_events SET count = count + 1,
        name = CASE WHEN name = ? THEN name ELSE 'events' END,
        who = CASE WHEN who = ? THEN who ELSE 'multiple' END,
        delivery = CASE WHEN delivery = 'hold' OR ? = 'hold' THEN 'hold' WHEN delivery = 'idle' OR ? = 'idle' THEN 'idle' ELSE 'now' END,
        state = CASE WHEN state = 'held' THEN 'held' ELSE ? END
        WHERE page = ? AND page_id = ? AND burst_end > ? AND state IN ('held','queued') AND audience=?`,
        name,
        who,
        delivery,
        delivery,
        state,
        page,
        id,
        at,
        audience,
      )
      if (merged.changes) return false
      const recent = (await this.db.get<{ n: number; oldest: number }>(
        `SELECT count(*) AS n, min(at) AS oldest FROM page_events WHERE page = ? AND page_id = ? AND at > ? AND count IS NULL AND audience=?`,
        page,
        id,
        at - 60_000,
        audience,
      ))!
      const end = recent.n >= 60 ? recent.oldest + 60_000 : 0
      // Keep the sequence across forgets and serialize inserts in cursor order.
      await this.db.run(
        `WITH next AS (UPDATE page_event_sequence SET seq=seq+1 WHERE id=1 RETURNING seq)
        INSERT INTO page_events (seq,page,page_id,name,data,who,at,delivery,state,count,until,burst_end,audience,share_slug)
        VALUES ((SELECT seq FROM next),?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        page,
        id,
        name,
        end ? "null" : data,
        who,
        at,
        delivery,
        state,
        end ? 1 : count && Number.isSafeInteger(count) && count > 0 ? count : null,
        end,
        end,
        audience,
        share?.slug ?? null,
      )
      await this.db.run(
        `DELETE FROM page_events WHERE seq IN (
        SELECT seq FROM page_events WHERE page = ? AND page_id = ?
        ORDER BY CASE WHEN state IN ('delivered','dropped') THEN 0 ELSE 1 END DESC, seq DESC OFFSET 1000)`,
        page,
        id,
      )
      return true
    })
    if (inserted && state === "queued" && this.deps.changed) this.db.afterCommit(this.deps.changed)
    return { accepted: true }
  }

  async owed(page?: string, includeWaiting = false): Promise<StoredEvent[]> {
    const now = this.now()
    const rows = await this.db.all<StoredEvent>(
      `WITH expired AS (
      UPDATE page_events SET state='dropped', until=0 WHERE state='queued' AND at <= ? AND until <= ?)
      SELECT ${columns} FROM page_events WHERE state='queued' AND (at > ? OR until > ?)
      AND (?::text IS NULL OR page = ?) AND (?::int = 1 OR until <= ?) ORDER BY seq`,
      now - maxQueuedAge,
      now,
      now - maxQueuedAge,
      now,
      page,
      page,
      includeWaiting,
      now,
    )
    return rows.map(decode)
  }

  async hold(seq: number | readonly number[], ms: number): Promise<boolean> {
    const now = this.now()
    const ids = typeof seq === "number" ? [seq] : seq
    return this.db.tx(async () => {
      // Claim the whole batch or none. A partial claim must never release another sender's lease.
      const result = await this.db.run(
        `WITH ready AS (
        SELECT seq FROM page_events WHERE seq = ANY(?::bigint[]) AND state='queued' AND until <= ? AND at > ? FOR UPDATE)
        UPDATE page_events SET until = ? WHERE seq IN (SELECT seq FROM ready) AND (SELECT count(*) FROM ready) = ?`,
        sequences(ids),
        now,
        now - maxQueuedAge,
        now + ms,
        ids.length,
      )
      return result.changes === ids.length
    })
  }

  async release(seq: number | readonly number[]): Promise<void> {
    await this.db.run(
      "UPDATE page_events SET until = burst_end WHERE seq = ANY(?::bigint[]) AND state = 'queued'",
      sequences(seq),
    )
  }

  // Only holds caused by a possible draft need announcing. A pull or a forgotten
  // page removes them from the count before the next push.
  async holdForPull(address: string, seqs: readonly number[]): Promise<void> {
    await this.db.run(
      `WITH held AS (
      UPDATE page_events SET state='held', until=0 WHERE seq=ANY(?::bigint[]) AND state='queued' RETURNING seq)
      INSERT INTO page_event_notices (seq,address) SELECT seq,? FROM held`,
      sequences(seqs),
      address,
    )
  }

  async notice(page: string, address: string) {
    const row = await this.db.get<{ n: number; through: number }>(
      `SELECT SUM(COALESCE(e.count,1)) AS n, MAX(e.seq) AS through
      FROM page_events e JOIN page_event_notices n ON e.seq=n.seq
      WHERE e.page=? AND n.address=? AND e.state='held' AND n.announced_by IS NULL`,
      page,
      address,
    )
    if (!row?.n) return undefined
    const line = `[throne page] ${row.n} earlier ${row.n === 1 ? "event is" : "events are"} held. Read ${row.n === 1 ? "it" : "them"} with page_events.`
    return { line, through: row.through }
  }

  async announced(page: string, address: string, through: number, by: number): Promise<void> {
    await this.db.run(
      `UPDATE page_event_notices SET announced_by=? WHERE address=? AND announced_by IS NULL
      AND seq<=? AND seq IN (SELECT seq FROM page_events WHERE page=? AND state='held')`,
      by,
      address,
      through,
      page,
    )
  }

  async requeue(seqs: readonly number[]): Promise<void> {
    await this.db.run(
      `WITH restored AS (
      UPDATE page_events SET state='queued',via=NULL,until=0 WHERE seq=ANY(?::bigint[]) AND state='delivered' AND via='push')
      UPDATE page_event_notices SET announced_by=NULL WHERE announced_by=ANY(?::bigint[])`,
      sequences(seqs),
      sequences(seqs),
    )
  }

  async delivered(
    seq: number | readonly number[],
    via: "push" | "pull" = "push",
  ): Promise<boolean> {
    const result = await this.db.run(
      "UPDATE page_events SET state = 'delivered', via = ?, until = 0 WHERE seq = ANY(?::bigint[]) AND state = ?",
      via,
      sequences(seq),
      via === "pull" ? "held" : "queued",
    )
    return result.changes > 0
  }

  async read({ page, id, since, state, ownerRef, limit = 100 }: EventRead): Promise<StoredEvent[]> {
    // A data-changing CTE shares the SELECT's snapshot: callers see the pre-pull state.
    const rows = await this.db.tx(() =>
      this.db.all<StoredEvent>(
        `WITH picked AS (
      SELECT ${columns} FROM page_events WHERE page = ? AND (?::text IS NULL OR page_id = ?) AND seq > ? AND (?::text IS NULL OR state = ?)
      AND (?::text IS NULL OR NOT EXISTS(SELECT 1 FROM page_owners o WHERE o.page=page_events.page AND o.page_id=page_events.page_id AND o.owner_ref<>?))
      AND (?::text IS NULL OR share_slug IS NULL OR EXISTS(SELECT 1 FROM shares WHERE slug=share_slug AND owner_ref=? AND status<>'deleting'))
      ORDER BY ${since === undefined ? "CASE WHEN state = 'held' THEN 0 ELSE 1 END, seq DESC" : "seq"} LIMIT ?),
      pulled AS (UPDATE page_events SET state='delivered',via='pull',until=0 WHERE seq IN (
        SELECT seq FROM picked WHERE state='held' OR (?::int = 1 AND state='queued')))
      SELECT * FROM picked ORDER BY seq`,
        page,
        id,
        id,
        since ?? 0,
        state,
        state,
        ownerRef,
        ownerRef,
        ownerRef,
        ownerRef,
        Math.min(1000, Math.max(0, Math.floor(limit))),
        this.deps.push === false,
      ),
    )
    return rows.map(decode)
  }

  async forget(page: string, id?: string, ref?: string): Promise<void> {
    await this.db.run(
      "DELETE FROM page_events e WHERE page = ? AND (?::text IS NULL OR page_id = ?) AND (?::text IS NULL OR NOT EXISTS (SELECT 1 FROM page_owners o WHERE o.page=e.page AND o.page_id=e.page_id AND o.owner_ref<>?)) AND NOT EXISTS (SELECT 1 FROM shares s WHERE s.page=e.page AND s.page_id=e.page_id AND s.status<>'deleting')",
      page,
      id,
      id,
      ref,
      ref,
    )
  }

  async items(snapshot: Snapshot): Promise<EventItem[]> {
    const rows = await this.owed(undefined, true)
    if (!rows.length) return []
    const lookup = await snapshot()
    const targets = new Map<string, ReturnType<typeof lookup>>()
    return rows.map((row): EventItem => {
      const key = JSON.stringify([row.page, row.id])
      const target = targets.get(key) ?? lookup(row.page, row.id)
      targets.set(key, target)
      const title = target.title ?? row.id
      const line = pageEventLine(title, row)
      // Escaping mentions can expand a valid payload past one send. Point to
      // the complete event rather than cutting through a JSON escape.
      const shortLine = pageEventLine(title, { ...row, data: { truncated: true, seq: row.seq } })
      return {
        seq: row.seq,
        key: row.page,
        address: target.address,
        createdMs: target.createdMs,
        line: Buffer.byteLength(line) > eventBatchBytes ? shortLine : line,
        shortLine,
        mode: row.delivery === "now" ? "now" : "idle",
        until: row.until,
      }
    })
  }
}

export function pageEventProvider(
  events: PageEvents,
  address: Parameters<PageEvents["items"]>[0],
): EventProvider {
  return {
    items: () => events.items(address),
    holdForPull: (target, seqs) => events.holdForPull(target, seqs),
    notice: (key, target) => events.notice(key, target),
    announced: (key, target, through, by) => events.announced(key, target, through, by),
    requeue: (seqs) => events.requeue(seqs),
    hold: (seq, ms) => events.hold(seq, ms),
    release: (seq) => events.release(seq),
    delivered: (seq) => events.delivered(seq),
  }
}
