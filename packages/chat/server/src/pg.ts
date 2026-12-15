// Lasso's database: PGlite (Postgres in WebAssembly), which one process owns
// and serves on a Unix socket; every caller, the owner included, talks to it
// over that socket with node-postgres. docs/spikes/pglite.md says why: a query
// made on the PGlite instance directly would run inside whichever socket
// client's transaction is open.
//
// The socket runs one client's transaction to its end before any other
// client's statements, so a transaction here is serializable, and a query on
// another connection while one is open waits for it. `tx` therefore carries
// its connection in AsyncLocalStorage: every query made inside it, through
// any `Db`, joins it.
import { AsyncLocalStorage } from "node:async_hooks"
import { dlopen, FFIType } from "bun:ffi"
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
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

/** A Db on a pool of connections to a PGlite socket (or any Postgres). */
export function poolDb(pool: pg.Pool, onClose: () => Promise<void> = async () => {}): Db {
  // pglite-socket keeps one connection's messages together only inside a
  // transaction: outside one, two connections' Parse/Bind/Execute interleave
  // ("bind message supplies 2 parameters, but prepared statement requires 1").
  // So a query on its own runs in a transaction of its own.
  const query = (sql: string, params: Param[]) => {
    const run = (client: pg.PoolClient) => client.query(placeholders(sql), params.map(value))
    const open = current.getStore()
    return open?.live
      ? run(open.client)
      : db.tx(async () => run((current.getStore() as Open).client))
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
      const client = await pool.connect()
      const open: Open = { client, live: true, committed: [] }
      let result: T
      try {
        await client.query("BEGIN")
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

/**
 * A database in memory, for tests: a copy of one `setup` made once per
 * process (its schema), served on a socket of its own.
 */
export async function memoryDb(setup: (db: Db) => Promise<void>): Promise<Db> {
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
  return (await ownDb({ socketFolder: folder, load: await template })).db
}

/** A Db on the socket another process serves in `socketFolder`. */
export async function connectDb(socketFolder: string, max = 4): Promise<Db> {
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
