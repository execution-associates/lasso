// Lasso's own state: one Postgres database. That is the Postgres server at
// LASSO_DATABASE_URL when it is set; else PGlite in `pg/` under the state
// folder, which the lasso that runs the loops owns and serves on a socket in
// `pg-socket/`. A lasso beside it (a dev server, LASSO_RUNNER=0) and the
// `lasso-chat` CLI connect to the same URL, or to that socket. Chat's tables
// are in the same database, named chat_…, with migrations of their own
// (chat.ts).
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { migrateChat } from "@lasso/chat-server/db"
import { connectDb, type Db, memoryDb, type Owned, ownDb, ownUrlDb } from "@lasso/chat-server/pg"
import { backUp } from "./backups.ts"
import { migrateLasso } from "./schema.ts"
import { importSqlite } from "./sqlite-import.ts"

/**
 * Where lasso keeps its state: `LASSO_STATE_DIR`, else `~/.lasso/state`. An
 * install whose state is still in `~/.lasso/next` (it holds a database and
 * `~/.lasso/state` does not) keeps running on it, untouched.
 */
export const stateDir = (home: string = homedir()): string => {
  if (process.env.LASSO_STATE_DIR) return process.env.LASSO_STATE_DIR
  const dir = join(home, ".lasso", "state")
  const earlier = join(home, ".lasso", "next")
  const holds = (d: string) => existsSync(join(d, "pg")) || existsSync(join(d, "lasso.db"))
  return !holds(dir) && holds(earlier) ? earlier : dir
}

/**
 * The Postgres server lasso keeps its database on: `LASSO_DATABASE_URL`. A
 * password is best kept out of it, in `~/.pgpass`, which node-postgres reads.
 * Unset: PGlite in the state folder.
 */
export const databaseUrl = (): string | undefined =>
  process.env.LASSO_DATABASE_URL?.trim() || undefined

/** The folder of the socket the owner serves the database on. */
export const socketFolder = (state: string = stateDir()): string => join(state, "pg-socket")

let owned: Owned | undefined
let backups: string | undefined

/**
 * In the lasso that owns a PGlite database: a copy in `<state>/backups` once
 * a day (backups.ts). A Postgres server's backups are the server's own.
 */
export const backUpDatabase = (now?: number): Promise<string | undefined> =>
  owned && backups ? backUp(owned.pglite, backups, 7, now) : Promise.resolve(undefined)

/** Applies lasso's and chat's migrations. */
export async function migrateAll(db: Db): Promise<void> {
  await migrateLasso(db)
  await migrateChat(db)
}

/**
 * The database. `owner` (the lasso that runs the loops) opens it (PGlite, or
 * the Postgres server at `url`, where it takes the owner's lock), brings the
 * schema up to date and brings in a `lasso.db` from before
 * (sqlite-import.ts); on PGlite it serves it. Any other lasso connects to the
 * same URL, or to the owner's socket.
 */
export async function openStore(
  options: { state?: string; owner?: boolean; url?: string; lost?: (why: string) => void } = {},
): Promise<Db> {
  const state = options.state ?? stateDir()
  const url = "url" in options ? options.url : databaseUrl()
  if (options.owner === false) return connectDb(url ?? socketFolder(state))
  let db: Db
  if (url) {
    // Nothing moves a PGlite database to a server: starting on an empty one
    // beside it would look like losing everything.
    if (existsSync(join(state, "pg"))) {
      throw new Error(
        `LASSO_DATABASE_URL is set, but lasso's database is the PGlite one in ${join(state, "pg")}, which is not copied to Postgres. Unset LASSO_DATABASE_URL to keep it, or move that folder aside to start on Postgres.`,
      )
    }
    db = await ownUrlDb(url, options.lost ?? (() => {}))
  } else {
    owned = await ownDb({ dataDir: join(state, "pg"), socketFolder: socketFolder(state) })
    backups = join(state, "backups")
    db = owned.db
  }
  try {
    await migrateAll(db)
    const sqlite = join(state, "lasso.db")
    if (existsSync(sqlite)) await importSqlite(db, sqlite)
  } catch (error) {
    await db.close()
    owned = undefined
    throw error
  }
  return db
}

/** A database in memory with lasso's and chat's schema, for tests. */
export const memoryStore = (): Promise<Db> => memoryDb(migrateAll)
