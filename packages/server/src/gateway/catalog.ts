import type { EventLog } from "../log/log.ts"
import { logged } from "../log/tools.ts"
import { Skills } from "./skills.ts"
import type { Runtime } from "./events/model.ts"
import {
  type EventType,
  SchemaCheckUnfinished,
  validateDescriptor,
  validateArguments,
  wire,
} from "./events/protocol.ts"
// Vendored under beta/ from modelcontextprotocol/ext-events schema/beta at
// 537c03d0815f422ce2b347651185164d53abbd32 (see spec.LICENSE).
import type { ListEventsResult } from "./events/beta/schema.ts"
import { maxResponseBytes } from "./protocol.ts"
import type { Db } from "@throne/chat-server/pg"
import type { GatewayAccess, GatewayServer, GatewayView } from "@throne/protocol"
import { Client, type Upstream } from "./client.ts"
import { StdioClient } from "./stdio.ts"
import {
  Credentials,
  RetryError,
  SecretResolutionError,
  RefreshRefused,
  TransientAuthError,
} from "./credentials.ts"
import { type Fields, type Progress, object, RpcError, toolHeaders } from "./protocol.ts"
import { type Caller, type GatewayOptions, owner, keyOf, NeedsAuth, Registry } from "./registry.ts"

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
  client: Upstream
  data?: Catalog
  error?: unknown
  lastSync: number | null
  failures: number
  expires: number
  pending: Promise<Catalog> | undefined
  events?: { until: number; list: Promise<EventType[]> }
}
async function eventList(client: Upstream, signal: AbortSignal) {
  if (!(await client.connect(signal)).events) return []
  const names = new Set<string>()
  const seen = new Set<string>()
  const checked = new Set<string>()
  const result: EventType[] = []
  let cursor: string | undefined
  let remaining = maxResponseBytes
  do {
    signal.throwIfAborted()
    const page = await client.call(
      "events/list",
      cursor === undefined ? {} : { cursor },
      signal,
      undefined,
      undefined,
      remaining,
    )
    remaining -= Buffer.byteLength(JSON.stringify(page))
    if (remaining < 0 || !Array.isArray(page.events)) throw new Error("Invalid event catalog")
    // Validate the pagination envelope separately so a broken descriptor is isolated.
    wire<ListEventsResult>("ListEventsResult", { ...page, events: [] })
    for (const raw of page.events) {
      const name = object(raw).name
      if (typeof name !== "string") continue
      if (names.has(name)) throw new Error("Duplicate event name")
      names.add(name)
      signal.throwIfAborted()
      try {
        result.push(await validateDescriptor(raw, checked))
      } catch (error) {
        // Left out for want of time, the event would read as gone and end its
        // subscriptions: the listing fails instead, and is asked for again.
        if (error instanceof SchemaCheckUnfinished) throw error
        // Unsupported contracts do not invalidate their siblings.
      }
    }
    cursor = page.nextCursor as string | undefined
    if (cursor !== undefined) {
      if (seen.has(cursor)) throw new Error("Repeated event list cursor")
      seen.add(cursor)
    }
  } while (cursor !== undefined)
  signal.throwIfAborted()
  return result
}

