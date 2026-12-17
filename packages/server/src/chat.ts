// Chat, inside lasso: bots' inboxes, people, conversations, asks and jobs, on
// lasso's own database and served by lasso's own listeners. Nothing goes
// over the network between them: lasso's UI reaches chat's People API as
// the administrator, the relay beside each bot reaches the bot API with the
// bot's token, and provisioning calls chat's store directly.
import { userInfo } from "node:os"
import {
  type App,
  type AppOptions,
  createApp,
  type DeviceAuth,
  Notifier,
  type PushOptions,
  Runner,
  Store,
  type StoreOptions,
} from "@lasso/chat-server"
import type { Db } from "@lasso/chat-server/pg"

export interface ChatOptions extends StoreOptions, AppOptions, PushOptions {
  /** lasso's database, with chat's tables brought up to date (openStore). */
  readonly db: Db
  /** Where attachments are kept: `<dataDir>/attachments`. */
  readonly dataDir: string
  /** The person the administrator is, by id or name, when lasso cannot tell. */
  readonly adminPerson?: string | undefined
  /** How often the loops run (5 s); 0 starts no timer. */
  readonly runnerTickMs?: number
  readonly log?: (line: string) => void
}

/** Lasso cannot tell which chat person its administrator is. */
export class AdminUnknown extends Error {}

const ADMIN_PERSON = "lasso_admin_person"
const ADMIN_DEVICE = "lasso_admin_device"

const errorJson = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status })

export class Chat {
  readonly store: Store
  readonly app: App
  readonly notifier: Notifier
  readonly runner: Runner

  constructor(private readonly options: ChatOptions) {
    this.store = new Store(options.db, options)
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

  private async put(key: string, value: string): Promise<void> {
    await this.store.db.run(
      "INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    )
  }

  /**
   * The person lasso's administrator is in chat, recorded once: the one
   * named by `adminPerson`, else the one person who owns bots, else a new
   * person when nobody owns any. One transaction: two callers at once find
   * or make the same one.
   */
  adminPersonId(): Promise<string> {
    const store = this.store
    return store.tx(async () => {
      const overview = await store.overview()
      const recorded = await store.setting(ADMIN_PERSON)
      if (recorded && overview.people.some((p) => p.id === recorded)) return recorded
      let id: string
      const named = this.options.adminPerson
      if (named) {
        const found = overview.people.filter((p) => p.id === named || p.name === named)
        if (found.length !== 1 || !found[0]) {
          throw new AdminUnknown(`no one person in chat is ${named}`)
        }
        id = found[0].id
      } else {
        const owners = [...new Set(overview.grants.filter((g) => g.owner).map((g) => g.person_id))]
        if (owners.length > 1) {
          throw new AdminUnknown(
            "several people own bots in chat; set LASSO_ADMIN_PERSON to the one lasso's administrator is",
          )
        }
        id = owners[0] ?? (await store.addPerson(userInfo().username || "admin")).id
      }
      await this.put(ADMIN_PERSON, id)
      return id
    })
  }

  /** The administrator as a chat caller: their person and lasso's own device for them. */
  admin(): Promise<DeviceAuth> {
    return this.store.tx(async () => {
      const personId = await this.adminPersonId()
      const deviceId = await this.store.setting(ADMIN_DEVICE)
      if (deviceId) {
        const auth = { personId, deviceId }
        if (await this.store.deviceStands(auth)) return auth
      }
      // A device of the administrator's that is lasso: its token is never kept,
      // since lasso never presents one.
      const made = await this.store.addDevice(personId, "lasso")
      await this.put(ADMIN_DEVICE, made.id)
      const auth = { personId, deviceId: made.id }
      if (!(await this.store.deviceStands(auth))) {
        throw new AdminUnknown("the administrator's chat person is disabled")
      }
      return auth
    })
  }

  /** `/api/chat/<rest>`: the People API as the administrator. */
  async serveAdmin(request: Request, rest: string): Promise<Response> {
    let auth: DeviceAuth
    try {
      auth = await this.admin()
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
   * is chat's only for a bot token; every other `/mcp` is lasso's.
   */
  serveBot(request: Request, url: URL): Promise<Response> | undefined {
    const path = url.pathname
    const bot =
      path.startsWith("/relay/") ||
      path.startsWith("/bot/v1/") ||
      path.startsWith("/hooks/jobs/") ||
      // What the bot's other servers push (`/hooks/bots/<bot>`), and a job
      // webhook moved from lasso 8 at its old address (`/hooks/bots/<bot>/<job>`).
      path.startsWith("/hooks/bots/") ||
      (path === "/mcp" && (request.headers.get("authorization") ?? "").startsWith("Bearer pb_"))
    return bot ? this.app.fetch(request) : undefined
  }

  /**
   * A bot's inbox, granted to the administrator as its owner, and the token
   * its relay presents. `keep`, a token the bot already holds, is kept while
   * it is still this bot's; otherwise a new one replaces whatever it had.
   */
  inbox(name: string, keep?: string): Promise<string> {
    const store = this.store
    return store.tx(async () => {
      const owner = await this.adminPersonId()
      let token: string
      if (keep && (await store.authBot(keep))?.botName === name) token = keep
      else {
        const exists = (await store.overview()).bots.some((bot) => bot.name === name)
        token = exists ? (await store.rotateBotToken(name)).token : (await store.addBot(name)).token
      }
      await store.grant(owner, name, true)
      return token
    })
  }

  async close(): Promise<void> {
    await this.runner.stop()
    this.app.close()
  }
}
