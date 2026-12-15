import { createAdmin } from "./admin.ts"
import { type App, type AppOptions, createApp } from "./app.ts"
import { migrateChat } from "./db.ts"
import { type Db, ownDb } from "./pg.ts"
import { Notifier, type PushOptions } from "./push.ts"
import { Runner } from "./runner.ts"
import { Store, type StoreOptions } from "./store.ts"

export interface ServeOptions extends StoreOptions, AppOptions, PushOptions {
  /**
   * The database, which stays its holder's: `stop` leaves it open. Without
   * one, PGlite is opened in `pg` and served on its socket, and `stop` closes
   * it. Either way chat's tables are brought up to date at start.
   */
  db?: Db
  pg?: { dataDir: string; socketFolder: string }
  /** 0 picks a free port. */
  port?: number
  /** A loopback address. Anything else is refused. */
  hostname?: string
  /**
   * How often the runner looks for due jobs, expired asks and held pushes
   * (5 s). 0 starts no timer: `runner.tick()` is then called by hand.
   */
  runnerTickMs?: number
  /**
   * The Admin API's own loopback port. Unset, there is no Admin API; 0 picks
   * a free port. It is never the port people and bots use.
   */
  adminPort?: number
  /** Finished records older than this are pruned (30 days). 0 keeps everything. */
  retentionMs?: number
}

export interface Running {
  url: string
  port: number
  /** The Admin API's address, when it was asked for. */
  adminUrl?: string
  store: Store
  app: App
  notifier: Notifier
  runner: Runner
  stop(): Promise<void>
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"])

/** Starts Chat on loopback. It listens nowhere else. */
export async function serve(options: ServeOptions): Promise<Running> {
  const hostname = options.hostname ?? "127.0.0.1"
  if (!LOOPBACK.has(hostname)) {
    throw new Error(
      `chat listens on loopback only, not ${hostname}: put a tunnel or a reverse proxy in front of it`,
    )
  }
  if (!options.db && !options.pg) throw new Error("chat needs a database: db, or pg to open one")
  const db = options.db ?? (await ownDb(options.pg as { dataDir: string; socketFolder: string })).db
  const close = options.db ? async () => {} : () => db.close()
  await migrateChat(db)
  const store = new Store(db, options)
  const notifier = new Notifier(store, options)
  const app = createApp(store, notifier, options)
  const runner = new Runner(
    store,
    notifier,
    options.runnerTickMs ?? 5000,
    options.retentionMs ?? 30 * 24 * 60 * 60 * 1000,
  )
  const server = Bun.serve({
    hostname,
    port: options.port ?? 8787,
    // The largest body is an attachment; nothing bigger is read off the socket.
    maxRequestBodySize: store.files.maxBytes + 64 * 1024,
    // Streams and long-polls outlive any idle timeout.
    idleTimeout: 0,
    fetch: (req) => app.fetch(req),
  })
  const port = server.port as number
  const at = (p: number) => `http://${hostname === "::1" ? "[::1]" : hostname}:${p}`
  let adminServer: ReturnType<typeof Bun.serve> | undefined
  if (options.adminPort !== undefined) {
    if (options.adminPort !== 0 && options.adminPort === port) {
      void server.stop(true)
      await close()
      throw new Error("the Admin API needs a port of its own, not the one people and bots use")
    }
    const admin = createAdmin(store)
    adminServer = Bun.serve({
      hostname,
      port: options.adminPort,
      maxRequestBodySize: 64 * 1024,
      fetch: (req) => admin.fetch(req),
    })
  }
  runner.start()
  return {
    url: at(port),
    port,
    ...(adminServer ? { adminUrl: at(adminServer.port as number) } : {}),
    store,
    app,
    notifier,
    runner,
    async stop() {
      await runner.stop()
      app.close()
      await adminServer?.stop(true)
      await server.stop(true)
      await close()
    },
  }
}
