// Throne's front door in Cloudflare Access: each bot's application at
// `<hostname>/b/<bot>`, with one policy admitting the bot's people and the
// admins, made and kept in step through the Cloudflare API with throne's own
// token (`THRONE_CLOUDFLARE_API_TOKEN`, an account token limited to Access
// apps and policies, for `THRONE_CLOUDFLARE_ACCOUNT_ID`). Without a token
// throne says so and changes nothing there. The token is sent to
// api.cloudflare.com only and never logged.
//
// The admins (who reach everything) are `THRONE_ACCESS_EMAILS` plus those
// added here; an admin from the environment is removed only there. A bot's
// people are throne's list (`bot_people`); Cloudflare's copy is compared with
// it and reported as drift until it is fixed.
import type { Db } from "@throne/chat-server/pg"

const api = "https://api.cloudflare.com/client/v4"

export interface CloudflareSettings {
  readonly token: string | undefined
  readonly account: string | undefined
  /** The public hostname bots are served under: `<hostname>/b/<bot>/`. */
  readonly hostname: string
  /** Admins from the environment. */
  readonly envAdmins: ReadonlyArray<string>
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export class AccessError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export interface AccessApp {
  readonly name: string
  readonly app: string
  readonly drifted: boolean
  readonly clients: number
}

export interface AccessState {
  readonly team: string
  readonly account: string
  readonly connected: boolean
  readonly hostname: string
  readonly admins: ReadonlyArray<string>
  readonly sessionHours: number
  readonly bots: ReadonlyArray<AccessApp>
  /** Why it is not connected, when it is not. */
  readonly reason?: string
}

/** What connecting throne's own Access application found or made. */
export interface FrontDoor {
  readonly team: string
  readonly aud: string
  readonly app: string
  /** Whether throne made it (and so keeps its policy in step with the admins). */
  readonly made: boolean
}

export interface Person {
  readonly email: string
  readonly invited_at: string
}

interface CfApp {
  readonly id: string
  readonly name?: string
  readonly domain?: string
  readonly aud?: string
  readonly session_duration?: string
}

interface CfPolicy {
  readonly id: string
  readonly name?: string
  readonly decision?: string
  readonly include?: ReadonlyArray<{ email?: { email?: string } }>
}

const emailPattern = /^[^\s@<>"'`\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/

export const cleanEmail = (email: string): string => {
  const clean = email.trim().toLowerCase()
  if (!emailPattern.test(clean)) throw new AccessError(`${email} is not an email address`)
  return clean
}

/** The hostname throne is reached at: `THRONE_PUBLIC_HOSTNAME`, else the first of `THRONE_HOSTNAMES`. */
export function publicHostname(env: Record<string, string | undefined>): string {
  const named = (env.THRONE_PUBLIC_HOSTNAME ?? env.THRONE_HOSTNAMES?.split(",")[0] ?? "")
    .trim()
    .toLowerCase()
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(named)
    ? named
    : ""
}

const botName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export class Access {
  private team = ""
  private reason: string | undefined
  private checked = false
  /** `kv`'s access_admins as read by `open`: the admins are checked on every request. */
  private addedAdmins: string | undefined

  /** An Access whose admins are read: what every request checks. */
  static async open(
    db: Db,
    settings: CloudflareSettings,
    bots: () => ReadonlyArray<string>,
  ): Promise<Access> {
    const access = new Access(db, settings, bots)
    access.addedAdmins = await access.kv("access_admins")
    return access
  }

  /** Has the environment's admins only until opened (`open`). */
  constructor(
    private readonly db: Db,
    private readonly settings: CloudflareSettings,
    /** The bots throne has, by name. */
    private readonly bots: () => ReadonlyArray<string>,
  ) {}

  // ---- throne's own state --------------------------------------------------

  private async kv(key: string): Promise<string | undefined> {
    return (await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key))?.value
  }

  private async putKv(key: string, value: string): Promise<void> {
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    )
  }

  private added(strict = false): Array<string> {
    try {
      const parsed: unknown = JSON.parse(this.addedAdmins ?? "[]")
      if (strict && (!Array.isArray(parsed) || parsed.some((one) => typeof one !== "string")))
        throw new Error("Invalid admin list")
      return Array.isArray(parsed)
        ? parsed.filter((one): one is string => typeof one === "string")
        : []
    } catch (error) {
      if (strict) throw error
      return []
    }
  }

