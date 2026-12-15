// Lasso's own state: one Postgres database, PGlite in `pg/` under the state
// folder, which the lasso that runs the loops owns and serves on a socket in
// `pg-socket/`. A lasso beside it (a dev server, LASSO_RUNNER=0) and the
// `lasso-chat` CLI connect to that socket. Chat's tables are in the same
// database, named chat_…, with migrations of their own (chat.ts).
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { migrateChat } from "@lasso/chat-server/db"
import { connectDb, type Db, memoryDb, type Owned, ownDb } from "@lasso/chat-server/pg"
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

/** The folder of the socket the owner serves the database on. */
export const socketFolder = (state: string = stateDir()): string => join(state, "pg-socket")

let owned: Owned | undefined
let backups: string | undefined

/** In the lasso that owns the database: a copy in `<state>/backups` once a day (backups.ts). */
export const backUpDatabase = (now?: number): Promise<string | undefined> =>
  owned && backups ? backUp(owned.pglite, backups, 7, now) : Promise.resolve(undefined)

/** Applies lasso's and chat's migrations. */
export async function migrateAll(db: Db): Promise<void> {
  await migrateLasso(db)
  await migrateChat(db)
}

/**
 * The database. `owner` (the lasso that runs the loops) opens PGlite, brings
 * the schema up to date, brings in a `lasso.db` from before (sqlite-import.ts)
 * and serves it; any other lasso connects to the owner's socket.
 */
export async function openStore(options: { state?: string; owner?: boolean } = {}): Promise<Db> {
  const state = options.state ?? stateDir()
  if (options.owner === false) return connectDb(socketFolder(state))
  owned = await ownDb({ dataDir: join(state, "pg"), socketFolder: socketFolder(state) })
  backups = join(state, "backups")
  const { db } = owned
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
