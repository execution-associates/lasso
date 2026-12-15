// Lasso kept its state in SQLite (`lasso.db`) before Postgres. On the first
// start with Postgres the lasso that owns the database copies supported rows of
// lasso.db into it, once, in one transaction, and records that in `kv`.
// lasso.db itself is left as it was: a lasso from before still runs on it.
// Should one run on it after the copy, its rows are not in Postgres, so the
// next start refuses rather than go on without them.
import { Database } from "bun:sqlite"
import { existsSync, statSync } from "node:fs"
import { type Db, isConflict, type Param } from "@lasso/chat-server/pg"

/** `kv`'s key that says lasso.db was brought in, and when. */
export const IMPORTED = "imported_from_sqlite"

/** `kv`'s key for lasso.db's modification times when it was brought in. */
export const IMPORTED_STAMP = "imported_from_sqlite_stamp"

/** `kv`'s key for a digest of lasso.db's rows when it was brought in. */
export const IMPORTED_DIGEST = "imported_from_sqlite_digest"

/**
 * lasso.db's and its write-ahead log's modification times: a write changes
 * one, and so does opening it without writing (`sqlite3` closing folds its
 * log in), so a changed stamp is checked against the rows (`digest`). Taken
 * once the copy's own reader is closed, since opening lasso.db makes its log
 * when there is none.
 */
const stamp = (path: string): string =>
  [path, `${path}-wal`].map((p) => (existsSync(p) ? statSync(p).mtimeMs : 0)).join(" ")

/** A digest of every row of every table in lasso.db, in no particular order. */
function digest(sqlite: Database): string {
  const hash = new Bun.CryptoHasher("sha256")
  const tables = sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
  for (const { name } of tables) {
    hash.update(`\0${name}\0`)
    const rows = sqlite
      .query<Record<string, unknown>, []>(`SELECT * FROM "${name}"`)
      .all()
      .map((row) => JSON.stringify(row))
      .sort()
    for (const row of rows) hash.update(`${row}\n`)
  }
  return hash.digest("hex")
}

/** The digest of lasso.db at `path`, read only. */
function digestOf(path: string): string {
  const sqlite = new Database(path, { readonly: true })
  try {
    return digest(sqlite)
  } finally {
    sqlite.close()
  }
}

/**
 * The SQLite chat schema this reads: lasso 9.42's, the last on SQLite. An
 * older lasso.db is brought up to it by running that lasso once.
 */
const CHAT_VERSION = 9

// Postgres caps one statement's parameters at 65535.
const MAX_PARAMS = 30_000

/**
 * Postgres text cannot hold a NUL. claude-theme.ts marked a theme that was
 * not set with "\0absent" in SQLite, "lasso:absent" now; any other NUL goes.
 */
const text = (value: Param): Param =>
  typeof value !== "string" || !value.includes("\0")
    ? value
    : value === "\0absent"
      ? "lasso:absent"
      : value.replaceAll("\0", "")

/**
 * Copies lasso.db at `path` into `db` unless that was done. Returns the rows
 * copied. Throws when lasso.db changed after it was copied.
 */