async function sync(client: Upstream, signal: AbortSignal): Promise<Catalog> {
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
  eventRuntime?: Runtime
  /** Where calls to upstream servers are kept (log/tools.ts). */
  log?: EventLog
  readonly skills: Skills
  readonly registry: Registry
  readonly credentials: Credentials
  private cache = new Map<string, Entry>()
  /** A gateway on `db`, its registry read. */
  static async open(db: Db, options: GatewayOptions): Promise<Gateway> {
    const gateway = new Gateway(db, options)
    await gateway.registry.load()
    return gateway
  }
  /** The registry reads as empty until it is loaded (`open` does) or changed. */
  constructor(
    db: Db,
    private options: GatewayOptions,
  ) {
    this.registry = new Registry(db, options, (id, key) => {
      this.credentials.invalidate(id, key)
      this.clear(id, key)
    })
    this.skills = new Skills(this.registry)
    this.registry.skillNames = () => this.skills.granted(undefined).map((s) => s.name)
    this.credentials = new Credentials(this.registry, (id, key) => this.clear(id, key))
  }
  access(principal: string): GatewayAccess {
    const { source, ...policy } = this.registry.policy(principal)
    const grants = new Map(
      this.registry
        .grants()
        .filter((g) => g.principal === source && g.kind === "server")
        .map((g) => [g.target, g.tools]),
    )
    const servers = this.registry
      .all()
      .filter((s) => s.enabled && (policy.all || grants.has(s.id)))
      .map((s) => ({ id: s.id, tools: policy.all ? null : (grants.get(s.id) ?? null) }))
    return {
      ...policy,
      servers,
      skills: this.skills.visible(principal).map((row) => row.view.name),
    }
  }
  effective(principal: string) {
    const { all, servers, skills } = this.access(principal)
    return { all, servers, skills }
  }
  private queued = new Set<string>()
  private active = 0
  private scheduled = false
  private enqueue(id: string) {
    this.queued.add(id)
    this.schedule()
  }
  private schedule() {
    if (this.scheduled || this.active >= 4 || !this.queued.size) return
    this.scheduled = true
    setTimeout(() => {
      this.scheduled = false
      const id = this.queued.values().next().value!
      this.queued.delete(id)
      this.active++
      void this.warm(id)
        .catch(() => {})
        .finally(() => {
          this.active--
          this.schedule()
        })
      this.schedule()
    }, 50).unref()
  }
  private now() {
    return this.options.now?.() ?? Date.now()
  }
  async warm(id: string) {
    const server = this.registry.get(id)
    if (
      !server.enabled ||
      this.cache.get(keyOf(server, owner.user))?.error instanceof NeedsAuth ||
      (server.auth !== "none" && !this.registry.flags(server, owner.user).secretSet)
    )
      return
    await this.catalog(server, owner.user, false, true)
  }
  start() {
    const tick = () => {
      // Another throne on the same database may have changed the registry.
      void this.registry.load().catch(() => {})
      for (const s of this.registry.all())
        if (s.enabled && (this.cache.get(keyOf(s, owner.user))?.expires ?? 0) <= this.now())
          this.enqueue(s.id)
      void this.skills.list().catch(() => {})
    }
    tick()
    return setInterval(tick, 10000).unref()
  }
  /** Ends every upstream session, and every stdio server process with it. */
  stop() {
    for (const e of this.cache.values()) e.client.close()
    this.cache.clear()
  }
  private clear(id: string, credential?: string) {
    this.enqueue(id)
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
      const changed = () => {
        const e = this.cache.get(key)
        if (e?.client === client && !e.error) {
          e.expires = 0
          delete e.events
        }
      }
      const client: Upstream =
        s.transport === "stdio"
          ? new StdioClient(s, this.options.stdio ?? {}, changed)
          : new Client(s, user, this.credentials, changed)
      entry = { client, failures: 0, expires: 0, lastSync: null, pending: undefined }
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
        : e?.error
          ? "error"
          : e?.data
            ? "connected"
            : "syncing"
    const message =
      status === "error"
        ? e?.error instanceof TransientAuthError
          ? `${e.error instanceof SecretResolutionError ? "Secret unavailable" : e.error instanceof RefreshRefused ? "Sign-in server refused a refresh" : "Sign-in server unavailable"}, retrying at ${new Date(e.expires).toISOString()}`
          : (e?.client.problem?.() ?? "Upstream unavailable")
        : status === "needs_auth"
          ? "Credentials required"
          : status
    return {
      ...s,
      ...flags,
      status,
      message: this.credentials.problem(s, user) ?? message,
      lastSync: e?.lastSync ?? null,
      toolCount: e?.data?.tools.length ?? 0,
      promptCount: e?.data?.prompts.length ?? 0,
    }
  }
  async catalog(s: GatewayServer, user: string, force = false, wait = false): Promise<Catalog> {
    if (!s.enabled) throw new Error()
    const e = this.entry(s, user)
    if (!force && !wait && e.data) {
      if (this.now() >= e.expires && !e.pending) this.enqueue(s.id)
      return e.data
    }
    if (e.pending) return e.pending
    if (!force && this.now() < e.expires) {
      if (e.data) return e.data
      throw e.error
    }
    if (force) {
      e.failures = 0
      await this.credentials.retry(s, user)
      // Another call may have started a sync while the retry was stored.
      if (e.pending) return e.pending
      this.credentials.forgetRefs(s.id)
      e.client.rediscover()
      delete e.events
    }
    const signal = AbortSignal.timeout(this.options.syncMs ?? 20000)
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error()), { once: true }),
    )
    e.pending = Promise.race([sync(e.client, signal), timeout])
      .then((data) => {
        if (s.auth !== "none") this.credentials.ok(s, user)
        e.data = data
        delete e.error
        e.failures = 0
        e.lastSync = this.now()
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
    if (error instanceof NeedsAuth) delete e.data
    e.error = error
    const now = this.now()
    const base = Math.min(600000, 5000 * 2 ** Math.min(e.failures++, 7))
    const delay = Math.min(600000, Math.round(base * (0.9 + 0.2 * Math.random())))
    e.expires =
      error instanceof NeedsAuth
        ? Infinity
        : Math.max(now + delay, error instanceof RetryError ? error.retryAt(now) : 0)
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
          const ready = this.catalog(server, caller.user)
          const data =
            id || this.cache.get(keyOf(server, caller.user))?.data
              ? await ready
              : await Promise.race([ready, Bun.sleep(500).then(() => undefined)])
          if (!data) return []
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
  async events(caller: Caller, id: string, force = false) {
    const server = this.registry.get(id)
    if (!server.enabled || !this.registry.allowed(caller, id))
      throw new RpcError(-32024, "Forbidden")
    const e = this.entry(server, caller.user)
    if (force || !e.events || this.now() >= e.events.until) {
      const list = eventList(e.client, AbortSignal.timeout(this.options.syncMs ?? 20000))
      e.events = { until: this.now() + (this.options.ttlMs ?? 60000), list }
      void list.catch(() => {
        if (e.events?.list === list) delete e.events
      })
    }
    const types = await e.events.list
    if (!this.registry.allowed(caller, id) || this.cache.get(keyOf(server, caller.user)) !== e)
      throw new RpcError(-32024, "Forbidden")
    return types
  }

  async eventRequest<T>(
    caller: Caller,
    id: string,
    name: string,
    args: unknown,
    run: (client: Upstream, type: EventType, headers: Headers) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const type = (await this.events(caller, id, attempt > 0)).find((t) => t.name === name)
      if (!type) throw new RpcError(-32023, "Unknown event", { kind: "event" })
      const values = await validateArguments(type, args)
      const client = this.entry(this.registry.get(id), caller.user).client
      try {
        return await run(client, type, toolHeaders(type.inputSchema, values))
      } catch (error) {
        if (
          attempt ||
          !(error instanceof RpcError) ||
          !(
            [-32020, -32023].includes(error.code) ||
            (error.code === -32026 && object(error.data).reason === "schema_changed")
          )
        )
          throw error
      }
    }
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
    limit?: number,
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
    if (
      (e.error instanceof NeedsAuth || e.error instanceof TransientAuthError) &&
      this.now() < e.expires
    )
      throw e.error
    let extra: Headers | undefined
    if (typeof tool === "string") {
      const data = e.data ?? (await this.catalog(s, caller.user))
      if (!this.registry.allowed(caller, id, tool))
        throw new RpcError(-32602, "Unknown server or tool")
      const schema = data.tools.find((t) => t.name === tool)?.inputSchema
      extra = toolHeaders(schema, params.arguments)
      if (headers)
        for (const [k, v] of extra)
          if (headers.get(k) !== v) throw new RpcError(-32020, "Header mismatch")
    }
    const signals = [AbortSignal.timeout(120000)]
    if (signal) signals.push(signal)
    if (caller.signal) signals.push(caller.signal)
    try {
      return await logged(this.log, caller, id, method, params, () =>
        e.client.call(method, params, AbortSignal.any(signals), extra, progress, limit),
      )
    } catch (error) {
      if (error instanceof TransientAuthError || (error instanceof NeedsAuth && s.auth !== "none"))
        this.failed(e, error)
      throw error
    }
  }
}
