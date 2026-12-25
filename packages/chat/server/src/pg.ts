// Throne's database: the Postgres server at THRONE_DATABASE_URL, through
// node-postgres. Every transaction is SERIALIZABLE and is run again when
// Postgres refuses it for a conflict, and a statement on its own runs in a
// transaction of its own: the code reads as if transactions ran one at a
// time. `tx` carries its connection in AsyncLocalStorage: every query made
// inside it, through any `Db`, joins it.
import { AsyncLocalStorage } from "node:async_hooks"
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import pg from "pg"

export type Param = string | number | bigint | boolean | null | undefined | Uint8Array

export interface Db {
  /** The first row, or undefined. */
  get<T>(sql: string, ...params: Param[]): Promise<T | undefined>
  all<T>(sql: string, ...params: Param[]): Promise<T[]>
  /** `changes`: the rows the statement inserted, updated or deleted. */
  run(sql: string, ...params: Param[]): Promise<{ changes: number }>
  /** Several statements, without parameters. */
  exec(sql: string): Promise<void>
  /**
   * Runs `fn` in a transaction: committed when it returns, rolled back when
   * it throws. Inside it, every query joins it; a nested `tx` is part of the
   * outer one.
   */
  tx<T>(fn: () => Promise<T>): Promise<T>
  /**
   * Runs `fn` once the open transaction commits, and never if it rolls back;
   * outside a transaction, now. What tells others of a write (a wake) goes
   * here, so they never look before it is there to see.
   */
  afterCommit(fn: () => void): void
  close(): Promise<void>
}

/**
 * `?` placeholders become `$1`, `$2`…, outside quotes and comments, so SQL
 * written for SQLite reads the same here.
 */
export function placeholders(sql: string): string {
  let out = ""
  let n = 0
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]
    if (c === "'" || c === '"') {
      const end = sql.indexOf(c, i + 1)
      const stop = end === -1 ? sql.length : end + 1
      out += sql.slice(i, stop)
      i = stop - 1
    } else if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i)
      const stop = end === -1 ? sql.length : end
      out += sql.slice(i, stop)
      i = stop - 1
    } else if (c === "?") {
      out += `$${++n}`
    } else {
      out += c
    }
  }
  return out
}

// SQLite gave numbers for integers and 0/1 for truths: throne's code reads
// them so. node-postgres gives int8 and numeric as strings, and booleans as
// booleans. Scoped to throne's pools, not node-postgres's defaults, which
// DBOS reads too.
const INT8 = 20
const NUMERIC = 1700
const BOOL = 16
const types = {
  getTypeParser: ((oid: number, format?: "text" | "binary") => {
    if (oid === INT8 || oid === NUMERIC) return (v: string) => Number(v)
    if (oid === BOOL) return (v: string) => (v === "t" ? 1 : 0)
    return pg.types.getTypeParser(oid, format as "text")
  }) as typeof pg.types.getTypeParser,
}

const value = (p: Param): unknown =>
  p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p

interface Open {
  client: pg.PoolClient
  live: boolean
  committed: Array<() => void>
}

/** The transaction open in this async context, across every Db. */
const current = new AsyncLocalStorage<Open>()

/** Postgres's codes for a transaction worth running again: a serialization failure, a deadlock. */
const CONFLICT = new Set(["40001", "40P01"])
/**
 * Whether `err` is Postgres refusing a transaction for a conflict, which `tx`
 * runs again: a catch inside a transaction throws it on rather than turning
 * it into another error.
 */
export const isConflict = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === "string" && CONFLICT.has(code)
}

/**
 * How many times a transaction Postgres refused is run, in all. A crowd on
 * one row clears one transaction a round, so a slow machine needs the tail.
 */
const ATTEMPTS = 12

/**
 * A Db on a pool of connections to a Postgres server. Transactions are
 * SERIALIZABLE and run again on a conflict, so `fn` may run more than once.
 */
