// Lasso's own state: one SQLite file. The schema is additive and its
// migrations are idempotent, run at every start. Chat's tables are in the
// same file, named chat_…, with migrations of their own (chat.ts).
import { Database } from "bun:sqlite"
import { chmodSync, existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ensureAlertSchema } from "./alerts.ts"

/**
 * Where lasso keeps its state: `LASSO_STATE_DIR`, else `~/.lasso/state`. An
 * install whose state is still in `~/.lasso/next` (it holds a `lasso.db` and
 * `~/.lasso/state` does not) keeps running on it, untouched.
 */
export const stateDir = (home: string = homedir()): string => {
  if (process.env.LASSO_STATE_DIR) return process.env.LASSO_STATE_DIR
  const dir = join(home, ".lasso", "state")
  const earlier = join(home, ".lasso", "next")
  return !existsSync(join(dir, "lasso.db")) && existsSync(join(earlier, "lasso.db")) ? earlier : dir
}

export function openStore(path?: string): Database {
  const file = path ?? join(stateDir(), "lasso.db")
  if (file !== ":memory:") mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 })
  const db = new Database(file, { create: true, strict: true })
  db.exec("PRAGMA journal_mode = WAL")
  // It holds secrets typed into Settings (secrets.ts): readable by lasso's user alone.
  if (file !== ":memory:") {
    for (const one of [file, `${file}-wal`, `${file}-shm`]) {
      try {
        chmodSync(one, 0o600)
      } catch {
        // Not made yet: SQLite makes it with the file's mode.
      }
    }
  }
  db.exec("PRAGMA busy_timeout = 5000")
  // Chat's tables, in this file too, delete what was a bot's by cascade.
  db.exec("PRAGMA foreign_keys = ON")
  db.exec(`
    CREATE TABLE IF NOT EXISTS bots (
      name       TEXT PRIMARY KEY,
      folder     TEXT NOT NULL,
      machine    TEXT,
      model      TEXT,
      channel    TEXT,
      args       TEXT NOT NULL DEFAULT '[]',
      autostart  INTEGER NOT NULL DEFAULT 1,
      held       INTEGER NOT NULL DEFAULT 0,
      started    INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    -- Secrets typed into Settings (secrets.ts): read where they are used, never served.
    CREATE TABLE IF NOT EXISTS secrets (
      name  TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)
  // Columns added since the table was first made. Adding one twice fails, which
  // is how an existing database says it already has it. `shell_sandbox`,
  // `shell_hosts`, `sandbox`, `forwards` and `position` are read by nothing; the schema only grows.
  for (const column of [
    "sandbox INTEGER NOT NULL DEFAULT 0",
    "forwards TEXT NOT NULL DEFAULT '[]'",
    "env TEXT NOT NULL DEFAULT '{}'",
    "shell_sandbox INTEGER NOT NULL DEFAULT 0",
    "own_mcp_only INTEGER NOT NULL DEFAULT 1",
    "profile TEXT",
    "channels TEXT NOT NULL DEFAULT '[]'",
    "shell_hosts TEXT NOT NULL DEFAULT '[]'",
    "position INTEGER",
  ]) {
    try {
      db.exec(`ALTER TABLE bots ADD COLUMN ${column}`)
    } catch {
      // Already there.
    }
  }
  // Liveness alerts' tables, and the bots' hold and alerts columns (alerts.ts).
  ensureAlertSchema(db)
  // A bot's chat channel is lasso-chat; one saved under its former name follows.
  db.exec("UPDATE bots SET channel = 'lasso-chat' WHERE channel = 'parley'")
  db.exec(
    `UPDATE bots SET channels = replace(channels, '"parley"', '"lasso-chat"') WHERE channels LIKE '%"parley"%'`,
  )
  return db
}
