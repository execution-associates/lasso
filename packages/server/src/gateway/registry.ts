import type { Db } from "@throne/chat-server/pg"
import type {
  GatewayPrincipal,
  GatewaySettings,
  GatewaySettingsInput,
  GatewayGrant,
  GatewayInput,
  GatewayServer,
  GatewayTarget,
} from "@throne/protocol"
import { ActionError } from "../actions.ts"
import { readSecret, writeSecret } from "../secrets.ts"
import { envName, type StdioOptions } from "./stdio.ts"

export interface GatewayOptions {
  stateDir?: string
  origins: () => string[]
  redirect?: () => string
  allowLocalHttp?: boolean
  codeTimeoutMs?: number
  now?: () => number
  resolve?: (ref: string) => Promise<string>
  syncMs?: number
  ttlMs?: number
  /** Names this throne's state, so a copy of its database never refreshes its OAuth grants. */
  home?: string
  /** What stdio servers need: Settings › Connections › Secrets and herdr-core's machines. */
  stdio?: StdioOptions
}
export type Caller = {
  client?: "Duet"
  user: string
  principal?: string
  access?: boolean
  email?: string
  credential?: string
  signal?: AbortSignal
}
export const owner: Caller = { user: "local-owner" }
export class NeedsAuth extends Error {}
export function secureURL(value: string, allowLocalHttp = false) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.hash) throw new ActionError("invalid gateway URL")
  const local =
    /^(localhost|127(?:\.\d+){3}|\[::1\]|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[\w.-]+\.ts\.net)$/.test(
      url.hostname,
    )
  if (url.protocol !== "https:" && !(allowLocalHttp && local && url.protocol === "http:"))
    throw new ActionError("HTTPS required")
  return url
}
export const metadataPath = "/gw/oauth/client-metadata.json"
export const keyOf = (s: GatewayServer, user: string) =>
  `gateway:${s.id}:credential:${s.mode === "shared" ? "shared" : user}`
export const clientKey = (id: string) => `gateway:${id}:client`

export const validSkillName = (name: string) =>
  [...name].length <= 64 && /^[\p{Ll}\p{Lo}\p{Nd}]+(?:-[\p{Ll}\p{Lo}\p{Nd}]+)*$/u.test(name)
const shared = new Set(["agents", "bots"])
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The gateway's tables as last read: what every request's checks read. */
interface Snapshot {
  readonly settings: ReadonlyMap<string, string>
  readonly servers: ReadonlyArray<GatewayServer>
  readonly grants: ReadonlyArray<GatewayGrant>
  readonly custom: ReadonlyArray<string>
  /** The names of the gateway's secrets that are set; never their values. */
  readonly secrets: ReadonlySet<string>
}
const empty: Snapshot = {
  settings: new Map(),
  servers: [],
  grants: [],
  custom: [],
  secrets: new Set(),
}

/**
 * The gateway's servers, grants and settings. Every MCP request checks them,
 * so they are read from a copy held in memory: `load` reads it, each change
 * here reads it again inside the change's transaction, and the gateway's tick
 * reads it every ten seconds for a change made by another throne on the same
 * database. A secret's value is never held: only whether one is set.
 */