export function poolDb(pool: pg.Pool, onClose: () => Promise<void> = async () => {}): Db {
  // A connection Postgres closes while idle (a restart) is replaced; unheard,
  // its error would end the process.
  pool.on("error", (error) => console.log(`database: ${error.message}`))
  // A query on its own runs in a transaction of its own, so it is
  // SERIALIZABLE and run again on a conflict, like every transaction: a
  // statement that numbers a row from the others (`MAX(n) + 1`) stays in step.
  const query = (sql: string, params: Param[]) => {
    const text = placeholders(sql)
    const values = params.map(value)
    const open = current.getStore()
    if (open?.live) return open.client.query(text, values)
    return db.tx(async () => (current.getStore() as Open).client.query(text, values))
  }
  const attempt = async <T>(fn: () => Promise<T>): Promise<T> => {
    const client = await pool.connect()
    const open: Open = { client, live: true, committed: [] }
    let result: T
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE")
      result = await current.run(open, fn)
      await client.query("COMMIT")
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {})
      throw err
    } finally {
      // Work the transaction started and did not wait for (a `void` call)
      // goes on outside it, on the pool.
      open.live = false
      client.release()
    }
    for (const after of open.committed) after()
    return result
  }
  const db: Db = {
    async get<T>(sql: string, ...params: Param[]) {
      return (await query(sql, params)).rows[0] as T | undefined
    },
    async all<T>(sql: string, ...params: Param[]) {
      return (await query(sql, params)).rows as T[]
    },
    async run(sql: string, ...params: Param[]) {
      return { changes: (await query(sql, params)).rowCount ?? 0 }
    },
    async exec(sql: string) {
      const open = current.getStore()
      await (open?.live ? open.client : pool).query(sql)
    },
    async tx<T>(fn: () => Promise<T>) {
      if (current.getStore()?.live) return fn()
      for (let n = 1; ; n++) {
        try {
          return await attempt(fn)
        } catch (err) {
          if (n >= ATTEMPTS || !isConflict(err)) throw err
          // Apart, so the transactions that met do not meet again: over a span
          // that doubles, since a crowd too big for one span keeps meeting in it.
          await Bun.sleep(Math.random() * Math.min(5 * 2 ** n, 250))
        }
      }
    },
    afterCommit(fn: () => void) {
      const open = current.getStore()
      if (open?.live) open.committed.push(fn)
      else fn()
    },
    async close() {
      await pool.end()
      await onClose()
    },
  }
  return db
}

/** The URL to show: no password. */
export function shownUrl(url: string): string {
  try {
    const u = new URL(url)
    u.password = ""
    return u.toString()
  } catch {
    return "the database URL"
  }
}

/**
 * The password `~/.pgpass` (or `$PGPASSFILE`) holds for `url`'s host, port,
 * database and user, matched as libpq matches them; a file others may read
 * is ignored, as libpq ignores it.
 */
export function pgpassFor(url: string): string | undefined {
  const file = process.env.PGPASSFILE || join(homedir(), ".pgpass")
  let text: string
  try {
    if ((statSync(file).mode & 0o077) !== 0) return undefined
    text = readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  const u = new URL(url)
  const user = decodeURIComponent(u.username)
  const want = [
    u.hostname || "localhost",
    u.port || "5432",
    decodeURIComponent(u.pathname.slice(1)) || user,
    user,
  ]
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue
    const fields: string[] = []
    let field = ""
    for (let i = 0; i < line.length; i++) {
      const c = line[i] as string
      if (c === "\\" && i + 1 < line.length) field += line[++i]
      else if (c === ":" && fields.length < 4) {
        fields.push(field)
        field = ""
      } else field += c
    }
    fields.push(field)
    if (fields.length < 5) continue
    if (want.every((v, i) => fields[i] === "*" || fields[i] === v)) return fields[4]
  }
  return undefined
}

/**
 * `url` with its password from `~/.pgpass` when it names none: what node-
 * postgres and DBOS connect with, so neither reads the file (node-postgres's
 * own reading of it is going away). Never shown: `shownUrl` is.
 */
export function withPassword(url: string): string {
  const u = new URL(url)
  if (u.password) return url
  const password = pgpassFor(url)
  if (password === undefined) return url
  u.password = password
  return u.toString()
}

/** A pool on the Postgres server at `url`. */
export function urlPool(url: string, max = 10): pg.Pool {
  return new pg.Pool({
    connectionString: withPassword(url),
    max,
    connectionTimeoutMillis: 10_000,
    types,
  })
}

/** A Db on the Postgres server at `url`. */
export const urlDb = (url: string, max = 10, onClose?: () => Promise<void>): Db =>
  poolDb(urlPool(url, max), onClose)

/** Every throne's key for the lock its database's owner holds (`ownUrlDb`). */
const OWNER_LOCK = 0x6c6173736f

/**
 * The Postgres server at `url`, for the throne that runs the loops: it holds
 * a lock in the database for as long as it runs, so a second owner is
 * refused. `lost` is called should the
 * lock's connection end under it (Postgres restarted): the lock went with it.
 */
