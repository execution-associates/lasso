import { active, codeCall, codeTools } from "./codemode.ts"
import { offers } from "./events/catalog.ts"
import { dispatchEvents } from "./events/dispatch.ts"
import { declaration, skillCaps, skillDispatch } from "./skill-dispatch.ts"
import { complete, invalid } from "./skills.ts"
import type { Gateway, Collection } from "./catalog.ts"
import {
  type Fields,
  type Progress,
  eventsExtension,
  identity,
  legacy,
  object,
  prefix,
  RpcError,
  validateVersion,
  versions,
} from "./protocol.ts"
import { type Caller, NeedsAuth } from "./registry.ts"

export interface Extension {
  capabilities: Fields
  methods: ReadonlyMap<
    string,
    (gateway: Gateway, caller: Caller, params: Fields) => Promise<Fields>
  >
}
const collections = new Map<string, Collection>([
  ["tools/list", "tools"],
  ["prompts/list", "prompts"],
  ["resources/list", "resources"],
  ["resources/templates/list", "resourceTemplates"],
])
function route(value: unknown, direct?: string) {
  if (typeof value !== "string") throw new RpcError(-32602, "Expected a name")
  if (direct) return { id: direct, name: value }
  const split = value.indexOf("_")
  if (split < 1) throw new RpcError(-32602, "Expected a namespaced name")
  return { id: value.slice(0, split), name: value.slice(split + 1) }
}
const wrap = (id: string, uri: unknown) => `lasso-gw://${id}/${uri}`
async function dispatch(
  gateway: Gateway,
  caller: Caller,
  method: string,
  params: Fields,
  localOnly: boolean,
  codeMode: boolean,
  direct?: string,
  headers?: Headers,
  extension?: Extension,
  progress?: Progress,
): Promise<Fields> {
  if (method === "ping" || method === "logging/setLevel") return {}
  if (
    method === "skills/list" ||
    method === "skills/get" ||
    method === "resources/directory/read" ||
    (method === "resources/read" &&
      !direct &&
      typeof params.uri === "string" &&
      params.uri.startsWith("skill://"))
  )
    return skillDispatch(gateway, caller, method, params, localOnly, direct)
  if (localOnly) {
    if (method === "resources/read") throw invalid()
    if (method === "resources/list" || method === "resources/templates/list")
      return { ...complete, [method === "resources/list" ? "resources" : "resourceTemplates"]: [] }
    if (method !== "initialize" && method !== "server/discover")
      throw new RpcError(-32601, "Method not found")
  }
  if (codeMode) {
    if (method === "tools/list") return { ...complete, tools: codeTools }
    if (method === "tools/call") return codeCall(gateway, caller, params)
  }
  if (!direct && !localOnly) {
    const extra = extension?.methods.get(method)
    if (extra) return extra(gateway, caller, params)
  }
  if (method === "tools/call" || method === "prompts/get") {
    const { id, name } = route(params.name, direct)
    return method === "tools/call"
      ? gateway.callTool(caller, id, name, params, headers, progress)
      : gateway.invoke(caller, id, method, { ...params, name })
  }
  if (method === "resources/read") {
    if (typeof params.uri !== "string") throw new RpcError(-32602, "Expected URI")
    if (direct) return gateway.invoke(caller, direct, method, params)
    const match = /^lasso-gw:\/\/([a-z0-9-]+)\/(.+)$/.exec(params.uri)
    if (!match?.[1]) throw new RpcError(-32602, "Expected gateway URI")
    const id = match[1],
      result = await gateway.invoke(caller, id, method, { ...params, uri: match[2] })
    return Array.isArray(result.contents)
      ? { ...result, contents: result.contents.map((row) => ({ ...row, uri: wrap(id, row.uri) })) }
      : result
  }
  const key = collections.get(method)
  if (!key && method !== "initialize" && method !== "server/discover")
    throw new RpcError(-32601, "Method not found")
  const rows = localOnly ? [] : await gateway.visible(caller, direct)
  if (key)
    return {
      ...complete,
      [key]: rows.flatMap(({ server, data }) =>
        data[key].map((item) => {
          if (direct) return item
          if (key === "resources") return { ...item, uri: wrap(server.id, item.uri) }
          if (key === "resourceTemplates")
            return { ...item, uriTemplate: wrap(server.id, item.uriTemplate) }
          return { ...item, name: `${server.id}_${item.name}` }
        }),
      ),
    }
  const info = direct ? rows[0]?.data.info : undefined
  const serverInfo = info?.serverInfo ?? identity
  const capabilities: Fields = info
    ? {}
    : localOnly
      ? skillCaps(true)
      : {
          tools: {},
          prompts: {},
          ...skillCaps(
            rows.every(({ data }) => {
              const settings = declaration(data.info)
              return !settings || settings.directoryRead === true
            }),
          ),
          ...extension?.capabilities,
        }
  if (info)
    for (const feature of ["tools", "prompts", "resources", "logging"])
      if (object(info.capabilities)[feature]) capabilities[feature] = {}
  if (info && declaration(info))
    Object.assign(capabilities, skillCaps(declaration(info)?.directoryRead === true))
  if (
    method === "server/discover" &&
    !localOnly &&
    gateway.eventRuntime &&
    (await offers(gateway.eventRuntime, caller, direct)).length
  )
    capabilities.extensions = { ...object(capabilities.extensions), [eventsExtension]: {} }
  const instructions = info
    ? info.instructions
    : rows
        .map(({ server, data }) => `${server.id} (${server.name})\n${data.info.instructions ?? ""}`)
        .join("\n\n")
  const common = { capabilities, instructions }
  return method === "server/discover"
    ? { ...common, supportedVersions: versions, _meta: { [prefix + "serverInfo"]: serverInfo } }
    : {
        ...common,
        serverInfo,
        protocolVersion: legacy.includes(String(params.protocolVersion))
          ? params.protocolVersion
          : legacy[0],
      }
}

