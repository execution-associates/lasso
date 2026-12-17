// Lasso's own state: one Postgres database, on the Postgres server at
// LASSO_DATABASE_URL. The lasso that runs the loops holds its owner's lock; a
// lasso beside it (a dev server, LASSO_RUNNER=0) and the `lasso-chat` CLI
// connect to the same URL. Chat's tables are in the same database, named
// chat_…, with migrations of their own (chat.ts).
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { migrateChat } from "@lasso/chat-server/db"
import { connectDb, type Db, memoryDb, ownUrlDb } from "@lasso/chat-server/pg"
import { migrateLasso } from "./schema.ts"
import { importSqlite } from "./sqlite-import.ts"

/** What lasso keeps in its state folder, whichever database it is on: what says a folder is lasso's. */
const STATE_MARKERS = ["lasso.db", "pg", "bot-keys", "attachments", "alert-secrets.key"] as const

/**
 * Where lasso keeps its state: `LASSO_STATE_DIR`, else `~/.lasso/state`. An
 * install whose state is still in `~/.lasso/next` (it holds lasso's files and
 * `~/.lasso/state` does not) keeps running on it, untouched.
 */
export const stateDir = (home: string = homedir()): string => {
  if (process.env.LASSO_STATE_DIR) return process.env.LASSO_STATE_DIR
  const dir = join(home, ".lasso", "state")
  const earlier = join(home, ".lasso", "next")
  const holds = (d: string) => STATE_MARKERS.some((name) => existsSync(join(d, name)))
  return !holds(dir) && holds(earlier) ? earlier : dir
}

/**
 * The Postgres server lasso keeps its database on: `LASSO_DATABASE_URL`. A
 * password is best kept out of it, in `~/.pgpass`, which lasso reads (pg.ts).
 */
export const databaseUrl = (): string | undefined =>
  process.env.LASSO_DATABASE_URL?.trim() || undefined

/** Applies lasso's and chat's migrations. */
export async function migrateAll(db: Db): Promise<void> {
  // Plan attaches a trigger to chat_asks once both ask tables exist.
  await migrateChat(db)
  await migrateLasso(db)
}

/**
 * The database. `owner` (the lasso that runs the loops) opens the Postgres
 * server at `url` and takes the owner's lock, brings the schema up to date
 * and brings in a `lasso.db` from before (sqlite-import.ts). Any other lasso
 * connects to the same URL.
 */
export async function openStore(
  options: { state?: string; owner?: boolean; url?: string; lost?: (why: string) => void } = {},
): Promise<Db> {
  const state = options.state ?? stateDir()
  const url = "url" in options ? options.url : databaseUrl()
  if (!url) {
    throw new Error(
      "LASSO_DATABASE_URL is not set: lasso keeps its database in a Postgres server (its password in ~/.pgpass)",
    )
  }
  if (options.owner === false) return connectDb(url)
  // Lasso 10.0 to 10.0.2 could keep the database in PGlite here, which this
  // lasso does not read: starting on the server beside it would look like
  // losing everything.
  if (existsSync(join(state, "pg"))) {
    throw new Error(
      `${join(state, "pg")} holds a PGlite database from lasso 10.0, which this lasso does not read. Move that folder aside to start on the Postgres server.`,
    )
  }
  const db = await ownUrlDb(url, options.lost ?? (() => {}))
  try {
    await migrateAll(db)
    const sqlite = join(state, "lasso.db")
    if (existsSync(sqlite)) await importSqlite(db, sqlite)
  } catch (error) {
    await db.close()
    throw error
  }
  return db
}

/** A database with lasso's and chat's schema, for tests (on LASSO_TEST_DATABASE_URL). */
export const memoryStore = (): Promise<Db> => memoryDb(migrateAll)