export async function ownUrlDb(
  url: string,
  lost: (why: string) => void,
  waitMs = 60_000,
): Promise<Db> {
  // At boot the server may start after throne: it is waited for, a while,
  // rather than failed at once (and restarted until systemd gives up).
  const until = Date.now() + waitMs
  let holder: pg.Client
  for (;;) {
    holder = new pg.Client({ connectionString: withPassword(url), connectionTimeoutMillis: 10_000 })
    try {
      await holder.connect()
      break
    } catch (error) {
      await holder.end().catch(() => {})
      const why = error instanceof Error ? error.message : String(error)
      // A refused password or a missing database is not a server starting up.
      const code = (error as { code?: unknown }).code
      const fatal = typeof code === "string" && /^(28|3D)/.test(code)
      if (fatal || Date.now() >= until) {
        throw new Error(`cannot reach the database at ${shownUrl(url)}: ${why}`)
      }
      await Bun.sleep(2000)
    }
  }
  const got = await holder.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [
    OWNER_LOCK,
  ])
  if (!got.rows[0]?.ok) {
    await holder.end()
    throw new Error(`another throne runs the loops on the database at ${shownUrl(url)}`)
  }
  let closing = false
  holder.on("error", (error) => {
    if (!closing) lost(error.message)
  })
  holder.on("end", () => {
    if (!closing) lost("its connection closed")
  })
  return urlDb(url, 10, async () => {
    closing = true
    await holder.end().catch(() => {})
  })
}

const templates = new Map<(db: Db) => Promise<void>, Promise<string>>()

/**
 * A database of its own on the Postgres server at `base` (tests): a copy of
 * one made by `setup` once per process, dropped when the Db closes.
 */
async function serverScratch(
  base: string,
  setup: (db: Db) => Promise<void>,
): Promise<{ db: Db; address: string }> {
  const named = (name: string) => {
    const u = new URL(base)
    u.pathname = `/${name}`
    return u.toString()
  }
  const admin = async <T>(fn: (client: pg.Client) => Promise<T>): Promise<T> => {
    const client = new pg.Client({ connectionString: base })
    await client.connect()
    try {
      return await fn(client)
    } finally {
      await client.end()
    }
  }
  let template = templates.get(setup)
  if (!template) {
    template = (async () => {
      const name = `throne_tpl_${process.pid}_${templates.size}`
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`))
      await admin((c) => c.query(`CREATE DATABASE ${name}`))
      const db = urlDb(named(name), 2)
      await setup(db)
      await db.close()
      return name
    })()
    templates.set(setup, template)
  }
  const tpl = await template
  const name = `throne_t_${process.pid}_${crypto.randomUUID().slice(0, 8)}`
  // One copy of a template at a time: Postgres refuses a second while the first is made.
  copying = copying.then(() => admin((c) => c.query(`CREATE DATABASE ${name} TEMPLATE ${tpl}`)))
  await copying
  const address = named(name)
  const db = urlDb(address, 10, async () => {
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)).catch(() => {})
  })
  return { db, address }
}
let copying: Promise<unknown> = Promise.resolve()

/**
 * A database for a test, made by `setup` (its schema), on the Postgres server
 * at `THRONE_TEST_DATABASE_URL` (infra/verify/postgres.ts starts one in the
 * sandbox). `address` is its URL, where another Db connects (`connectDb`).
 */
export async function scratchDb(
  setup: (db: Db) => Promise<void>,
): Promise<{ db: Db; address: string }> {
  const base = process.env.THRONE_TEST_DATABASE_URL
  if (!base) {
    throw new Error(
      "THRONE_TEST_DATABASE_URL is not set: the tests need a Postgres server (infra/verify/postgres.ts)",
    )
  }
  return serverScratch(base, setup)
}
/** A database for a test, made by `setup` (scratchDb). */
export const memoryDb = async (setup: (db: Db) => Promise<void>): Promise<Db> =>
  (await scratchDb(setup)).db

/** A Db on the Postgres server at `url`, once it answers. */
export async function connectDb(url: string, max = 4): Promise<Db> {
  const db = urlDb(url, max)
  await db.get("SELECT 1").catch(async (error: Error) => {
    await db.close()
    throw new Error(`cannot reach the database at ${shownUrl(url)}: ${error.message}`)
  })
  return db
}

/**
 * Applies the steps of `steps` not yet recorded in `table`, each in its own
 * transaction. A step is appended, never edited.
 */
export async function migrate(db: Db, table: string, steps: readonly string[]): Promise<void> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS ${table} (version BIGINT PRIMARY KEY, applied_at TEXT NOT NULL)`,
  )
  const row = await db.get<{ v: number | null }>(`SELECT MAX(version) AS v FROM ${table}`)
  for (let v = row?.v ?? 0; v < steps.length; v++) {
    await db.tx(async () => {
      await db.exec(steps[v] as string)
      await db.run(
        `INSERT INTO ${table} (version, applied_at) VALUES (?, ?)`,
        v + 1,
        new Date().toISOString(),
      )
    })
  }
}