export class Registry {
  private snapshot: Snapshot = empty
  /** Loads begun, and the one whose reading is in memory: an older one never overwrites a newer. */
  private loads = 0
  private applied = 0
  constructor(
    readonly db: Db,
    readonly options: GatewayOptions,
    readonly invalidate: (id: string, key?: string) => void,
  ) {}
  /**
   * Reads the tables into memory, as one snapshot (one transaction), unless a
   * load begun after this one got there first.
   */
  async load(): Promise<void> {
    const mine = ++this.loads
    const read = await this.db.tx(() => this.read())
    if (mine < this.applied) return
    this.applied = mine
    this.snapshot = read
  }
  private async read(): Promise<Snapshot> {
    // One after another: inside a transaction they share its one connection.
    const settings = await this.db.all<{ name: string; value: string }>(
      "SELECT name, value FROM gateway_settings",
    )
    const servers = await this.db.all<{ id: string; config: string }>(
      "SELECT id, config FROM gateway_servers",
    )
    const grants = await this.db.all<GatewayTarget & { tools: string }>(
      "SELECT principal, kind, target, tools FROM gateway_grants",
    )
    const custom = await this.db.all<{ principal: string }>("SELECT principal FROM gateway_custom")
    const secrets = await this.db.all<{ name: string }>(
      "SELECT name FROM secrets WHERE name LIKE 'gateway:%'",
    )
    return {
      settings: new Map(settings.map((r) => [r.name, r.value])),
      servers: servers
        .toSorted((a, b) => byText(a.id, b.id))
        .map((r) => JSON.parse(r.config) as GatewayServer),
      grants: grants
        .map((r) => ({ ...r, tools: JSON.parse(r.tools) as GatewayGrant["tools"] }))
        .toSorted(
          (a, b) =>
            byText(a.principal, b.principal) ||
            byText(a.kind, b.kind) ||
            byText(a.target, b.target),
        ),
      custom: custom.map((r) => r.principal).toSorted(byText),
      secrets: new Set(secrets.map((r) => r.name)),
    }
  }
  /**
   * Runs a change in a transaction that starts from the tables as they are,
   * and leaves the copy in memory as the change left them.
   */
  async change<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const result = await this.db.tx(async () => {
        await this.load()
        return await fn()
      })
      // Read once it is committed, so no load begun before the commit can
      // put the tables as they were back in memory after this one.
      await this.load()
      return result
    } catch (error) {
      await this.load().catch(() => {})
      throw error
    }
  }
  setting<T>(key: string, fallback: T): T {
    const value = this.snapshot.settings.get(key)
    return value === undefined ? fallback : JSON.parse(value)
  }
  storeSetting(key: string, value: unknown): Promise<void> {
    return this.change(async () => {
      await this.db.run(
        "INSERT INTO gateway_settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify(value),
      )
    })
  }
  /** A gateway secret's value, read where it is used. */
  secret(key: string): Promise<string | undefined> {
    return readSecret(this.db, key)
  }
  /** Keeps a gateway secret; "" forgets it. */
  async storeSecret(key: string, value: string): Promise<void> {
    await writeSecret(this.db, key, value)
    // Read again, rather than patched: a load in flight then cannot undo it.
    await this.load()
  }
  settings(): GatewaySettings {
    return this.settingsFrom()
  }
  /** Changes the settings given, keeping the rest. */
  async saveSettings(input: GatewaySettingsInput): Promise<GatewaySettings> {
    const settings = this.settingsFrom(input)
    const { callbackUrl: _, ...kept } = settings
    await this.storeSetting("portal", kept)
    return settings
  }
  private settingsFrom(input?: GatewaySettingsInput): GatewaySettings {
    const current = this.setting<GatewaySettingsInput>("portal", {})
    const agentsDefault = input?.agentsDefault ?? current.agentsDefault ?? "all"
    // A row saved before bots had one default holds the setting under its earlier name.
    const earlier = (current as { privateBotsDefault?: GatewaySettings["botsDefault"] })
      .privateBotsDefault
    const botsDefault = input?.botsDefault ?? current.botsDefault ?? earlier ?? "all"
    const codeMode = input?.codeMode ?? current.codeMode ?? "opt_in"
    let redirectBase = input?.redirectBase?.trim() ?? current.redirectBase ?? ""
    if (redirectBase) {
      const url = secureURL(redirectBase, true)
      if (
        url.search ||
        url.pathname !== "/" ||
        (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
        throw new ActionError("expected an HTTPS or loopback origin")
      redirectBase = url.origin
    }
    const cimd = input?.cimd ?? current.cimd ?? false
    const clientMetadataUrl = input?.clientMetadataUrl?.trim() ?? current.clientMetadataUrl ?? ""
    const settings = {
      agentsDefault,
      botsDefault,
      codeMode,
      redirectBase,
      cimd,
      clientMetadataUrl,
    }
    const callbackUrl = redirectBase
      ? `${redirectBase}/gw/oauth/callback`
      : (this.options.redirect?.() ?? `${this.options.origins()[0]}/gw/oauth/callback`)
    if (input && (clientMetadataUrl || cimd)) {
      const value = clientMetadataUrl || new URL(metadataPath, callbackUrl).href
      const url = secureURL(value, this.options.allowLocalHttp)
      if (url.pathname === "/" || value.includes("#") || url.href !== value || url.search)
        throw new ActionError(
          "Use a canonical HTTPS client metadata URL with a path and no query or fragment.",
        )
    }
    return { ...settings, callbackUrl }
  }
  all(): GatewayServer[] {
    return [...this.snapshot.servers]
  }
  get(id: string) {
    const server = this.snapshot.servers.find((s) => s.id === id)
    if (!server) throw new ActionError("unknown gateway server", 404)
    return server
  }
  private async forget(id: string) {
    // An id is [a-z0-9-]: nothing in it is a LIKE wildcard.
    await this.db.run("DELETE FROM secrets WHERE name LIKE ?", `gateway:${id}:%`)
  }
  upstream(url: string) {
    const dest = secureURL(url, this.options.allowLocalHttp)
    if (
      dest.search ||
      this.options.origins().some((o) => {
        const origin = URL.parse(o)
        if (!origin) return false
        const host = (u: URL) => u.hostname.replace(/\.$/, ""),
          port = (u: URL) => u.port || (u.protocol === "https:" ? "443" : "80")
        const loopback = (u: URL) => /^(localhost|127\..*|\[::1\])$/.test(host(u))
        return loopback(origin)
          ? loopback(dest) && port(origin) === port(dest)
          : host(origin) === host(dest)
      })
    )
      throw new ActionError(
        "use an upstream URL without credentials or query parameters, outside throne",
      )
    return dest
  }
  /** A stdio server's config, checked: a command throne runs, and nothing an HTTP server has. */
  private stdio(input: GatewayInput) {
    const { command, args, env, secrets, cwd, host } = input
    if (!command?.trim()) throw new ActionError("a stdio server needs a command")
    if (input.url) throw new ActionError("a stdio server has no url")
    if (
      input.auth !== "none" ||
      input.mode !== "shared" ||
      input.bearer !== undefined ||
      input.headers !== undefined ||
      input.clientSecret !== undefined ||
      input.clientId ||
      input.authParams ||
      input.scopes
    )
      throw new ActionError(
        "a stdio server takes auth none and mode shared: its credentials go in secrets",
      )
    for (const [name, value] of Object.entries(env ?? {})) {
      if (!envName.test(name)) throw new ActionError(`invalid environment variable name ${name}`)
      if (value.startsWith("op://") || value.startsWith("env:"))
        throw new ActionError(
          `${name}: env holds plain values; name a secret from Settings › Connections › Secrets in secrets instead`,
        )
    }
    for (const name of secrets ?? [])
      if (!envName.test(name)) throw new ActionError(`invalid secret name ${name}`)
    if (cwd && !cwd.startsWith("/")) throw new ActionError("cwd must be an absolute path")
    if (host !== undefined && !/^[\w.-]+$/.test(host)) throw new ActionError("invalid host")
    return {
      transport: "stdio" as const,
      command: command.trim(),
      ...(args?.length ? { args: [...args] } : {}),
      ...(env && Object.keys(env).length ? { env: { ...env } } : {}),
      ...(secrets?.length ? { secrets: [...new Set(secrets)] } : {}),
      ...(cwd ? { cwd } : {}),
      ...(host ? { host } : {}),
    }
  }
  async save(input: GatewayInput, user: string): Promise<GatewayServer> {
    if (input.transport === "stdio") {
      const { id, name, description, enabled } = input
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id) || id === "skills" || !name.trim())
        throw new ActionError("invalid server id or name")
      const config = this.stdio(input)
      const now = Date.now()
      const s = await this.change(async () => {
        const old = this.snapshot.servers.find((one) => one.id === id)
        const s: GatewayServer = {
          id,
          name,
          description,
          url: "",
          enabled,
          auth: "none",
          mode: "shared",
          ...config,
          createdAt: old?.createdAt ?? now,
          updatedAt: now,
        }
        await this.forget(id)
        await this.db.run(
          "INSERT INTO gateway_servers (id, config) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET config = excluded.config",
          id,
          JSON.stringify(s),
        )
        return s
      })
      this.invalidate(id)
      return s
    }
    if (input.command || input.args || input.env || input.secrets || input.cwd || input.host)
      throw new ActionError("command, args, env, secrets, cwd and host are for transport stdio")
    const {
      id,
      name,
      description,
      url,
      enabled,
      auth,
      mode,
      clientId,
      authParams,
      scopes,
      bearer,
      headers,
      clientSecret,
    } = input
    if (id === "skills" || id === "_local" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(id) || !name.trim())
      throw new ActionError("invalid server id or name")
    if (!url) throw new ActionError("an HTTP server needs a url")
    const dest = this.upstream(url)
    if (
      (bearer !== undefined && auth !== "bearer") ||
      (headers !== undefined && auth !== "headers") ||
      (clientSecret !== undefined && (!clientId || auth !== "oauth"))
    )
      throw new ActionError("credential does not match auth kind")
    if (
      headers &&
      Object.keys(headers).some(
        (k) =>
          !/^[-a-zA-Z0-9]+$/.test(k) ||
          /^(host$|connection$|transfer-encoding$|content-|mcp-|accept$)/i.test(k),
      )
    )
      throw new ActionError("invalid credential header")
    if (
      authParams &&
      (auth !== "oauth" ||
        Object.keys(authParams).some(
          (k) =>
            !/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(k) ||
            /^(client_id|client_secret|redirect_uri|response_type|state|resource|scope|code|code_challenge|code_challenge_method|code_verifier|request|request_uri|access_token|refresh_token|client_assertion|password)$/i.test(
              k,
            ),
        ))
    )
      throw new ActionError("Invalid or reserved OAuth authorization parameter")
    const now = Date.now()
    const given = {
      id,
      name,
      description,
      url: dest.href,
      enabled,
      auth,
      mode,
      ...(clientId ? { clientId } : {}),
      ...(authParams ? { authParams } : {}),
      ...(scopes ? { scopes } : {}),
      updatedAt: now,
    }
    const s = await this.change(async () => {
      const old = this.snapshot.servers.find((one) => one.id === id)
      const s: GatewayServer = { ...given, createdAt: old?.createdAt ?? now }
      // Never retarget another person's credentials, even on a change of mode.
      if (
        !old ||
        old.url !== s.url ||
        old.mode !== mode ||
        old.auth !== auth ||
        old.clientId !== s.clientId ||
        clientSecret !== undefined ||
        JSON.stringify(old.scopes) !== JSON.stringify(scopes)
      )
        await this.forget(id)
      if (clientSecret !== undefined) await writeSecret(this.db, clientKey(id), clientSecret)
      if (bearer !== undefined || headers !== undefined)
        await writeSecret(this.db, keyOf(s, user), bearer ?? JSON.stringify(headers))
      await this.db.run(
        "INSERT INTO gateway_servers (id, config) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET config = excluded.config",
        id,
        JSON.stringify(s),
      )
      return s
    })
    this.invalidate(id)
    return s
  }
  async disconnect(s: GatewayServer, user: string): Promise<void> {
    await this.storeSecret(keyOf(s, user), "")
    this.invalidate(s.id, keyOf(s, user))
  }
  async remove(id: string): Promise<void> {
    this.get(id)
    await this.change(async () => {
      await this.forget(id)
      await this.db.run("DELETE FROM gateway_servers WHERE id = ?", id)
      await this.db.run("DELETE FROM gateway_grants WHERE kind = 'server' AND target = ?", id)
    })
    this.invalidate(id)
  }
  grants(): GatewayGrant[] {
    return [...this.snapshot.grants]
  }
  private async putGrant(g: GatewayGrant): Promise<void> {
    await this.db.run(
      "INSERT INTO gateway_grants (principal, kind, target, tools) VALUES (?, ?, ?, ?) ON CONFLICT (principal, kind, target) DO UPDATE SET tools = excluded.tools",
      g.principal,
      g.kind,
      g.target,
      JSON.stringify(g.tools),
    )
  }
  async set(g: GatewayGrant): Promise<GatewayGrant> {
    if (g.kind === "server") this.get(g.target)
    else if (g.tools !== null || !validSkillName(g.target))
      throw new ActionError("expected a skill name and null tools")
    await this.change(async () => {
      if (!shared.has(g.principal)) await this.setPrincipal(g.principal, "custom")
      await this.putGrant(g)
    })
    return g
  }
  async revoke(g: GatewayTarget): Promise<void> {
    await this.change(async () => {
      if (!shared.has(g.principal)) await this.setPrincipal(g.principal, "custom")
      await this.db.run(
        "DELETE FROM gateway_grants WHERE principal = ? AND kind = ? AND target = ?",
        g.principal,
        g.kind,
        g.target,
      )
    })
  }
  /** Local skill names on offer, set by the gateway that scans them. */
  skillNames: () => string[] = () => []
  /**
   * Gives a bot or agent access of its own, starting from what it had, so one
   * grant given or taken away after it does not cost it the rest.
   */
  own(principal: string): Promise<void> {
    return this.change(async () => {
      const was = this.policy(principal)
      await this.setPrincipal(principal, "custom")
      if (was.mode === "custom") return
      await this.seed(principal, was)
    })
  }
  private async seed(principal: string, was: { all: boolean; source: string }) {
    const seed: GatewayGrant[] = was.all
      ? [
          ...this.all()
            .filter((s) => s.enabled)
            .map((s) => ({ principal, kind: "server" as const, target: s.id, tools: null })),
          ...this.skillNames().map((target) => ({
            principal,
            kind: "skill" as const,
            target,
            tools: null,
          })),
        ]
      : this.grants()
          .filter((g) => g.principal === was.source)
          .map((g) => ({ ...g, principal }))
    for (const g of seed) await this.putGrant(g)
  }
  custom() {
    return [...this.snapshot.custom]
  }
  async setPrincipal(
    principal: string,
    mode: GatewayPrincipal["mode"],
  ): Promise<{ principal: string; mode: GatewayPrincipal["mode"] }> {
    if (!/^(agent|bot):\S+$/.test(principal))
      throw new ActionError("expected bot:<name> or agent:<address>")
    await this.change(async () => {
      if (mode === "custom") {
        await this.db.run(
          "INSERT INTO gateway_custom (principal) VALUES (?) ON CONFLICT DO NOTHING",
          principal,
        )
      } else {
        await this.db.run("DELETE FROM gateway_grants WHERE principal = ?", principal)
        await this.db.run("DELETE FROM gateway_custom WHERE principal = ?", principal)
      }
    })
    return { principal, mode }
  }
  policy(principal: string) {
    if (!/^(agents|bots|(?:agent|bot):\S+)$/.test(principal))
      throw new ActionError("expected bot:<name>, agent:<address>, agents or bots")
    const custom = this.snapshot.custom.includes(principal)
    const mode: GatewayPrincipal["mode"] = custom ? "custom" : "default"
    const settings = this.settings()
    // "agents" and "bots" hold what every agent or bot without its own access gets.
    const shared = principal === "bots" || principal.startsWith("bot:") ? "bots" : "agents"
    const everything = (shared === "bots" ? settings.botsDefault : settings.agentsDefault) === "all"
    return { mode, all: !custom && everything, source: custom ? principal : shared }
  }
  permissions({ principal }: Caller, kind: GatewayTarget["kind"] = "server") {
    const policy = principal === undefined ? undefined : this.policy(principal)
    if (!policy || policy.all) return (_id: string, _tool?: string) => true
    const allowed = new Map(
      this.grants()
        .filter((g) => g.principal === policy.source && g.kind === kind)
        .map((g) => [g.target, g.tools === null ? null : new Set(g.tools)]),
    )
    return (id: string, tool?: string) => {
      const tools = allowed.get(id)
      return tools !== undefined && (tool === undefined || tools === null || tools.has(tool))
    }
  }
  allowed(caller: Caller, id: string, tool?: string) {
    return this.permissions(caller)(id, tool)
  }
  flags(s: GatewayServer, user: string) {
    return {
      secretSet: this.snapshot.secrets.has(keyOf(s, user)),
      clientSecretSet: this.snapshot.secrets.has(clientKey(s.id)),
    }
  }
}