const inFlight = new WeakMap<Gateway, Map<string, Set<AbortController>>>()
export async function serveGateway(
  request: Request,
  gateway: Gateway,
  caller: Caller,
  extension?: Extension,
) {
  const url = new URL(request.url),
    path = url.pathname,
    localOnly = path === "/gw/skills/mcp"
  const direct = /^\/gw\/s\/([a-z0-9-]+)\/mcp$/.exec(path)?.[1]
  if (
    !localOnly &&
    path !== "/gw/mcp" &&
    (!direct ||
      !gateway.registry.allowed(caller, direct) ||
      !gateway.registry.all().some((s) => s.enabled && s.id === direct))
  )
    return new Response("not found", { status: 404 })
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { allow: "POST" } })
  let id: unknown = null,
    validating = false,
    modernRequest = false
  try {
    const msg = object(
      await request.json().catch(() => {
        throw new RpcError(-32700, "Parse error")
      }),
    )
    if (
      msg.jsonrpc !== "2.0" ||
      typeof msg.method !== "string" ||
      (msg.id !== undefined && typeof msg.id !== "number" && typeof msg.id !== "string")
    )
      throw new RpcError(-32600, "Invalid request")
    const key = (requestId: unknown) =>
      JSON.stringify([
        caller.user,
        caller.principal,
        caller.email,
        caller.credential,
        path,
        request.headers.get("Mcp-Session-Id"),
        requestId,
      ])
    const calls = inFlight.get(gateway) ?? new Map<string, Set<AbortController>>()
    inFlight.set(gateway, calls)
    if (msg.id === undefined) {
      if (msg.method === "notifications/cancelled") {
        const matching = calls.get(key(object(msg.params).requestId))
        if (matching?.size === 1) for (const c of matching) c.abort()
      }
      return new Response(null, { status: 202 })
    }
    id = msg.id
    validating = true
    const params = object(msg.params),
      modern = validateVersion(request.headers, msg.method, params)
    validating = false
    modernRequest = modern
    const controller = new AbortController(),
      requestKey = key(id)
    const method = msg.method
    const session = { ...caller, signal: AbortSignal.any([request.signal, controller.signal]) }
    const matching = calls.get(requestKey) ?? new Set<AbortController>()
    calls.set(requestKey, matching)
    matching.add(controller)
    const release = () => {
      matching.delete(controller)
      if (!matching.size) calls.delete(requestKey)
    }
    if (method.startsWith("events/")) {
      let streaming = false
      try {
        if (!modern || localOnly || !gateway.eventRuntime)
          throw new RpcError(-32601, "Method not found")
        const result = await dispatchEvents(
          gateway.eventRuntime,
          session,
          method,
          params,
          request.headers,
          msg.id,
          direct,
          release,
        )
        if (result instanceof Response) {
          streaming = true
          return result
        }
        return Response.json({ jsonrpc: "2.0", id, result })
      } finally {
        if (!streaming) release()
      }
    }
    const run = async (progress?: Progress) => {
      try {
        const result = await dispatch(
          gateway,
          session,
          method,
          params,
          localOnly,
          path === "/gw/mcp" &&
            active(gateway.registry.settings().codeMode, url.searchParams.get("codemode")),
          direct,
          modern ? request.headers : undefined,
          extension,
          progress,
        )
        return {
          jsonrpc: "2.0",
          id,
          result: modern ? { resultType: "complete", ...result } : result,
        }
      } finally {
        release()
      }
    }
    // Progress is scoped to a single POST. No general notification channel is advertised.
    if (
      !modern &&
      method === "tools/call" &&
      object(params._meta).progressToken !== undefined &&
      request.headers.get("accept")?.includes("text/event-stream")
    ) {
      let closed = false
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder()
          const send = (message: Fields) => {
            if (!closed) controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`))
          }
          try {
            send(await run(send))
          } catch (error) {
            send(failure(id, error))
          } finally {
            if (!closed) controller.close()
          }
        },
        cancel() {
          closed = true
          controller.abort()
        },
      })
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
      })
    }
    return Response.json(await run())
  } catch (error) {
    const body = failure(id, error)
    return Response.json(body, {
      status:
        validating ||
        (id === null && body.error.code === -32700) ||
        (modernRequest && [-32020, -32021, -32022].includes(body.error.code))
          ? 400
          : 200,
    })
  }
}
function failure(id: unknown, error: unknown) {
  const { code, message, data } =
    error instanceof RpcError
      ? error
      : new RpcError(
          -32603,
          error instanceof NeedsAuth ? "Upstream needs authentication" : "Upstream unavailable",
        )
  return { jsonrpc: "2.0", id, error: { code, message, data } }
}
