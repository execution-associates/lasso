import type { Database } from "bun:sqlite"
import type {
  GatewaySettings,
  GatewaySettingsInput,
  GatewayGrant,
  GatewayInput,
  GatewayServer,
  GatewayTarget,
} from "@lasso/protocol"
import { ActionError } from "../actions.ts"
import { readSecret, writeSecret } from "../secrets.ts"

export interface GatewayOptions {
  stateDir?: string
  origins: () => string[]
  redirect?: () => string
  allowLocalHttp?: boolean
  codeTimeoutMs?: number
  syncMs?: number
  ttlMs?: number
}
export type Caller = { user: string; principal?: string }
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
export const keyOf = (s: GatewayServer, user: string) =>
  `gateway:${s.id}:credential:${s.mode === "shared" ? "shared" : user}`
export const clientKey = (id: string) => `gateway:${id}:client`

export const validSkillName = (name: string) =>
  [...name].length <= 64 && /^[\p{Ll}\p{Lo}\p{Nd}]+(?:-[\p{Ll}\p{Lo}\p{Nd}]+)*$/u.test(name)
export class Registry {
  constructor(
    readonly db: Database,
    readonly options: GatewayOptions,
    readonly invalidate: (id: string, key?: string) => void,
  ) {
    db.run(
      `CREATE TABLE IF NOT EXISTS gateway_settings(name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    )
    db.run(`CREATE TABLE IF NOT EXISTS gateway_servers(id TEXT PRIMARY KEY, config TEXT NOT NULL)`)
    db.run(
      `CREATE TABLE IF NOT EXISTS gateway_grants(principal TEXT,kind TEXT,target TEXT,tools TEXT,PRIMARY KEY(principal,kind,target))`,
    )
  }
  setting<T>(key: string, fallback: T): T {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM gateway_settings WHERE name=?")
      .get(key)
    return row ? JSON.parse(row.value) : fallback
  }
  storeSetting(key: string, value: unknown) {
    this.db
      .query("INSERT OR REPLACE INTO gateway_settings VALUES (?,?)")
      .run(key, JSON.stringify(value))
  }
  settings(input?: GatewaySettingsInput): GatewaySettings {
    const current = this.setting("portal", {
      codeMode: "opt_in",
      redirectBase: "",
    } as Required<GatewaySettingsInput>)
    const codeMode = input?.codeMode ?? current.codeMode
    let redirectBase = input?.redirectBase?.trim() ?? current.redirectBase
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
    if (input) this.storeSetting("portal", { codeMode, redirectBase })
    const callbackUrl = redirectBase
      ? `${redirectBase}/gw/oauth/callback`
      : (this.options.redirect?.() ?? `${this.options.origins()[0]}/gw/oauth/callback`)
    return { codeMode, redirectBase, callbackUrl }
  }
  all(): GatewayServer[] {
    return this.db
      .query<{ config: string }, []>("SELECT config FROM gateway_servers ORDER BY id")
      .all()
      .map((r) => JSON.parse(r.config))
  }
  get(id: string) {
    const server = this.db
      .query<{ config: string }, [string]>("SELECT config FROM gateway_servers WHERE id=?")
      .get(id)
    if (!server) throw new ActionError("unknown gateway server", 404)
    return JSON.parse(server.config) as GatewayServer
  }
  private forget(id: string) {
    this.db.query("DELETE FROM secrets WHERE name GLOB ?").run(`gateway:${id}:*`)
  }
  save(input: GatewayInput, user: string) {
    const {
      id,
      name,
      description,
      url,
      enabled,
      auth,
      mode,
      clientId,
      scopes,
      bearer,
      headers,
      clientSecret,
    } = input
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(id) || !name.trim())
      throw new ActionError("invalid server id or name")
    const dest = secureURL(url, this.options.allowLocalHttp)
    if (
      dest.search ||
      this.options
        .origins()
        .some((o) => new URL(o).host.replace(/\.$/, "") === dest.host.replace(/\.$/, ""))
    )
      throw new ActionError(
        "use an upstream URL without credentials or query parameters, outside lasso",
      )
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
    const old = this.all().find((s) => s.id === id)
    const now = Date.now()
    const s: GatewayServer = {
      id,
      name,
      description,
      url: dest.href,
      enabled,
      auth,
      mode,
      ...(clientId ? { clientId } : {}),
      ...(scopes ? { scopes } : {}),
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    }
    this.db.transaction(() => {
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
        this.forget(id)
      if (clientSecret !== undefined) writeSecret(this.db, clientKey(id), clientSecret)
      if (bearer !== undefined || headers !== undefined)
        writeSecret(this.db, keyOf(s, user), bearer ?? JSON.stringify(headers))
      this.db
        .query("INSERT OR REPLACE INTO gateway_servers VALUES (?,?)")
        .run(id, JSON.stringify(s))
    })()
    this.invalidate(id)
    return s
  }
  disconnect(s: GatewayServer, user: string) {
    writeSecret(this.db, keyOf(s, user), "")
    this.invalidate(s.id, keyOf(s, user))
  }
  remove(id: string) {
    this.get(id)
    this.db.transaction(() => {
      this.forget(id)
      this.db.query("DELETE FROM gateway_servers WHERE id=?").run(id)
      this.db.query("DELETE FROM gateway_grants WHERE kind='server' AND target=?").run(id)
    })()
    this.invalidate(id)
  }
  grants(): GatewayGrant[] {
    return this.db
      .query<GatewayTarget & { tools: string }, []>(
        "SELECT * FROM gateway_grants ORDER BY principal,kind,target",
      )
      .all()
      .map((r) => ({ ...r, tools: JSON.parse(r.tools) }))
  }
  set(g: GatewayGrant) {
    if (g.kind === "server") this.get(g.target)
    else if (g.tools !== null || !validSkillName(g.target))
      throw new ActionError("expected a skill name and null tools")
    if (!/^(agents|(?:bot|agent):\S+)$/.test(g.principal))
      throw new ActionError("expected bot:<name>, agent:<address> or agents")
    this.db
      .query("INSERT OR REPLACE INTO gateway_grants VALUES (?,?,?,?)")
      .run(g.principal, g.kind, g.target, JSON.stringify(g.tools))
    return g
  }
  revoke(g: GatewayTarget) {
    this.db
      .query("DELETE FROM gateway_grants WHERE principal=? AND kind=? AND target=?")
      .run(g.principal, g.kind, g.target)
  }
  permissions({ principal }: Caller, kind: GatewayTarget["kind"] = "server") {
    if (principal === undefined) return (_id: string, _tool?: string) => true
    const grants = this.grants()
    const effective =
      principal.startsWith("agent:") && !grants.some((g) => g.principal === principal)
        ? "agents"
        : principal
    const allowed = new Map(
      grants
        .filter((g) => g.principal === effective && g.kind === kind)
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
      secretSet: !!readSecret(this.db, keyOf(s, user)),
      clientSecretSet: !!readSecret(this.db, clientKey(s.id)),
    }
  }
}
