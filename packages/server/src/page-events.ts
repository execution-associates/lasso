import type { Database } from "bun:sqlite"
import type { EventItem, EventProvider } from "./event-delivery.ts"
import {
  declaredNames,
  defaultDelivery,
  type Delivery,
  type PageEvent,
  type PageEventsConfig,
  type PageEventSink,
} from "./page-event-types.ts"

interface Deps {
  db: Database
  config: (
    page: string,
    id: string,
  ) => PageEventsConfig | undefined | Promise<PageEventsConfig | undefined>
  title: (page: string, id: string) => string | undefined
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
  page: string
  id?: string
  /** Exclusive sequence cursor. */
  since?: number
  limit?: number
  state?: State
}

const columns = `seq, page, page_id AS id, name, data, who, at, delivery, state, count, via, until`
const decode = (row: StoredEvent): StoredEvent => ({ ...row, data: JSON.parse(row.data as string) })

function trim(
  value: unknown,
  fields?: Readonly<Record<string, number>>,
  depth = 0,
  limit = 500,
): unknown {
  if (typeof value === "string") return Array.from(value).slice(0, Math.max(0, limit)).join("")
  if (!value || typeof value !== "object") return value
  if (depth >= 4) return null
  if (Array.isArray(value))
    return value.slice(0, 50).map((item) => trim(item, undefined, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      trim(item, undefined, depth + 1, fields && Object.hasOwn(fields, key) ? fields[key] : 500),
    ]),
  )
}

const clean = (text: string) => text.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim()

export function pageEventLine(title: string, event: PageEvent & { count?: number | null }): string {
  const prefix = `[lasso page] ${JSON.stringify(clean(title))} (${clean(event.id)}) ${clean(event.name)}`
  const who = `by ${clean(event.who)}`
  if (event.count) return `${prefix} ×${event.count} ${who}`
  const data = JSON.stringify(event.data ?? null, (_, value) =>
    typeof value === "string" ? clean(value) : value,
  )
  return `${prefix} ${who}: ${clean(data)}`
}

export class PageEvents implements PageEventSink {
  private readonly db: Database
  private readonly now: () => number

