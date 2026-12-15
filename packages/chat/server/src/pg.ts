// Lasso's database, through node-postgres: a Postgres server at a URL
// (LASSO_DATABASE_URL), or else PGlite (Postgres in WebAssembly), which one
// process owns and serves on a Unix socket that every caller, the owner
// included, talks to. docs/spikes/pglite.md says why: a query made on the
// PGlite instance directly would run inside whichever socket client's
// transaction is open.
//
// The PGlite socket runs one client's transaction to its end before any other
// client's statements, so a transaction there is serializable. On a Postgres
// server a transaction is SERIALIZABLE too, and is run again when Postgres
// refuses it for a conflict: the code reads as if transactions ran one at a
// time on either. `tx` carries its connection in AsyncLocalStorage: every
// query made inside it, through any `Db`, joins it.
import { AsyncLocalStorage } from "node:async_hooks"
import { dlopen, FFIType } from "bun:ffi"
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PGlite } from "@electric-sql/pglite"
import { PGLiteSocketServer } from "@electric-sql/pglite-socket"
// Embedded in the compiled binary (`with { type: "file" }`), which has no
// PGlite files on disk; under `bun run` these are the paths in node_modules.
import initdbWasm from "@electric-sql/pglite/initdb.wasm" with { type: "file" }
import pgliteData from "@electric-sql/pglite/pglite.data" with { type: "file" }
import pgliteWasm from "@electric-sql/pglite/pglite.wasm" with { type: "file" }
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

/** The socket's name inside its folder: what node-postgres looks for. */
export const SOCKET = ".s.PGSQL.5432"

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

// SQLite gave numbers for integers and 0/1 for truths: lasso's code reads
// them so. node-postgres gives int8 and numeric as strings, and booleans as
// booleans. Scoped to lasso's pools, not node-postgres's defaults, which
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

/** How many times a transaction Postgres refused is run, in all. */
const ATTEMPTS = 8

/**
 * A Db on a pool of connections: to a PGlite socket (`server` false), or to a
 * Postgres server, where transactions are SERIALIZABLE and run again on a
 * conflict, so `fn` may run more than once.
 */