export async function importSqlite(db: Db, path: string): Promise<number> {
  const done = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", IMPORTED)
  if (done) {
    const seen = await db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      IMPORTED_STAMP,
    )
    const kept = await db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      IMPORTED_DIGEST,
    )
    const record = async (rows: string) => {
      await db.tx(async () => {
        await db.run("DELETE FROM kv WHERE key IN (?, ?)", IMPORTED_STAMP, IMPORTED_DIGEST)
        await db.run(
          "INSERT INTO kv (key, value) VALUES (?, ?), (?, ?)",
          IMPORTED_STAMP,
          stamp(path),
          IMPORTED_DIGEST,
          rows,
        )
      })
    }
    if (!seen || !kept) {
      // Copied, and stopped before this was recorded: what lasso.db is now is what was copied.
      await record(digestOf(path))
    } else if (seen.value !== stamp(path)) {
      // Opened since, and perhaps only read: the rows say whether it was written.
      const rows = digestOf(path)
      if (rows === kept.value) {
        await record(rows)
        return 0
      }
      throw new Error(
        `${path} changed after it was copied into this database on ${done.value}: a lasso before 10 ran on it, and what it wrote is not here. ` +
          `To keep what that lasso wrote, start again on an empty database (move the pg folder beside it aside, or on a Postgres server, a new database): lasso.db is copied anew. ` +
          `To keep this database instead, move lasso.db aside.`,
      )
    }
    return 0
  }
  const sqlite = new Database(path, { readonly: true })
  let copied = 0
  let rows: string
  try {
    rows = digest(sqlite)
    const has = (table: string) =>
      sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
      null
    if (has("chat_schema_migrations")) {
      const v = sqlite
        .query<{ v: number }, []>("SELECT MAX(version) AS v FROM chat_schema_migrations")
        .get()?.v
      if (v !== CHAT_VERSION) {
        throw new Error(
          `${path} is from lasso before 9.42 (chat schema ${v}, wants ${CHAT_VERSION}): run lasso 9.42 on it once, then this one`,
        )
      }
    }
    // Postgres's tables in the order they were made, which is an order their
    // references allow: a referenced table comes first.
    const tables = await db.all<{ table_name: string }>(
      `SELECT c.relname AS table_name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT LIKE '%schema_migrations'
       AND c.relname NOT IN ('page_events','page_event_sequence','page_event_notices','page_state','page_state_revisions')
       ORDER BY c.oid`,
    )
    await db.tx(async () => {
      // Afresh on each run of it (pg.ts runs a transaction again on a conflict).
      copied = 0
      for (const { table_name: table } of tables) {
        if (!has(table)) continue
        const theirs = new Set(
          sqlite
            .query<{ name: string }, []>(`PRAGMA table_info("${table}")`)
            .all()
            .map((c) => c.name),
        )
        const ours = await db.all<{ column_name: string; is_identity: string }>(
          `SELECT column_name, is_identity FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position`,
          table,
        )
        const columns = ours.map((c) => c.column_name).filter((c) => theirs.has(c))
        if (columns.length === 0) continue
        const rows = sqlite
          .query<Record<string, Param>, []>(
            `SELECT ${columns.map((c) => `"${c}"`).join(", ")} FROM "${table}"`,
          )
          .all()
        // A prompt in an old UI record must not enter the database, even briefly.
        if (table === "kv")
          for (const row of rows) {
            if (row.key !== "ui_state" || typeof row.value !== "string") continue
            try {
              const state = JSON.parse(row.value)
              if (state && Object.hasOwn(state, "draft")) {
                delete state.draft
                row.value = JSON.stringify(state)
              }
            } catch {
              row.value = "{}"
            }
          }
        const per = Math.max(1, Math.floor(MAX_PARAMS / columns.length))
        for (let i = 0; i < rows.length; i += per) {
          const batch = rows.slice(i, i + per)
          const tuple = `(${columns.map(() => "?").join(", ")})`
          try {
            await db.run(
              `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${batch.map(() => tuple).join(", ")}`,
              ...batch.flatMap((row) => columns.map((c) => text(row[c]))),
            )
          } catch (err) {
            if (isConflict(err)) throw err
            // Nothing was copied (one transaction), and lasso.db is as it was.
            const detail = (err as { detail?: string }).detail
            throw new Error(
              `${path}'s table ${table} cannot be copied into Postgres: ${err instanceof Error ? err.message : err}` +
                `${detail ? ` (${detail})` : ""}. Nothing was copied; mend or remove that row in lasso.db and start again.`,
            )
          }
        }
        copied += rows.length
        // An identity column goes on from the largest id brought in.
        for (const c of ours.filter(
          (one) => one.is_identity === "YES" && theirs.has(one.column_name),
        )) {
          await db.get(
            `SELECT setval(pg_get_serial_sequence('${table}', '${c.column_name}'), m) FROM
             (SELECT MAX(${c.column_name}) AS m FROM ${table}) s WHERE m IS NOT NULL`,
          )
        }
      }
      await db.run("INSERT INTO kv (key, value) VALUES (?, ?)", IMPORTED, new Date().toISOString())
    })
  } finally {
    sqlite.close()
  }
  await db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?), (?, ?)",
    IMPORTED_STAMP,
    stamp(path),
    IMPORTED_DIGEST,
    rows,
  )
  return copied
}
