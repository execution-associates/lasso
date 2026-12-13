import { Skills } from "./skills.ts"
import type { Database } from "bun:sqlite"
import type { GatewayServer, GatewayView } from "@lasso/protocol"
import { Client } from "./client.ts"
import { Credentials } from "./credentials.ts"
import { type Fields, type Progress, object, RpcError, toolHeaders } from "./protocol.ts"
import { type Caller, type GatewayOptions, keyOf, NeedsAuth, Registry } from "./registry.ts"

const lists = {
  tools: "tools/list",
  prompts: "prompts/list",
  resources: "resources/list",
  resourceTemplates: "resources/templates/list",
}
export type Collection = keyof typeof lists
export interface Catalog {
  info: Fields
  tools: Fields[]
  prompts: Fields[]
  resources: Fields[]
  resourceTemplates: Fields[]
}
interface Entry {
  client: Client
  data?: Catalog
  error?: unknown
  lastSync: number | null
  expires: number
  pending: Promise<Catalog> | undefined
}
async function sync(client: Client, signal: AbortSignal): Promise<Catalog> {
  const { info } = await client.connect(signal)
  const capabilities = object(info.capabilities)
  async function list(key: Collection) {
    const items: Fields[] = []
    if (!capabilities[key === "resourceTemplates" ? "resources" : key]) return items
    let cursor: unknown
    const seen = new Set<string>()
    do {
      let result: Fields
      try {
        result = await client.call(lists[key], cursor ? { cursor } : {}, signal)
      } catch (e) {
        if (e instanceof RpcError && e.code === -32601) return items
        throw e
      }
      const page = result[key]
      if (!Array.isArray(page)) throw new Error()
      for (const item of page) {
        const row = object(item)
        if (
          typeof row[
            key === "resourceTemplates" ? "uriTemplate" : key === "resources" ? "uri" : "name"
          ] !== "string"
        )
          throw new Error()
        items.push(row)
      }
      cursor = result.nextCursor
      if (cursor) {
        if (typeof cursor !== "string" || seen.has(cursor)) throw new Error()
        seen.add(cursor)
      }
    } while (cursor)
    return items
  }
  const [tools, prompts, resources, resourceTemplates] = await Promise.all([
    list("tools"),
    list("prompts"),
    list("resources"),
    list("resourceTemplates"),
  ])
  return { info, tools, prompts, resources, resourceTemplates }
}

