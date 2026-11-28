/**
 * The one-time import of a standalone parley database into lasso's.
 *
 * The source is never written: it is snapshotted with `VACUUM INTO` (which a
 * read-only connection may do, and which gives one consistent picture even of
 * a file in WAL mode), the snapshot is brought up to this schema with the
 * standalone names, and its rows are copied into the `parley_…` tables in one
 * transaction, ids and all. Token hashes travel as they are, so every bot,
 * device and webhook token keeps working. Attachments' bytes are copied from
 * the source's data folder.
 *
 * It runs once: a database that records an import, or that already holds
 * people or bots of its own, is left alone.
 */
import { Database } from "bun:sqlite"
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { migrate, SCHEMA_VERSION } from "./db.ts"

/** Parent tables first, so that every foreign key finds its row. */
const TABLES = [
  "people",
  "bots",
  "bot_tokens",
  "grants",
  "devices",
  "threads",
  "messages",
  "asks",
  "bot_events",
  "event_tokens",
  "events",
  "jobs",
  "attachments",
  "push_subscriptions",
  "notifications",
  "settings",
] as const

/** Settings that belong to the process that made them, not to the data. */
const LOCAL_SETTINGS = new Set(["admin_token_hash"])

export class ImportError extends Error {}

export interface ImportResult {
  imported: boolean
  /** Why nothing was imported. */
  reason?: string
  /** Rows copied, per table. */
  rows: Record<string, number>
  /** Attachment files copied, and those the source's folder did not have. */
  files: number
  missingFiles: number
}

export interface ImportOptions {
  /** The source's data folder (default: `parley-data` beside the source file). */
  sourceData?: string
  /** Lasso's data folder for parley: attachments go to `<dataDir>/attachments`. */
  dataDir: string
  /** Where the snapshot is made (default: beside the destination's file). */
  scratchDir?: string
}

const count = (db: Database, table: string): number =>
  (db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n

const columns = (db: Database, table: string): string[] =>
  (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)

export function importDatabase(
  dest: Database,
  sourcePath: string,
  options: ImportOptions,
): ImportResult {
  const empty = { rows: {}, files: 0, missingFiles: 0 }
  const done = dest
    .query<{ value: string }, [string]>("SELECT value FROM parley_settings WHERE key = ?")
    .get("imported_from")
  if (done) return { imported: false, reason: `already imported: ${done.value}`, ...empty }
  if (count(dest, "parley_people") > 0 || count(dest, "parley_bots") > 0) {
    throw new ImportError(
      "lasso already holds parley people or bots of its own; the import is for a lasso that holds none",
    )
  }
  if (!existsSync(sourcePath)) throw new ImportError(`no parley database at ${sourcePath}`)

  const scratch = options.scratchDir ?? dirname(dest.filename)
  mkdirSync(scratch, { recursive: true })
  const snapshot = join(scratch, `parley-import-${process.pid}-${Date.now()}.db`)
  let sourceVersion = 0
  try {
    const source = new Database(sourcePath, { readonly: true })
    try {
      sourceVersion =
        (
          source.query("SELECT MAX(version) AS v FROM schema_migrations").get() as {
            v: number | null
          } | null
        )?.v ?? 0
      if (sourceVersion > SCHEMA_VERSION) {
        throw new ImportError(
          `the parley database is at schema ${sourceVersion}, newer than this lasso's ${SCHEMA_VERSION}`,
        )
      }
      source.query("VACUUM INTO ?").run(snapshot)
    } catch (err) {
      if (err instanceof ImportError) throw err
      throw new ImportError(`could not read ${sourcePath}: ${(err as Error).message}`)
    } finally {
      source.close()
    }

    const src = new Database(snapshot, { strict: true })
    try {
      // A standalone parley database, brought to this schema under its own names.
      migrate(src, SCHEMA_VERSION, "")
      const sourceData = options.sourceData ?? join(dirname(sourcePath), "parley-data")
      const files = copyAttachments(src, sourceData, options.dataDir)
      const rows = copyRows(src, dest, sourcePath, sourceVersion)
      return { imported: true, rows, ...files }
    } finally {
      src.close()
    }
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(snapshot + suffix, { force: true })
  }
}

function copyAttachments(
  src: Database,
  sourceData: string,
  dataDir: string,
): { files: number; missingFiles: number } {
  const ids = (src.query("SELECT id FROM attachments").all() as { id: string }[]).map((r) => r.id)
  const to = join(dataDir, "attachments")
  if (ids.length > 0) mkdirSync(to, { recursive: true, mode: 0o700 })
  let files = 0
  let missingFiles = 0
  for (const id of ids) {
    // An id is the server's own (`att_` and base64url), never a path.
    if (!/^att_[A-Za-z0-9_-]+$/.test(id)) continue
    const from = join(sourceData, "attachments", id)
    if (!existsSync(from)) {
      missingFiles++
      continue
    }
    copyFileSync(from, join(to, id))
    files++
  }
  return { files, missingFiles }
}

function copyRows(
  src: Database,
  dest: Database,
  sourcePath: string,
  schema: number,
): Record<string, number> {
  const rows: Record<string, number> = {}
  const run = dest.transaction(() => {
    for (const table of TABLES) {
      const target = `parley_${table}`
      const have = new Set(columns(src, table))
      const cols = columns(dest, target).filter((c) => have.has(c))
      const list = cols.map((c) => `"${c}"`).join(", ")
      const insert = dest.prepare(
        `INSERT ${table === "settings" ? "OR REPLACE " : ""}INTO ${target} (${list}) VALUES (${cols.map(() => "?").join(", ")})`,
      )
      let n = 0
      for (const row of src.query(`SELECT ${list} FROM ${table}`).iterate() as Iterable<
        Record<string, unknown>
      >) {
        if (table === "settings" && LOCAL_SETTINGS.has(row.key as string)) continue
        insert.run(...(cols.map((c) => row[c]) as never[]))
        n++
      }
      rows[table] = n
    }
    // AUTOINCREMENT counters go on from where the source's were, so a stream
    // cursor a client holds never sees an id used twice.
    const seqs = src.query("SELECT name, seq FROM sqlite_sequence").all() as {
      name: string
      seq: number
    }[]
    for (const { name, seq } of seqs) {
      if (!(TABLES as readonly string[]).includes(name)) continue
      const target = `parley_${name}`
      const at = dest
        .query<{ seq: number }, [string]>("SELECT seq FROM sqlite_sequence WHERE name = ?")
        .get(target)
      if (at === null) {
        dest.query("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(target, seq)
      } else if (at.seq < seq) {
        dest.query("UPDATE sqlite_sequence SET seq = ? WHERE name = ?").run(seq, target)
      }
    }
    dest
      .query("INSERT INTO parley_settings (key, value) VALUES ('imported_from', ?)")
      .run(JSON.stringify({ path: sourcePath, schema, at: new Date().toISOString() }))
  })
  run.immediate()
  return rows
}