  /** Everyone who reaches everything: the environment's admins, then those added. */
  admins(strict = false): ReadonlyArray<string> {
    return [
      ...new Set([
        ...this.settings.envAdmins.map((one) => one.toLowerCase()),
        ...this.added(strict),
      ]),
    ]
  }

  async sessionHours(): Promise<number> {
    // Two weeks unless set: a bot's people sign in rarely, on a phone.
    const hours = Number((await this.kv("access_session_hours")) ?? 336)
    return Number.isFinite(hours) && hours > 0 ? hours : 336
  }

  people(bot: string): Promise<ReadonlyArray<Person>> {
    return this.db.all<Person>(
      `SELECT email, invited_at FROM bot_people WHERE bot = ? ORDER BY invited_at, email COLLATE "C"`,
      bot,
    )
  }

  private domainOf(bot: string): string {
    return `${this.settings.hostname}/b/${bot}`
  }

  /** Where a bot's people open it. */
  urlOf(bot: string): string {
    return this.settings.hostname ? `https://${this.domainOf(bot)}/` : ""
  }

  // ---- Cloudflare -----------------------------------------------------------

  get configured(): boolean {
    return Boolean(this.settings.token && this.settings.account)
  }

  private async cf<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.configured) {
      throw new AccessError(
        "throne has no Cloudflare API token: set THRONE_CLOUDFLARE_API_TOKEN and THRONE_CLOUDFLARE_ACCOUNT_ID",
        409,
      )
    }
    let answer: Response
    try {
      answer = await (this.settings.fetch ?? fetch)(
        `${api}/accounts/${encodeURIComponent(this.settings.account ?? "")}${path}`,
        {
          method,
          headers: {
            authorization: `Bearer ${this.settings.token}`,
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        },
      )
    } catch {
      throw new AccessError("Cloudflare did not answer", 502)
    }
    const parsed = (await answer.json().catch(() => ({}))) as {
      success?: boolean
      result?: T
      errors?: ReadonlyArray<{ message?: string }>
    }
    if (!answer.ok || parsed.success === false) {
      const why = parsed.errors
        ?.map((one) => one.message)
        .filter(Boolean)
        .join("; ")
      throw new AccessError(`Cloudflare refused: ${why || `HTTP ${answer.status}`}`, 502)
    }
    return parsed.result as T
  }

  /** Checks the token again: it can read the account's Access organization and apps. */
  async reconnect(): Promise<AccessState> {
    this.checked = true
    this.team = ""
    this.reason = undefined
    if (!this.configured) {
      this.reason = "no API token"
      return this.state()
    }
    try {
      const org = await this.cf<{ auth_domain?: string }>("GET", "/access/organizations")
      this.team = org?.auth_domain ?? ""
      await this.cf("GET", "/access/apps?per_page=1")
    } catch (error) {
      this.team = ""
      this.reason = error instanceof Error ? error.message : "could not reach Cloudflare"
    }
    return this.state()
  }

  private get connected(): boolean {
    return this.configured && this.reason === undefined && this.team !== ""
  }

  private async apps(): Promise<Map<string, CfApp>> {
    const out = new Map<string, CfApp>()
    for (let page = 1; page <= 20; page++) {
      const list = await this.cf<ReadonlyArray<CfApp>>(
        "GET",
        `/access/apps?per_page=100&page=${page}`,
      )
      for (const app of list ?? []) if (app.domain) out.set(app.domain.toLowerCase(), app)
      if (!list || list.length < 100) break
    }
    return out
  }

  /** The emails a bot's application admits: its people and the admins. */
  private async wanted(bot: string): Promise<ReadonlyArray<string>> {
    return [
      ...new Set([...(await this.people(bot)).map((one) => one.email), ...this.admins()]),
    ].toSorted()
  }

  private async drifted(bot: string, app: CfApp | undefined): Promise<boolean> {
    if (!app) return true
    if (app.session_duration !== `${await this.sessionHours()}h`) return true
    const policies = await this.cf<ReadonlyArray<CfPolicy>>(
      "GET",
      `/access/apps/${app.id}/policies`,
    )
    if (!policies || policies.length !== 1) return true
    const policy = policies[0] as CfPolicy
    const has = (policy.include ?? [])
      .map((rule) => rule.email?.email?.toLowerCase())
      .filter((one): one is string => one !== undefined)
      .toSorted()
    return (
      policy.decision !== "allow" || JSON.stringify(has) !== JSON.stringify(await this.wanted(bot))
    )
  }

  async state(): Promise<AccessState> {
    if (!this.checked) return this.reconnect()
    const names = this.bots().filter((one) => botName.test(one))
    let apps = new Map<string, CfApp>()
    let reason = this.reason
    if (this.connected && this.settings.hostname) {
      apps = await this.apps().catch((error: unknown) => {
        reason = error instanceof Error ? error.message : "could not list Access applications"
        return new Map<string, CfApp>()
      })
    }
    const live = this.connected && reason === undefined && this.settings.hostname !== ""
    const bots: Array<AccessApp> = []
    for (const name of names) {
      const app = apps.get(this.domainOf(name).toLowerCase())
      bots.push({
        name,
        app: app?.name ?? "",
        drifted: live ? await this.drifted(name, app).catch(() => true) : false,
        clients: (await this.people(name)).length,
      })
    }
    return {
      team: this.team,
      account: this.settings.account ?? "",
      connected: live,
      hostname: this.settings.hostname,
      admins: this.admins(),
      sessionHours: await this.sessionHours(),
      bots,
      ...(live
        ? {}
        : {
            reason:
              reason ??
              (this.settings.hostname
                ? "not connected"
                : "no public hostname: set THRONE_PUBLIC_HOSTNAME"),
          }),
    }
  }

  /** Makes a bot's application, or sets it back in step: its domain, session and one policy. */
  async fix(bot: string): Promise<{ app: string; drifted: boolean }> {
    if (!botName.test(bot) || !this.bots().includes(bot)) throw new AccessError("no such bot", 404)
    if (!this.settings.hostname) {
      throw new AccessError("throne has no public hostname: set THRONE_PUBLIC_HOSTNAME", 409)
    }
    if (!this.configured) {
      throw new AccessError(
        "throne has no Cloudflare API token: set THRONE_CLOUDFLARE_API_TOKEN and THRONE_CLOUDFLARE_ACCOUNT_ID",
        409,
      )
    }
    const domain = this.domainOf(bot)
    const body = {
      name: `throne · ${bot}`,
      domain,
      type: "self_hosted",
      session_duration: `${await this.sessionHours()}h`,
      app_launcher_visible: false,
    }
    const found = (await this.apps()).get(domain.toLowerCase())
    const app = found
      ? await this.cf<CfApp>("PUT", `/access/apps/${found.id}`, body)
      : await this.cf<CfApp>("POST", "/access/apps", body)
    const policy = {
      name: "throne: the bot's people and the admins",
      decision: "allow",
      include: (await this.wanted(bot)).map((email) => ({ email: { email } })),
      precedence: 1,
    }
    const policies = await this.cf<ReadonlyArray<CfPolicy>>(
      "GET",
      `/access/apps/${app.id}/policies`,
    )
    const [first, ...rest] = policies ?? []
    if (first) await this.cf("PUT", `/access/apps/${app.id}/policies/${first.id}`, policy)
    else await this.cf("POST", `/access/apps/${app.id}/policies`, policy)
    // One policy only: whatever else admits someone was not throne's to keep.
    for (const extra of rest) await this.cf("DELETE", `/access/apps/${app.id}/policies/${extra.id}`)
    if (app.aud) await this.putKv(`access_aud:${bot}`, app.aud)
    return { app: app.name ?? body.name, drifted: false }
  }

  // ---- throne's own application -------------------------------------------

  /**
   * Throne's own Access application, at the public hostname itself: found and
   * adopted when one is there, made otherwise. One throne made is throne's to keep
   * in step (its one policy admits the admins); an adopted one's policies are
   * the person's, never changed here. Answers what Settings needs to verify
   * its assertions: the team and the application's audience.
   */
  async connectFrontDoor(): Promise<FrontDoor> {
    const hostname = this.settings.hostname
    if (!hostname) {
      throw new AccessError("throne has no public hostname: set the Public host name first", 409)
    }
    if (!this.configured) {
      throw new AccessError(
        "throne has no Cloudflare API token: set the Cloudflare API token and account first",
        409,
      )
    }
    const admins = this.admins()
    if (admins.length === 0) {
      throw new AccessError("throne has no admins: set the Admins first", 409)
    }
    const org = await this.cf<{ auth_domain?: string }>("GET", "/access/organizations")
    const team = (org?.auth_domain ?? "").replace(/\.cloudflareaccess\.com$/i, "")
    if (!team) throw new AccessError("Cloudflare named no Access team for this account", 502)
    const found = (await this.apps()).get(hostname.toLowerCase())
    let app: CfApp
    let made: boolean
    if (found) {
      app = found
      made = (await this.kv("access_front_app")) === found.id
    } else {
      app = await this.cf<CfApp>("POST", "/access/apps", {
        name: "throne",
        domain: hostname,
        type: "self_hosted",
        session_duration: "24h",
        app_launcher_visible: false,
      })
      await this.putKv("access_front_app", app.id)
      made = true
    }
    if (made) await this.fixFrontDoorPolicy(app.id)
    if (!app.aud) throw new AccessError("Cloudflare gave the application no audience tag", 502)
    this.checked = false
    return { team, aud: app.aud, app: app.name ?? "throne", made }
  }

  /** The one policy of the application throne made: allow the admins. */
  private async fixFrontDoorPolicy(id: string): Promise<void> {
    const policy = {
      name: "throne: the admins",
      decision: "allow",
      include: this.admins().map((email) => ({ email: { email } })),
      precedence: 1,
    }
    const policies = await this.cf<ReadonlyArray<CfPolicy>>("GET", `/access/apps/${id}/policies`)
    const [first, ...rest] = policies ?? []
    if (first) await this.cf("PUT", `/access/apps/${id}/policies/${first.id}`, policy)
    else await this.cf("POST", `/access/apps/${id}/policies`, policy)
    for (const extra of rest) await this.cf("DELETE", `/access/apps/${id}/policies/${extra.id}`)
  }

  /**
   * After the admins change: the application throne made, and every bot's,
   * admit the new list. Nothing happens without a token or an application.
   */
  async adminsChanged(): Promise<void> {
    if (!this.configured || this.admins().length === 0) return
    const id = await this.kv("access_front_app")
    if (id) await this.fixFrontDoorPolicy(id).catch(() => undefined)
    await this.fixAll().catch(() => undefined)
  }

  /** Sets every bot's application back in step, after a change that reaches them all. */
  private async fixAll(): Promise<void> {
    if (!this.checked) await this.reconnect()
    if (!this.connected || !this.settings.hostname) return
    for (const bot of this.bots().filter((one) => botName.test(one))) {
      await this.fix(bot).catch(() => undefined)
    }
  }

  async setSessionHours(hours: number): Promise<number> {
    if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 30) {
      throw new AccessError("a session is 1 to 720 hours")
    }
    await this.putKv("access_session_hours", String(hours))
    await this.fixAll()
    return hours
  }

  async invite(bot: string, email: string): Promise<ReadonlyArray<Person>> {
    if (!this.bots().includes(bot)) throw new AccessError("no such bot", 404)
    const clean = cleanEmail(email)
    if (!this.connected) await this.reconnect()
    if (!this.connected)
      throw new AccessError(
        this.reason ? `not connected to Cloudflare: ${this.reason}` : "not connected to Cloudflare",
        409,
      )
    await this.db.run(
      "INSERT INTO bot_people (bot, email, invited_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      bot,
      clean,
      new Date((this.settings.now ?? Date.now)()).toISOString(),
    )
    await this.fix(bot)
    return this.people(bot)
  }

  async uninvite(bot: string, email: string): Promise<ReadonlyArray<Person>> {
    if (!this.bots().includes(bot)) throw new AccessError("no such bot", 404)
    const clean = email.trim().toLowerCase()
    if (!this.connected) await this.reconnect()
    if (!this.connected) throw new AccessError("not connected to Cloudflare", 409)
    const removed = await this.db.run(
      "DELETE FROM bot_people WHERE bot = ? AND email = ?",
      bot,
      clean,
    )
    if (removed.changes === 0) throw new AccessError("no such person", 404)
    await this.fix(bot)
    return this.people(bot)
  }

  async botAccess(bot: string): Promise<{ app: string; drifted: boolean }> {
    const state = await this.state()
    const found = state.bots.find((one) => one.name === bot)
    return { app: found?.app ?? "", drifted: found?.drifted ?? false }
  }
}