export function poolDb(
  pool: pg.Pool,
  onClose: () => Promise<void> = async () => {},
  options: { server?: boolean } = {},
): Db {
  const server = options.server === true
  // A connection Postgres closes while idle (a restart) is replaced; unheard,
  // its error would end the process.
  pool.on("error", (error) => console.log(`database: ${error.message}`))
  // A query on its own runs in a transaction of its own. On PGlite that is
  // because pglite-socket keeps one connection's messages together only
  // inside a transaction: outside one, two connections' Parse/Bind/Execute
  // interleave ("bind message supplies 2 parameters, but prepared statement
  // requires 1"). On a server it makes the statement SERIALIZABLE, and run
  // again on a conflict, like every transaction: a statement that numbers a
  // row from the others (`MAX(n) + 1`) stays in step.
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
      await client.query(server ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN")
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
      // One simple-protocol message, which the socket does not split.
      const open = current.getStore()
      await (open?.live ? open.client : pool).query(sql)
    },
    async tx<T>(fn: () => Promise<T>) {
      if (current.getStore()?.live) return fn()
      for (let n = 1; ; n++) {
        try {
          return await attempt(fn)
        } catch (err) {
          if (!server || n >= ATTEMPTS || !isConflict(err)) throw err
          // A little apart, so the transactions that met do not meet again.
          await Bun.sleep(Math.random() * 10 * n)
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

/** Whether `where` is a Postgres URL rather than a socket's folder. */
export const isUrl = (where: string): boolean => /^postgres(ql)?:\/\//.test(where)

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
  poolDb(urlPool(url, max), onClose, { server: true })

/** Every lasso's key for the lock its database's owner holds (`ownUrlDb`). */
const OWNER_LOCK = 0x6c6173736f

/**
 * The Postgres server at `url`, for the lasso that runs the loops: it holds
 * a lock in the database for as long as it runs, so a second owner is
 * refused, as PGlite's folder lock refuses one. `lost` is called should the
 * lock's connection end under it (Postgres restarted): the lock went with it.
 */
export async function ownUrlDb(
  url: string,
  lost: (why: string) => void,
  waitMs = 60_000,
): Promise<Db> {
  // At boot the server may start after lasso: it is waited for, a while,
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
    throw new Error(`another lasso runs the loops on the database at ${shownUrl(url)}`)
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

/** A pool on the socket in `folder`. */
export function connectPool(folder: string, max = 4): pg.Pool {
  return new pg.Pool({
    // A host that is not an absolute path is a host name to node-postgres.
    host: resolve(folder),
    user: "postgres",
    database: "postgres",
    max,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 10_000,
    types,
  })
}

let assets:
  | Promise<{
      pgliteWasmModule: WebAssembly.Module
      initdbWasmModule: WebAssembly.Module
      fsBundle: Blob
    }>
  | undefined

/** PGlite's wasm and data, read once per process. */
export function pgliteAssets() {
  assets ??= (async () => ({
    pgliteWasmModule: await WebAssembly.compile(await Bun.file(pgliteWasm).arrayBuffer()),
    initdbWasmModule: await WebAssembly.compile(await Bun.file(initdbWasm).arrayBuffer()),
    fsBundle: new Blob([await Bun.file(pgliteData).arrayBuffer()]),
  }))()
  return assets
}

let libc: { flock: (fd: number, op: number) => number } | undefined

/**
 * Takes `<dataDir>.lock` for this process, or throws. PGlite does not lock
 * its data folder, and a second process opening it overwrites the first's
 * writes; flock is let go by the kernel when the process ends, however it
 * ends. Returns the descriptor, whose closing lets it go.
 */
function lockFolder(dataDir: string): number {
  libc ??= dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols
  const fd = openSync(`${dataDir}.lock`, "a", 0o600)
  const LOCK_EX = 2
  const LOCK_NB = 4
  if (libc.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd)
    throw new Error(`another process has the database at ${dataDir} open`)
  }
  return fd
}

export interface Owned {
  db: Db
  pglite: PGlite
  /** Where the socket is: what `connectDb` takes. */
  socketFolder: string
}

/**
 * Opens PGlite and serves it on a socket in `socketFolder`. `dataDir`
 * undefined keeps it in memory; `load` starts it from a dump (tests).
 * Closing the Db stops the socket and PGlite.
 */
export async function ownDb(options: {
  dataDir?: string
  socketFolder: string
  load?: Blob
  maxConnections?: number
}): Promise<Owned> {
  const { dataDir, socketFolder } = options
  if (dataDir) mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const lock = dataDir ? lockFolder(dataDir) : undefined
  mkdirSync(socketFolder, { recursive: true, mode: 0o700 })
  const socket = join(socketFolder, SOCKET)
  // One left by a process that died: nothing listens on it.
  if (existsSync(socket)) rmSync(socket)
  const pglite = await PGlite.create({
    ...(dataDir ? { dataDir } : {}),
    ...(options.load ? { loadDataDir: options.load } : {}),
    ...(await pgliteAssets()),
  })
  const server = new PGLiteSocketServer({
    db: pglite,
    path: socket,
    maxConnections: options.maxConnections ?? 32,
  })
  await server.start()
  // It serves the secrets table: lasso's user alone may connect.
  chmodSync(socket, 0o600)
  const db = poolDb(connectPool(socketFolder), async () => {
    await server.stop()
    await pglite.close()
    rmSync(socket, { force: true })
    if (lock !== undefined) closeSync(lock)
  })
  return { db, pglite, socketFolder }
}

const templates = new Map<(db: Db) => Promise<void>, Promise<Blob>>()

const serverTemplates = new Map<(db: Db) => Promise<void>, Promise<string>>()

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
  let template = serverTemplates.get(setup)
  if (!template) {
    template = (async () => {
      const name = `lasso_tpl_${process.pid}_${serverTemplates.size}`
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`))
      await admin((c) => c.query(`CREATE DATABASE ${name}`))
      const db = urlDb(named(name), 2)
      await setup(db)
      await db.close()
      return name
    })()
    serverTemplates.set(setup, template)
  }
  const tpl = await template
  const name = `lasso_t_${process.pid}_${crypto.randomUUID().slice(0, 8)}`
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
 * A database for a test, made by `setup` (its schema): on the Postgres server
 * at `LASSO_TEST_DATABASE_URL` when that is set, else PGlite in memory on a
 * socket of its own. `address` is where another Db connects (`connectDb`).
 */
export async function scratchDb(
  setup: (db: Db) => Promise<void>,
): Promise<{ db: Db; address: string }> {
  const base = process.env.LASSO_TEST_DATABASE_URL
  if (base) return serverScratch(base, setup)
  let template = templates.get(setup)
  if (!template) {
    template = (async () => {
      const made = await ownDb({
        socketFolder: join(tmpdir(), `lasso-tpl-${process.pid}-${templates.size}`),
      })
      await setup(made.db)
      const dump = await made.pglite.dumpDataDir("none")
      await made.db.close()
      return dump
    })()
    templates.set(setup, template)
  }
  const folder = join(tmpdir(), `lasso-db-${process.pid}-${crypto.randomUUID().slice(0, 8)}`)
  return { db: (await ownDb({ socketFolder: folder, load: await template })).db, address: folder }
}

/** A database for a test, made by `setup` (scratchDb). */
export const memoryDb = async (setup: (db: Db) => Promise<void>): Promise<Db> =>
  (await scratchDb(setup)).db

/**
 * A Db on the database at `where`: a Postgres URL, or the folder of the
 * socket another process serves PGlite on.
 */
export async function connectDb(where: string, max = 4): Promise<Db> {
  if (isUrl(where)) {
    const db = urlDb(where, max)
    await db.get("SELECT 1").catch(async (error: Error) => {
      await db.close()
      throw new Error(`cannot reach the database at ${shownUrl(where)}: ${error.message}`)
    })
    return db
  }
  const socketFolder = where
  if (!existsSync(join(socketFolder, SOCKET))) {
    throw new Error(`no database is served at ${socketFolder}: is lasso running?`)
  }
  const db = poolDb(connectPool(socketFolder, max))
  await db.get("SELECT 1")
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
