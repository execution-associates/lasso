import {
  eventName,
  validatedEvent,
  type PageEventsConfig,
} from "../../server/src/page-event-types.ts"
export interface Input {
  type: string
  id?: string | number
  op?: string
  scope?: string
  key?: string
  value?: unknown
  prefix?: string
  rev?: number
  name?: string
  data?: unknown
  seq?: number
  lasso?: number
}
type Row = { key: string; value: string | null; rev: number; by: string; source: string }
const change = ({ key, value, rev, by, source }: Row, scope = "shared") => ({
  type: "state.change",
  scope,
  key,
  rev,
  by,
  source,
  ...(value === null ? {} : { value: JSON.parse(value) as unknown }),
})
const size = (text: string) => new TextEncoder().encode(text).length
const bad = (error: string) => ({ ok: false, error })
export class Store {
  constructor(private sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS kv(viewer TEXT,key TEXT,value TEXT,bytes INTEGER,rev INTEGER,by TEXT,source TEXT,PRIMARY KEY(viewer,key));
 CREATE TABLE IF NOT EXISTS counters(id INTEGER PRIMARY KEY,rev INTEGER,dropped INTEGER);
 INSERT OR IGNORE INTO counters VALUES(1,0,0);
 CREATE TABLE IF NOT EXISTS recent(viewer TEXT,at INTEGER);
 CREATE INDEX IF NOT EXISTS recent_at ON recent(at);
 CREATE TABLE IF NOT EXISTS burst(viewer TEXT PRIMARY KEY,who TEXT,name TEXT,n INTEGER,until INTEGER);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT)`)
  }
  clear() {
    this.sql.exec(
      "DELETE FROM kv;DELETE FROM recent;DELETE FROM burst;DELETE FROM events;UPDATE counters SET rev=0,dropped=0",
    )
  }
  entries(viewer: string) {
    return {
      entries: this.sql
        .exec<Row>("SELECT * FROM kv WHERE viewer=? AND key GLOB 'ls:*' ORDER BY key", viewer)
        .toArray()
        .map((r) => [r.key, JSON.parse(r.value!), r.rev] as [string, unknown, number]),
      omitted: [],
    }
  }
  *snapshot() {
    for (const row of this.sql.exec<Row>("SELECT * FROM kv WHERE viewer='' ORDER BY rev"))
      yield change(row)
  }
  state(m: Input, id: string, by: string, link: boolean, canEdit: boolean) {
    const { scope, key, op, prefix = "" } = m
    if ((scope !== "shared" && scope !== "mine") || (link && scope !== "shared"))
      return bad("Invalid scope")
    const viewer = scope === "mine" ? id : ""
    if (op === "keys" && typeof prefix === "string" && !prefix.includes("\0"))
      return {
        ok: true,
        keys: this.sql
          .exec(
            "SELECT key FROM kv WHERE viewer=? AND value IS NOT NULL AND instr(key,?)=1 ORDER BY key",
            viewer,
            prefix,
          )
          .toArray()
          .map((r) => r.key),
      }
    if (!key || typeof key !== "string" || key.includes("\0") || Array.from(key).length > 200)
      return bad("Invalid key")
    const old = this.sql
      .exec<Row & { bytes: number }>("SELECT * FROM kv WHERE viewer=? AND key=?", viewer, key)
      .toArray()[0]
    if (op === "get")
      return old?.value != null
        ? { ok: true, value: JSON.parse(old.value) as unknown, rev: old.rev }
        : { ok: true, rev: 0 }
    if ((op !== "set" && op !== "delete") || (!viewer && !canEdit)) return bad("Operation denied")
    const source = link ? "lasso" : "edge"
    // A page-wide Lamport clock issues local revisions. Merge per key, retaining
    // shared tombstones so an offline update cannot resurrect a newer deletion.
    const clock = Number(this.sql.exec("SELECT rev FROM counters").one().rev)
    const rev = link ? m.rev : clock + 1
    if (!rev || !Number.isSafeInteger(rev) || rev < 1 || rev >= Number.MAX_SAFE_INTEGER)
      return bad("Invalid revision")
    if (link && old && (old.rev > rev || (old.rev === rev && old.source === "lasso")))
      return { ok: true, rev: old.rev, current: change(old) }
    if (!link && op === "delete" && old?.value == null) return { ok: true, rev: 0 }
    const value = op === "delete" ? null : JSON.stringify(m.value)
    if (value === undefined) return bad("Missing value")
    const bytes = value === null ? 0 : size(value)
    if (bytes > 256 * 1024) return bad("Value exceeds 256 KiB")
    if (value !== null) {
      const totals = this.sql
        .exec(
          `SELECT count(value) n,total(bytes) used,total(bytes) FILTER(WHERE viewer=? AND key GLOB 'ls:*') storage FROM kv`,
          viewer,
        )
        .one()
      const delta = bytes - (old?.bytes ?? 0)
      if (old?.value == null && Number(totals.n) >= 5000) return bad("Page exceeds 5000 keys")
      if (Number(totals.used) + delta > 10 * 1024 * 1024) return bad("Page exceeds 10 MiB")
      if (viewer && key.startsWith("ls:") && Number(totals.storage) + delta > 2 * 1024 * 1024)
        return bad("Storage exceeds 2 MiB")
    }
    this.sql.exec("UPDATE counters SET rev=max(rev,?)", rev)
    if (viewer && value === null)
      this.sql.exec("DELETE FROM kv WHERE viewer=? AND key=?", viewer, key)
    else
      this.sql.exec(
        "INSERT OR REPLACE INTO kv VALUES(?,?,?,?,?,?,?)",
        viewer,
        key,
        value,
        bytes,
        rev,
        by,
        source,
      )
    return { ok: true, rev, change: change({ key, value, rev, by, source }, scope) }
  }
  private enqueue(who: string, name: string, data: unknown, at: number, count?: number) {
    const body = { type: "event", who, anonymous: who === "anonymous", name, data, at, count }
    const seq = Number(
      this.sql.exec("INSERT INTO events(body) VALUES(?) RETURNING seq", JSON.stringify(body)).one()
        .seq,
    )
    const dropped = this.sql.exec("DELETE FROM events WHERE seq<=?", seq - 1000).rowsWritten
    if (dropped) this.sql.exec("UPDATE counters SET dropped=dropped+?", dropped)
    return { ...body, seq }
  }
  event(m: Input, viewer: string, who: string, config: PageEventsConfig) {
    if (typeof m.name !== "string" || !eventName.test(m.name)) return
    const checked = validatedEvent(config, m.name, m.data)
    if (!checked.accepted) return
    const now = Date.now()
    this.sql.exec("DELETE FROM recent WHERE at<=?", now - 60000)
    const { n, first } = this.sql
      .exec("SELECT count(*) n,min(at) first FROM recent WHERE viewer=?", viewer)
      .one()
    if (Number(n) >= 60) {
      this.sql.exec(
        `INSERT INTO burst VALUES(?,?,?,1,?) ON CONFLICT(viewer) DO UPDATE SET n=n+1,name=CASE WHEN name=excluded.name THEN name ELSE 'events' END`,
        viewer,
        who,
        m.name,
        Number(first) + 60000,
      )
      return
    }
    this.sql.exec("INSERT INTO recent VALUES(?,?)", viewer, now)
    return this.enqueue(who, m.name, checked.data, now)
  }
  flush() {
    const now = Date.now()
    return this.sql
      .exec("DELETE FROM burst WHERE until<=? RETURNING *", now)
      .toArray()
      .map((r) => this.enqueue(String(r.who), String(r.name), null, now, Number(r.n)))
  }
  next() {
    return this.sql.exec("SELECT min(until) t FROM burst").one().t as number | null
  }
  *pending() {
    for (const row of this.sql.exec("SELECT * FROM events ORDER BY seq"))
      yield { ...JSON.parse(String(row.body)), seq: row.seq }
  }
  dropped() {
    return this.sql.exec("SELECT dropped FROM counters").one().dropped
  }
  ack(seq: number) {
    if (Number.isSafeInteger(seq) && seq > 0) this.sql.exec("DELETE FROM events WHERE seq<=?", seq)
  }
}
