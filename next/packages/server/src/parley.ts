// Parley, inside lasso: bots' inboxes, people, threads, asks and jobs, on
// lasso's own database and served by lasso's own listeners. Nothing goes
// over the network between them: lasso's UI reaches parley's People API as
// the administrator, the relay beside each bot reaches the bot API with the
// bot's token, and provisioning calls parley's store directly.
import type { Database } from "bun:sqlite"
import { userInfo } from "node:os"
import {
  type App,
  type AppOptions,
  createApp,
  type DeviceAuth,
  importDatabase,
  type ImportResult,
  migrate,
  Notifier,
  type PushOptions,
  Runner,
  Store,
  type StoreOptions,
} from "@parley/server"

export interface ParleyOptions extends StoreOptions, AppOptions, PushOptions {
  /** lasso's database; parley's tables are made in it if they are not there. */
  readonly db: Database
  /** Where attachments are kept: `<dataDir>/attachments`. */
  readonly dataDir: string
  /** A standalone parley database to import once, and its data folder. */
  readonly importFrom?: string | undefined
  readonly importData?: string | undefined
  /** The person the administrator is, by id or name, when lasso cannot tell. */
  readonly adminPerson?: string | undefined
  /** How often the loops run (5 s); 0 starts no timer. */
  readonly runnerTickMs?: number
  readonly log?: (line: string) => void
}

/** Lasso cannot tell which parley person its administrator is. */
export class AdminUnknown extends Error {}

const ADMIN_PERSON = "lasso_admin_person"
const ADMIN_DEVICE = "lasso_admin_device"

const errorJson = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status })

export class Parley {
  readonly store: Store
  readonly app: App
  readonly notifier: Notifier
  readonly runner: Runner
  readonly imported: ImportResult | undefined

  constructor(private readonly options: ParleyOptions) {
    const { db } = options
    db.exec("PRAGMA foreign_keys = ON")
    migrate(db)
    if (options.importFrom) {
      this.imported = importDatabase(db, options.importFrom, {
        dataDir: options.dataDir,
        ...(options.importData ? { sourceData: options.importData } : {}),
      })
      const r = this.imported
      options.log?.(
        r.imported
          ? `parley: imported ${options.importFrom}: ${Object.entries(r.rows)
              .map(([table, n]) => `${n} ${table}`)
              .join(", ")}; ${r.files} files${r.missingFiles ? `, ${r.missingFiles} missing` : ""}`
          : `parley: not imported (${r.reason})`,
      )
    }
    this.store = new Store(db, options)
    this.notifier = new Notifier(this.store, options)
    this.app = createApp(this.store, this.notifier, options)
    this.runner = new Runner(
      this.store,
      this.notifier,
      options.runnerTickMs ?? 5000,
      30 * 86_400_000,
    )
    this.runner.start()
  }

  private put(key: string, value: string): void {
    this.store.db
      .query(
        "INSERT INTO parley_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value)
  }

  /**
   * The person lasso's administrator is in parley, recorded once: the one
   * named by `adminPerson`, else the one person who owns bots, else a new
   * person when nobody owns any.
   */
  adminPersonId(): string {
    const store = this.store
    const people = store.overview().people
    const recorded = store.setting(ADMIN_PERSON)
    if (recorded && people.some((p) => p.id === recorded)) return recorded
    let id: string
    const named = this.options.adminPerson
    if (named) {
      const found = people.filter((p) => p.id === named || p.name === named)
      if (found.length !== 1 || !found[0]) {
        throw new AdminUnknown(`no one person in parley is ${named}`)
      }
      id = found[0].id
    } else {
      const owners = [
        ...new Set(
          store
            .overview()
            .grants.filter((g) => g.owner)
            .map((g) => g.person_id),
        ),
      ]
      if (owners.length > 1) {
        throw new AdminUnknown(
          "several people own bots in parley; set LASSO_ADMIN_PERSON to the one lasso's administrator is",
        )
      }
      id = owners[0] ?? store.addPerson(userInfo().username || "admin").id
    }
    this.put(ADMIN_PERSON, id)
    return id
  }

  /** The administrator as a parley caller: their person and lasso's own device for them. */
  admin(): DeviceAuth {
    const personId = this.adminPersonId()
    const deviceId = this.store.setting(ADMIN_DEVICE)
    if (deviceId) {
      const auth = { personId, deviceId }
      if (this.store.deviceStands(auth)) return auth
    }
    // A device of the administrator's that is lasso: its token is never kept,
    // since lasso never presents one.
    const made = this.store.addDevice(personId, "lasso")
    this.put(ADMIN_DEVICE, made.id)
    const auth = { personId, deviceId: made.id }
    if (!this.store.deviceStands(auth)) {
      throw new AdminUnknown("the administrator's parley person is disabled")
    }
    return auth
  }

  /** `/api/parley/<rest>`: the People API as the administrator. */
  async serveAdmin(request: Request, rest: string): Promise<Response> {
    let auth: DeviceAuth
    try {
      auth = this.admin()
    } catch (error) {
      if (error instanceof AdminUnknown) return errorJson(503, "admin_unknown", error.message)
      throw error
    }
    return this.app.person(
      request,
      auth,
      rest.split("/").filter((part) => part !== ""),
    )
  }

  /**
   * What a bot reaches with its own token: the relay's wire, MCP over HTTP,
   * the plain bot API and jobs' webhooks. Undefined for any other path. `/mcp`
   * is parley's only for a bot token; every other `/mcp` is lasso's.
   */
  serveBot(request: Request, url: URL): Promise<Response> | undefined {
    const path = url.pathname
    const bot =
      path.startsWith("/relay/") ||
      path.startsWith("/bot/v1/") ||
      path.startsWith("/hooks/jobs/") ||
      (path === "/mcp" && (request.headers.get("authorization") ?? "").startsWith("Bearer pb_"))
    return bot ? this.app.fetch(request) : undefined
  }

  /**
   * A bot's inbox, granted to the administrator as its owner, and the token
   * its relay presents. `keep`, a token the bot already holds, is kept while
   * it is still this bot's; otherwise a new one replaces whatever it had.
   */
  inbox(name: string, keep?: string): string {
    const store = this.store
    const owner = this.adminPersonId()
    let token: string
    if (keep && store.authBot(keep)?.botName === name) token = keep
    else {
      const exists = store.overview().bots.some((bot) => bot.name === name)
      token = exists ? store.rotateBotToken(name).token : store.addBot(name).token
    }
    store.grant(owner, name, true)
    return token
  }

  close(): void {
    this.runner.stop()
    this.app.close()
  }
}
