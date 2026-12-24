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
  throne?: number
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
const retention = 30 * 86400000
const anonymous = (id: string) => id.startsWith("d.") && !id.includes("@")
export class Store {
  constructor(
    private sql: SqlStorage,
    private now: () => number,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS kv(viewer TEXT,key TEXT,value TEXT,bytes INTEGER,rev INTEGER,by TEXT,source TEXT,expires INTEGER,PRIMARY KEY(viewer,key));
 CREATE TABLE IF NOT EXISTS rejected(key TEXT PRIMARY KEY,rev INTEGER);
 CREATE INDEX IF NOT EXISTS tombstone_expiry ON kv(expires) WHERE expires IS NOT NULL;
 CREATE TABLE IF NOT EXISTS usage(viewer TEXT PRIMARY KEY,n INTEGER,bytes INTEGER,seen INTEGER);
 CREATE INDEX IF NOT EXISTS device_seen ON usage(seen) WHERE seen IS NOT NULL;
 CREATE TABLE IF NOT EXISTS devices(viewer TEXT PRIMARY KEY,ip TEXT);
 CREATE INDEX IF NOT EXISTS devices_ip ON devices(ip);
 CREATE TABLE IF NOT EXISTS writers(key TEXT PRIMARY KEY,writer TEXT);
 CREATE INDEX IF NOT EXISTS writers_by ON writers(writer);
 CREATE TABLE IF NOT EXISTS anonymous_total(id INTEGER PRIMARY KEY,n INTEGER,bytes INTEGER);
 INSERT OR IGNORE INTO anonymous_total VALUES(1,0,0);
 CREATE INDEX IF NOT EXISTS kv_owner ON kv(viewer,key) WHERE value IS NOT NULL;
 CREATE TABLE IF NOT EXISTS counters(id INTEGER PRIMARY KEY,rev INTEGER,dropped INTEGER);
 INSERT OR IGNORE INTO counters VALUES(1,0,0);
 CREATE TABLE IF NOT EXISTS recent(viewer TEXT,at INTEGER);
 CREATE INDEX IF NOT EXISTS recent_at ON recent(at);
 CREATE INDEX IF NOT EXISTS recent_viewer ON recent(viewer,at);
 CREATE TABLE IF NOT EXISTS burst(viewer TEXT PRIMARY KEY,who TEXT,name TEXT,n INTEGER,until INTEGER);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT,anon INTEGER); CREATE INDEX IF NOT EXISTS event_class ON events(anon,seq)`)
  }
  private budget(viewer: string) {
    return (
      this.sql
        .exec<{ n: number; bytes: number }>("SELECT n,bytes FROM usage WHERE viewer=?", viewer)
        .toArray()[0] ?? { n: 0, bytes: 0 }
    )
  }
  private charge(viewer: string, n: number, bytes: number) {
    const device = anonymous(viewer)
    this.sql.exec(
      `INSERT INTO usage VALUES(?,?,?,?) ON CONFLICT(viewer) DO UPDATE SET n=n+excluded.n,bytes=bytes+excluded.bytes,seen=excluded.seen`,
      viewer,
      n,
      bytes,
      device ? this.now() : null,
    )
    if (viewer) this.sql.exec("DELETE FROM usage WHERE viewer=? AND n=0", viewer)
    if (device) this.sql.exec("UPDATE anonymous_total SET n=n+?,bytes=bytes+?", n, bytes)
  }
  forget(viewer: string) {
    if (!viewer) return
    const { n, bytes } = this.budget(viewer)
    this.sql.exec("DELETE FROM kv WHERE viewer=?", viewer)
    this.charge(viewer, -n, -bytes)
    this.sql.exec("DELETE FROM devices WHERE viewer=?", viewer)
  }
  touch(viewer: string) {
    if (anonymous(viewer))
      this.sql.exec(
        "UPDATE usage SET seen=? WHERE viewer=? AND seen<?",
        this.now(),
        viewer,
        this.now() - 60000,
      )
  }
  prune() {
    for (const { viewer } of this.sql
      .exec("SELECT viewer FROM usage WHERE seen<=?", this.now() - retention)
      .toArray())
      this.forget(String(viewer))
    const n = this.sql.exec("DELETE FROM kv WHERE expires<=?", this.now()).rowsWritten
    if (n) this.charge("", -n, 0)
  }
  reject(key: string, rev: number) {
    if (typeof key === "string" && Number.isSafeInteger(rev))
      this.sql.exec(
        "INSERT OR REPLACE INTO rejected SELECT key,rev FROM kv WHERE viewer='' AND key=? AND rev=? AND source='edge'",
        key,
        rev,
      )
  }
  acknowledge(key: string, rev: number) {
    if (typeof key !== "string" || !Number.isSafeInteger(rev)) return
    const row = this.sql
      .exec(
        "DELETE FROM kv WHERE viewer='' AND key=? AND rev=? AND value IS NULL RETURNING bytes",
        key,
        rev,
      )
      .toArray()[0]
    if (row) {
      this.charge("", -1, -Number(row.bytes))
      this.sql.exec("DELETE FROM writers WHERE key=?", key)
      this.sql.exec("DELETE FROM rejected WHERE key=?", key)
    }
  }
  private blocked = new Map<string, number>()
  private reserve(
    viewer: string,
    ip: string,
    n: number,
    delta: number,
    total: { bytes: number; n: number },
  ) {
    // Charge the whole device to its current network, including on a move.
    for (;;) {
      const local = this.sql
        .exec(
          "SELECT count(*) devices,coalesce(sum(bytes),0) bytes FROM usage JOIN devices USING(viewer) WHERE ip=? AND viewer<>?",
          ip,
          viewer,
        )
        .one()
      const over = Number(local.devices) >= 8 || Number(local.bytes) + total.bytes + delta > 1048576
      const full = this.sql
        .exec("SELECT 1 FROM anonymous_total WHERE n+?>10000 OR bytes+?>8388608", n, delta)
        .toArray().length
      if (!over && !full) break
      const own = this.sql
        .exec(
          "SELECT viewer FROM usage JOIN devices USING(viewer) WHERE ip=? AND viewer<>? ORDER BY seen,usage.rowid LIMIT 1",
          ip,
          viewer,
        )
        .toArray()[0]
      const victim =
        own ??
        (!over
          ? this.sql
              .exec(
                "SELECT viewer FROM usage WHERE viewer<>? AND seen<=? ORDER BY seen,rowid LIMIT 1",
                viewer,
                this.now() - 7 * 86400000,
              )
              .toArray()[0]
          : undefined)
      if (!victim) return false
      this.forget(String(victim.viewer))
    }
    this.sql.exec("INSERT OR REPLACE INTO devices VALUES(?,?)", viewer, ip)
    return true
  }
  private limit(buckets: [string, number][]) {
    const now = this.now()
    for (const [key] of buckets) {
      const until = this.blocked.get(key)
      if (until && until > now) return { key, until }
      this.blocked.delete(key)
    }
    this.sql.exec("DELETE FROM recent WHERE at<=?", now - 60000)
    for (const [key, max] of buckets) {
      const row = this.sql
        .exec("SELECT count(*) n,min(at) first FROM recent WHERE viewer=?", key)
        .one()
      if (Number(row.n) >= max) {
        const until = Number(row.first) + 60000
        if (this.blocked.size >= 4096) this.blocked.clear()
        this.blocked.set(key, until)
        return { key, until }
      }
    }
    for (const [key] of buckets) this.sql.exec("INSERT INTO recent VALUES(?,?)", key, now)
  }
  entries(viewer: string) {
    const entries: [string, unknown, number][] = [],
      omitted: [string, number, number][] = []
    let remaining = 256 * 1024
    for (const r of this.sql.exec<Row & { bytes: number }>(
      "SELECT * FROM kv WHERE viewer=? AND key GLOB 'ls:*' ORDER BY key",
      viewer,
    )) {
      if (r.bytes > remaining) omitted.push([r.key, r.bytes, r.rev])
      else {
        remaining -= r.bytes
        entries.push([r.key, JSON.parse(r.value!), r.rev])
      }
    }
    return { entries, omitted }
  }
  *snapshot() {
    for (const row of this.sql.exec<Row>(
      "SELECT * FROM kv WHERE viewer='' AND NOT EXISTS(SELECT 1 FROM rejected r WHERE r.key=kv.key AND r.rev=kv.rev) ORDER BY rev",
    ))
      yield change(row)
  }
  state(m: Input, id: string, by: string, link: boolean, canEdit: boolean, ip = "unknown") {
    if (!link) {
      const read = m.op === "get" || m.op === "keys",
        kind = read ? "read:" : "write:"
      const limits: [string, number][] = [[kind + id, read ? 900 : 300]]
      if (anonymous(id))
        limits.unshift([kind + "ip:" + ip, read ? 1800 : 600], [kind + "all", read ? 7200 : 2400])
      const hit = this.limit(limits)
      if (hit) return { ...bad("State rate exceeded"), until: hit.until }
      if (m.scope === "mine" && id.startsWith("d.temp."))
        return bad("Storage requires a device cookie")
      if (read) this.touch(id)
    }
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
    const source = link ? "throne" : "edge"
    // A page-wide Lamport clock issues local revisions. Merge per key, retaining
    // shared tombstones so an offline update cannot resurrect a newer deletion.
    const clock = Number(this.sql.exec("SELECT rev FROM counters").one().rev)
    const rev = link ? m.rev : clock + 1
    if (!rev || !Number.isSafeInteger(rev) || rev < 1 || rev >= Number.MAX_SAFE_INTEGER)
      return bad("Invalid revision")
    if (link && old && (old.rev > rev || (old.rev === rev && old.source === "throne")))
      return { ok: true, rev: old.rev, current: change(old) }
    if (!link && op === "delete" && old?.value == null) return { ok: true, rev: 0 }
    const value = op === "delete" ? null : JSON.stringify(m.value)
    if (value === undefined) return bad("Missing value")
    const length = value === null ? 0 : size(value)
    if (length > 256 * 1024) return bad("Value exceeds 256 KiB")
    const device = anonymous(viewer),
      totals = this.budget(viewer)
    const drop = value === null && (link || !!viewer),
      bytes = drop ? 0 : length + size(key)
    const n = drop ? (old ? -1 : 0) : old ? 0 : 1,
      delta = bytes - (old?.bytes ?? 0)
    if (totals.n + n > (!viewer ? 5000 : device ? 100 : 500)) return bad("Key quota exceeded")
    if (totals.bytes + delta > (!viewer ? 10240 : device ? 256 : 2048) * 1024)
      return bad("Storage quota exceeded")
    if (device && !drop && !this.reserve(viewer, ip, n, delta, totals))
      return bad("Storage quota exceeded")
    if (!viewer && !old && !link) {
      const writer = anonymous(id) ? "anonymous" : id
      if (
        Number(this.sql.exec("SELECT count(*) n FROM writers WHERE writer=?", writer).one().n) >=
        1000
      )
        return bad("Writer key quota exceeded")
      this.sql.exec("INSERT OR REPLACE INTO writers VALUES(?,?)", key, writer)
    }
    if (!viewer && drop) this.sql.exec("DELETE FROM writers WHERE key=?", key)
    if (device && totals.n + n === 0) this.sql.exec("DELETE FROM devices WHERE viewer=?", viewer)
    this.sql.exec("UPDATE counters SET rev=max(rev,?)", rev)
    if (drop) this.sql.exec("DELETE FROM kv WHERE viewer=? AND key=?", viewer, key)
    else
      this.sql.exec(
        "INSERT OR REPLACE INTO kv VALUES(?,?,?,?,?,?,?,?)",
        viewer,
        key,
        value,
        bytes,
        rev,
        by,
        source,
        null,
      )
    if (!viewer) this.sql.exec("DELETE FROM rejected WHERE key=?", key)
    this.charge(viewer, n, delta)
    return { ok: true, rev, change: change({ key, value, rev, by, source }, scope) }
  }
  private enqueue(who: string, name: string, data: unknown, at: number, count?: number) {
    const body = { type: "event", who, anonymous: who === "anonymous", name, data, at, count }
    const seq = Number(
      this.sql
        .exec(
          "INSERT INTO events(body,anon) VALUES(?,?) RETURNING seq",
          JSON.stringify(body),
          +body.anonymous,
        )
        .one().seq,
    )
    const dropped = this.sql.exec(
      "DELETE FROM events WHERE seq=(SELECT seq FROM events WHERE anon=? ORDER BY seq DESC LIMIT 1 OFFSET ?)",
      +body.anonymous,
      body.anonymous ? 250 : 750,
    ).rowsWritten
    if (dropped) this.sql.exec("UPDATE counters SET dropped=dropped+?", dropped)
    return { ...body, seq }
  }
  private overflow = new Map<string, number>()
  countBlocked(key: string) {
    this.overflow.set(key, Math.min(100000, (this.overflow.get(key) ?? 0) + 1))
  }
  event(
    m: Input,
    viewer: string,
    who: string,
    config: PageEventsConfig,
    ip: string,
    block?: (key: string, until: number) => void,
  ) {
    if (typeof m.name !== "string" || !eventName.test(m.name))
      return { accepted: false, reason: "undeclared" } as const
    const checked = validatedEvent(config, m.name, m.data)
    if (!checked.accepted) return checked
    const now = this.now(),
      limits: [string, number][] = [["event:" + viewer, 60]]
    if (who === "anonymous") limits.unshift(["event:all", 300], ["ip:" + ip, 120])
    const hit = this.limit(limits)
    if (hit) {
      block?.(hit.key, hit.until)
      if (this.overflow.has(hit.key)) {
        this.countBlocked(hit.key)
        return { accepted: false, reason: "rate-limited" } as const
      }
      this.overflow.set(hit.key, 0)
      this.sql.exec(
        `INSERT INTO burst VALUES(?,?,?,1,?) ON CONFLICT(viewer) DO UPDATE SET n=n+1,name=CASE WHEN name=excluded.name THEN name ELSE 'events' END`,
        hit.key,
        who,
        m.name,
        hit.until,
      )
      return { accepted: false, reason: "rate-limited" } as const
    }
    this.touch(viewer)
    return { accepted: true, event: this.enqueue(who, m.name, checked.data, now) } as const
  }
  flush() {
    const now = this.now()
    return this.sql
      .exec("DELETE FROM burst WHERE until<=? RETURNING *", now)
      .toArray()
      .map((r) => {
        const extra = this.overflow.get(String(r.viewer)) ?? 0
        this.overflow.delete(String(r.viewer))
        return this.enqueue(String(r.who), String(r.name), null, now, Number(r.n) + extra)
      })
  }
  next() {
    return this.sql
      .exec(
        `SELECT min(t) t FROM (SELECT min(until) t FROM burst UNION ALL SELECT min(expires) FROM kv WHERE expires IS NOT NULL UNION ALL SELECT min(seen)+? FROM usage WHERE seen IS NOT NULL)`,
        retention,
      )
      .one().t as number | null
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