  constructor(private readonly deps: Deps) {
    this.db = deps.db
    this.now = deps.now ?? Date.now
    // A forgotten pane must not give its sequence numbers to events arriving during a send.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS page_event_sequence (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
      INSERT INTO page_event_sequence (id, seq) SELECT 1, 0 WHERE NOT EXISTS (SELECT 1 FROM page_event_sequence);
      CREATE TABLE IF NOT EXISTS page_events (
        seq INTEGER PRIMARY KEY, page TEXT NOT NULL, page_id TEXT NOT NULL, name TEXT NOT NULL,
        data TEXT NOT NULL, who TEXT NOT NULL, at BIGINT NOT NULL, delivery TEXT NOT NULL,
        state TEXT NOT NULL, count INTEGER, via TEXT, until BIGINT NOT NULL DEFAULT 0,
        burst_end BIGINT NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS page_events_page ON page_events(page, page_id, at);
      CREATE INDEX IF NOT EXISTS page_events_queue ON page_events(state, seq);
    `)
  }

  async accept(event: PageEvent): ReturnType<PageEventSink["accept"]> {
    const { page, id, name, who } = event
    const config = await this.deps.config(page, id)
    if (!config)
      return {
        accepted: false,
        reason: this.deps.title(page, id) === undefined ? "no-page" : "undeclared",
      }
    const { names, any } = declaredNames(config)
    if (!any && !names.has(name)) return { accepted: false, reason: "undeclared" }
    const raw = JSON.stringify(event.data ?? null)
    if (Buffer.byteLength(raw) > 8192) return { accepted: false, reason: "too-large" }
    const delivery =
      this.deps.push === false
        ? "hold"
        : config.deliver && Object.hasOwn(config.deliver, name)
          ? config.deliver[name]!
          : (config.deliver?.["*"] ?? defaultDelivery)
    const state = delivery === "hold" ? "held" : "queued"
    const data = JSON.stringify(trim(event.data ?? null, config.fields?.[name]))
    const at = this.now()
    const inserted = this.db.transaction(() => {
      // Wait out the window before typing its count. A mixed burst takes the most
      // restrictive delivery so a held event can never cause a push.
      const merged = this.db
        .query(`UPDATE page_events SET count = count + 1,
        name = CASE WHEN name = ? THEN name ELSE 'events' END,
        who = CASE WHEN who = ? THEN who ELSE 'multiple' END,
        delivery = CASE WHEN delivery = 'hold' OR ? = 'hold' THEN 'hold' WHEN delivery = 'idle' OR ? = 'idle' THEN 'idle' ELSE 'now' END,
        state = CASE WHEN state = 'held' THEN 'held' ELSE ? END
        WHERE page = ? AND page_id = ? AND burst_end > ? AND state IN ('held','queued')`)
        .run(name, who, delivery, delivery, state, page, id, at)
      if (merged.changes) return false
      const recent = this.db
        .query<{ n: number; oldest: number }, [string, string, number]>(
          `SELECT COUNT(*) AS n, MIN(at) AS oldest FROM page_events WHERE page = ? AND page_id = ? AND at > ? AND count IS NULL`,
        )
        .get(page, id, at - 60_000)!
      const end = recent.n >= 60 ? recent.oldest + 60_000 : 0
      this.db.run("UPDATE page_event_sequence SET seq = seq + 1 WHERE id = 1")
      this.db
        .query(`INSERT INTO page_events (seq,page,page_id,name,data,who,at,delivery,state,count,until,burst_end)
        SELECT seq,?,?,?,?,?,?,?,?,?,?,? FROM page_event_sequence WHERE id = 1`)
        .run(
          page,
          id,
          name,
          end ? "null" : data,
          who,
          at,
          delivery,
          state,
          end ? 1 : null,
          end,
          end,
        )
      const size = this.db
        .query<{ n: number }, [string, string]>(
          "SELECT COUNT(*) AS n FROM page_events WHERE page = ? AND page_id = ?",
        )
        .get(page, id)!.n
      if (size > 1000)
        this.db
          .query(`DELETE FROM page_events WHERE seq IN (
        SELECT seq FROM page_events WHERE page = ? AND page_id = ?
        ORDER BY CASE WHEN state IN ('delivered','dropped') THEN 0 ELSE 1 END, seq LIMIT ?)`)
          .run(page, id, size - 1000)
      return true
    })()
    if (inserted && state === "queued") this.deps.changed?.()
    return { accepted: true }
  }

  async owed(page?: string, includeWaiting = false): Promise<StoredEvent[]> {
    return this.db
      .query<StoredEvent, [string | null, string | null, number, number]>(
        `SELECT ${columns} FROM page_events WHERE state = 'queued' AND (? IS NULL OR page = ?) AND (? = 1 OR until <= ?) ORDER BY seq`,
      )
      .all(page ?? null, page ?? null, Number(includeWaiting), this.now())
      .map(decode)
  }

  async hold(seq: number, ms: number): Promise<boolean> {
    const now = this.now()
    return (
      this.db
        .query("UPDATE page_events SET until = ? WHERE seq = ? AND state = 'queued' AND until <= ?")
        .run(now + ms, seq, now).changes > 0
    )
  }

  async release(seq: number): Promise<void> {
    this.db
      .query("UPDATE page_events SET until = burst_end WHERE seq = ? AND state = 'queued'")
      .run(seq)
  }

  async delivered(seq: number, via: "push" | "pull" = "push"): Promise<boolean> {
    return (
      this.db
        .query(
          "UPDATE page_events SET state = 'delivered', via = ?, until = 0 WHERE seq = ? AND state = ?",
        )
        .run(via, seq, via === "pull" ? "held" : "queued").changes > 0
    )
  }

  async read({ page, id, since, state, limit = 100 }: EventRead): Promise<StoredEvent[]> {
    return this.db.transaction(() => {
      const rows = this.db
        .query<
          StoredEvent,
          (string | number | null)[]
        >(`SELECT ${columns} FROM page_events WHERE page = ? AND (? IS NULL OR page_id = ?) AND seq > ? AND (? IS NULL OR state = ?)
        ORDER BY ${since === undefined ? "CASE WHEN state = 'held' THEN 0 ELSE 1 END, seq DESC" : "seq"} LIMIT ?`)
        .all(
          page,
          id ?? null,
          id ?? null,
          since ?? 0,
          state ?? null,
          state ?? null,
          Math.min(1000, Math.max(0, Math.floor(limit))),
        )
        .map(decode)
      for (const row of rows)
        if (row.state === "held" || (this.deps.push === false && row.state === "queued"))
          this.db
            .query(
              "UPDATE page_events SET state = 'delivered', via = 'pull', until = 0 WHERE seq = ?",
            )
            .run(row.seq)
      return rows.toSorted((a, b) => a.seq - b.seq)
    })()
  }

  async forget(page: string, id?: string): Promise<void> {
    this.db
      .query("DELETE FROM page_events WHERE page = ? AND (? IS NULL OR page_id = ?)")
      .run(page, id ?? null, id ?? null)
  }

  async items(
    address: (page: string, id: string) => string | undefined | Promise<string | undefined>,
  ): Promise<EventItem[]> {
    const rows = await this.owed(undefined, true)
    const targets = new Map<string, Promise<string | undefined>>()
    const titles = new Map<string, string>()
    return Promise.all(
      rows.map(async (row): Promise<EventItem> => {
        const key = JSON.stringify([row.page, row.id])
        const title = titles.get(key) ?? this.deps.title(row.page, row.id) ?? row.id
        titles.set(key, title)
        const target = targets.get(key) ?? Promise.resolve(address(row.page, row.id))
        targets.set(key, target)
        return {
          seq: row.seq,
          key: row.page,
          address: await target,
          line: pageEventLine(title, row),
          mode: row.delivery === "now" ? "now" : "idle",
          until: row.until,
        }
      }),
    )
  }
}

export function pageEventProvider(
  events: PageEvents,
  address: Parameters<PageEvents["items"]>[0],
): EventProvider {
  return {
    items: () => events.items(address),
    hold: (seq, ms) => events.hold(seq, ms),
    release: (seq) => events.release(seq),
    delivered: (seq) => events.delivered(seq),
  }
}
