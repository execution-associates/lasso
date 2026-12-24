import { Database } from "bun:sqlite"
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Db } from "@throne/chat-server/pg"
import { IMPORTED, IMPORTED_STAMP, importSqlite } from "../src/sqlite-import.ts"
import { memoryStore } from "../src/store.ts"

const dirs: string[] = []
const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A lasso.db as throne 9.42 left it, with a little of everything. */
function sqliteFile(chatVersion = 9): string {
  const dir = mkdtempSync(join(tmpdir(), "import-"))
  dirs.push(dir)
  const path = join(dir, "lasso.db")
  const db = new Database(path, { create: true })
  // As throne 9.42 kept it: with a write-ahead log.
  db.exec("PRAGMA journal_mode = WAL")
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO kv VALUES ('theme', '{"name":"dusk"}');
    INSERT INTO kv VALUES ('claude_theme_before', char(0) || 'absent');
    -- No 'position' column: one lasso.db may lack a column throne has since added.
    CREATE TABLE bots (name TEXT PRIMARY KEY, folder TEXT NOT NULL, autostart INTEGER NOT NULL DEFAULT 1,
      created_ms INTEGER NOT NULL, env TEXT NOT NULL DEFAULT '{}');
    INSERT INTO bots (name, folder, autostart, created_ms) VALUES ('exa', '/bots/exa', 0, 1765000000000);
    CREATE TABLE parked (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, cwd TEXT NOT NULL,
      labels TEXT NOT NULL, parked_ms INTEGER NOT NULL);
    INSERT INTO parked (id, title, cwd, labels, parked_ms) VALUES (41, 'old', '/x', '[]', 1);
    CREATE TABLE chat_schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO chat_schema_migrations VALUES (${chatVersion}, '2026-12-01T00:00:00Z');
    CREATE TABLE chat_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL);
    INSERT INTO chat_people (id, name, created_at) VALUES ('p_1', 'Stephan', '2026-12-01T00:00:00Z');
    CREATE TABLE chat_bots (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
    INSERT INTO chat_bots VALUES ('b_1', 'exa', '2026-12-01T00:00:00Z');
    CREATE TABLE chat_threads (id TEXT PRIMARY KEY, person_id TEXT NOT NULL, bot_id TEXT NOT NULL,
      kind TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL);
    INSERT INTO chat_threads VALUES ('t_1', 'p_1', 'b_1', 'main', '', '2026-12-01T00:00:00Z');
    CREATE TABLE chat_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL);
  `)
  const insert = db.query(
    "INSERT INTO chat_messages (id, thread_id, role, text, created_at) VALUES (?, 't_1', ?, ?, ?)",
  )
  // More rows than one INSERT takes in parameters.
  db.transaction(() => {
    for (let i = 0; i < 7000; i++)
      insert.run(`m_${i}`, i % 2 ? "bot" : "person", `hello ${i}`, "2026-12-01T00:00:00Z")
  })()
  db.close()
  return path
}

const store = async () => {
  const db = await memoryStore()
  dbs.push(db)
  return db
}

test("every row of lasso.db comes in once, and identities go on from the largest", async () => {
  const db = await store()
  const path = sqliteFile()
  expect(await importSqlite(db, path)).toBe(7007)
  expect(await db.get("SELECT name, folder, autostart, created_ms, position FROM bots")).toEqual({
    name: "exa",
    folder: "/bots/exa",
    autostart: 0,
    created_ms: 1765000000000,
    position: null,
  })
  expect(await db.get("SELECT value FROM kv WHERE key = 'theme'")).toEqual({
    value: '{"name":"dusk"}',
  })
  // A NUL, which Postgres text cannot hold: the marker it was is the one now.
  expect(await db.get("SELECT value FROM kv WHERE key = 'claude_theme_before'")).toEqual({
    value: "lasso:absent",
  })
  expect(await db.get("SELECT COUNT(*) AS n, MAX(seq) AS top FROM chat_messages")).toEqual({
    n: 7000,
    top: 7000,
  })
  // New rows take the next id, not one already used.
  expect(
    await db.get(
      "INSERT INTO parked (title, cwd, labels, parked_ms) VALUES ('new', '/y', '[]', 2) RETURNING id",
    ),
  ).toEqual({ id: 42 })
  expect(await db.get(`SELECT 1 AS done FROM kv WHERE key = ?`, IMPORTED)).toEqual({ done: 1 })
  // Again: nothing more.
  expect(await importSqlite(db, path)).toBe(0)
  expect(await db.get("SELECT COUNT(*) AS n FROM chat_messages")).toEqual({ n: 7000 })
})

test("a lasso.db from before 9.42 is refused, and nothing comes in", async () => {
  const db = await store()
  await expect(importSqlite(db, sqliteFile(8))).rejects.toThrow("run throne 9.42 on it once")
  expect(await db.get("SELECT COUNT(*) AS n FROM bots")).toEqual({ n: 0 })
})

test("a lasso.db written to after the copy is refused, and the copy is left as it was", async () => {
  const db = await store()
  const path = sqliteFile()
  await importSqlite(db, path)
  expect(await db.get("SELECT 1 AS n FROM kv WHERE key = ?", IMPORTED_STAMP)).toEqual({ n: 1 })
  // A throne from before runs on lasso.db again and writes to it.
  const sqlite = new Database(path)
  sqlite.exec(
    "INSERT INTO bots (name, folder, autostart, created_ms) VALUES ('late', '/bots/late', 0, 2)",
  )
  sqlite.close()
  const later = new Date(Date.now() + 60_000)
  utimesSync(path, later, later)
  await expect(importSqlite(db, path)).rejects.toThrow("changed after it was copied")
  expect(await db.get("SELECT COUNT(*) AS n FROM bots")).toEqual({ n: 1 })
})

test("a lasso.db only looked at after the copy still starts", async () => {
  const db = await store()
  const path = sqliteFile()
  await importSqlite(db, path)
  // `sqlite3 lasso.db .tables`: opened for writing, read, closed.
  const sqlite = new Database(path)
  sqlite.query("SELECT name FROM sqlite_master").all()
  sqlite.close()
  const later = new Date(Date.now() + 60_000)
  utimesSync(path, later, later)
  expect(await importSqlite(db, path)).toBe(0)
  // And again, now that the new times are recorded.
  expect(await importSqlite(db, path)).toBe(0)
})

test("incompatible page tables are skipped alongside unknown tables", async () => {
  const db = await store()
  const path = sqliteFile()
  const legacy = new Database(path)
  for (const table of [
    "page_events",
    "page_event_sequence",
    "page_event_notices",
    "page_state",
    "page_state_revisions",
    "unknown_table",
  ]) {
    legacy.exec(
      `CREATE TABLE ${table} (page TEXT, seq INTEGER); INSERT INTO ${table} VALUES ('old',1)`,
    )
  }
  legacy.exec(`INSERT INTO kv VALUES ('ui_state','{"draft":"unsent","folded":{}}')`)
  legacy.close()
  expect(await importSqlite(db, path)).toBe(7008)
  expect(await db.get("SELECT value FROM kv WHERE key='ui_state'")).toEqual({
    value: '{"draft":"unsent","folded":{}}',
  })
  expect(await db.all("SELECT * FROM page_events")).toEqual([])
  expect(await db.all("SELECT * FROM page_state")).toEqual([])
  expect(await db.all("SELECT * FROM page_event_sequence")).toEqual([{ id: 1, seq: 0 }])
})