export class Gateway {
  readonly skills: Skills
  readonly registry: Registry
  readonly credentials: Credentials
  private cache = new Map<string, Entry>()
  constructor(
    db: Database,
    private options: GatewayOptions,
  ) {
    this.registry = new Registry(db, options, (id, key) => {
      this.credentials.invalidate(id, key)
      this.clear(id, key)
    })
    this.skills = new Skills(this.registry)
    this.credentials = new Credentials(this.registry, (id, key) => this.clear(id, key))
  }
  private clear(id: string, credential?: string) {
    for (const [key, e] of this.cache)
      if (credential ? key === credential : key.startsWith(`gateway:${id}:`)) {
        e.client.close()
        this.cache.delete(key)
      }
  }
  private entry(s: GatewayServer, user: string) {
    const key = keyOf(s, user)
    let entry = this.cache.get(key)
    if (!entry) {
      const client = new Client(s, user, this.credentials, () => {
        const e = this.cache.get(key)
        if (e) e.expires = 0
      })
      entry = { client, expires: 0, lastSync: null, pending: undefined }
      this.cache.set(key, entry)
    }
    return entry
  }
  detail(id: string, user: string) {
    const s = this.registry.get(id),
      data = this.cache.get(keyOf(s, user))?.data
    const summarize = (items: Fields[] = []) =>
      items.map(({ name, description }) => ({
        name: String(name),
        description: typeof description === "string" ? description : "",
      }))
    return {
      server: this.view(s, user),
      instructions: String(data?.info.instructions ?? ""),
      tools: summarize(data?.tools),
      prompts: summarize(data?.prompts),
    }
  }
  view(s: GatewayServer, user: string): GatewayView {
    const e = this.cache.get(keyOf(s, user)),
      flags = this.registry.flags(s, user)
    const status = !s.enabled
      ? "disabled"
      : e?.error instanceof NeedsAuth || (s.auth !== "none" && !flags.secretSet)
        ? "needs_auth"
        : e?.data
          ? "connected"
          : "error"
    const message =
      status === "error"
        ? e?.error
          ? "Upstream unavailable"
          : "Catalog not synced"
        : status === "needs_auth"
          ? "Credentials required"
          : status
    return {
      ...s,
      ...flags,
      status,
      message,
      lastSync: e?.lastSync ?? null,
      toolCount: e?.data?.tools.length ?? 0,
      promptCount: e?.data?.prompts.length ?? 0,
    }
  }
  async catalog(s: GatewayServer, user: string, force = false) {
    if (!s.enabled) throw new Error()
    const e = this.entry(s, user)
    if (e.pending) return e.pending
    if (!force && Date.now() < e.expires) {
      if (e.data) return e.data
      throw e.error
    }
    if (force || e.lastSync !== null) e.client.rediscover()
    const signal = AbortSignal.timeout(this.options.syncMs ?? 2500)
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error()), { once: true }),
    )
    e.pending = Promise.race([sync(e.client, signal), timeout])
      .then((data) => {
        e.data = data
        delete e.error
        e.lastSync = Date.now()
        e.expires = e.lastSync + (this.options.ttlMs ?? 60000)
        return data
      })
      .catch((error: unknown) => {
        this.failed(e, error)
        throw error
      })
      .finally(() => {
        e.pending = undefined
      })
    return e.pending
  }
  private failed(e: Entry, error: unknown) {
    delete e.data
    e.error = error
    e.expires = Date.now() + 5000
  }
  async refresh(s: GatewayServer, user: string) {
    await this.catalog(s, user, true).catch(() => undefined)
    return this.view(s, user)
  }
  async visible(caller: Caller, id?: string) {
    const allowed = this.registry.permissions(caller)
    const servers = this.registry
      .all()
      .filter((s) => s.enabled && (id === undefined || id === s.id) && allowed(s.id))
    const rows = await Promise.all(
      servers.map(async (server) => {
        try {
          const data = await this.catalog(server, caller.user)
          const current = this.registry.permissions(caller)
          if (!current(server.id)) return []
          return [
            {
              server,
              data: {
                ...data,
                tools: data.tools.filter((t) => current(server.id, String(t.name))),
              },
            },
          ]
        } catch (error) {
          if (id) throw error
          return []
        }
      }),
    )
    return rows.flat()
  }
  async callTool(
    caller: Caller,
    id: string,
    name: string,
    params: Fields,
    headers?: Headers,
    progress?: Progress,
    signal?: AbortSignal,
  ) {
    return this.invoke(caller, id, "tools/call", { ...params, name }, headers, progress, signal)
  }
  async invoke(
    caller: Caller,
    id: string,
    method:
      | "tools/call"
      | "prompts/get"
      | "resources/read"
      | "skills/list"
      | "skills/get"
      | "resources/directory/read",
    params: Fields,
    headers?: Headers,
    progress?: Progress,
    signal?: AbortSignal,
  ) {
    const allowed = this.registry.permissions(caller)
    const tool = method === "tools/call" ? params.name : undefined
    if (
      !allowed(id) ||
      (method === "tools/call" && (typeof tool !== "string" || !allowed(id, tool)))
    )
      throw new RpcError(-32602, "Unknown server or tool")
    const s = this.registry.get(id)
    if (!s.enabled) throw new RpcError(-32602, "Unknown server or tool")
    const e = this.entry(s, caller.user)
    let extra: Headers | undefined
    if (typeof tool === "string") {
      const data = await this.catalog(s, caller.user)
      if (!this.registry.allowed(caller, id, tool))
        throw new RpcError(-32602, "Unknown server or tool")
      const schema = data.tools.find((t) => t.name === tool)?.inputSchema
      extra = toolHeaders(schema, params.arguments)
      if (headers)
        for (const [k, v] of extra)
          if (headers.get(k) !== v) throw new RpcError(-32020, "Header mismatch")
    }
    try {
      return await e.client.call(
        method,
        params,
        signal ?? AbortSignal.timeout(120000),
        extra,
        progress,
      )
    } catch (error) {
      if (!signal?.aborted && !(error instanceof RpcError)) this.failed(e, error)
      throw error
    }
  }
}
