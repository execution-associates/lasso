import { lassoVersion } from "../version.ts"
export type Fields = Record<string, unknown>
export type Progress = (message: Fields) => void
export const object = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {}
export const modern = "2026-07-28"
export const legacy = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
export const versions = [modern, ...legacy]
export const prefix = "io.modelcontextprotocol/"
export const identity = { name: "lasso-gateway", version: lassoVersion }
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}
export const eventsExtension = prefix + "events"
export function modernParams(params: Fields) {
  const meta = object(params._meta)
  const capabilities = object(meta[prefix + "clientCapabilities"])
  return {
    ...params,
    _meta: {
      ...meta,
      [prefix + "protocolVersion"]: modern,
      [prefix + "clientInfo"]: identity,
      [prefix + "clientCapabilities"]: {
        ...capabilities,
        extensions: { ...object(capabilities.extensions), [eventsExtension]: {} },
      },
    },
  }
}
export const mirror = (value: string) =>
  /^[\x20-\x7e]+$/.test(value) && value.trim() === value && !value.startsWith("=?base64?")
    ? value
    : `=?base64?${Buffer.from(value).toString("base64")}?=`
export function mirrors(method: string, params: Fields) {
  const headers = new Headers({ "Mcp-Method": method, "MCP-Protocol-Version": modern })
  const name =
    method === "resources/read"
      ? params.uri
      : method === "tools/call" ||
          method === "prompts/get" ||
          /^events\/(?:poll|stream|subscribe|unsubscribe)$/.test(method)
        ? params.name
        : undefined
  if (typeof name === "string") headers.set("Mcp-Name", mirror(name))
  return headers
}
export function validateVersion(headers: Headers, method: string, params: Fields) {
  const meta = object(params._meta),
    version = meta[prefix + "protocolVersion"],
    header = headers.get("MCP-Protocol-Version")
  const requested = version ?? header
  if (requested && !versions.includes(String(requested)))
    throw new RpcError(-32022, "Unsupported protocol version", { supported: versions, requested })
  if (version !== modern && header !== modern && method !== "server/discover") return false
  const capabilities = meta[prefix + "clientCapabilities"]
  if (
    version !== modern ||
    !capabilities ||
    typeof capabilities !== "object" ||
    Array.isArray(capabilities)
  )
    throw new RpcError(-32602, "Missing protocol metadata")
  for (const [key, value] of mirrors(method, params))
    if (headers.get(key) !== value) throw new RpcError(-32020, "Header mismatch")
  return true
}

// Only statically reachable primitive arguments can be mirrored. Never copy client headers upstream.
export function toolHeaders(schema: unknown, args: unknown) {
  const headers = new Headers(),
    seen = new Set<string>()
  function visit(node: unknown, value: unknown) {
    const field = object(node),
      header = field["x-mcp-header"]
    if (header !== undefined) {
      if (
        typeof header !== "string" ||
        !header ||
        seen.has(header.toLowerCase()) ||
        !["integer", "string", "boolean"].includes(String(field.type))
      )
        throw new RpcError(-32602, "Invalid parameter header")
      seen.add(header.toLowerCase())
      const name = `Mcp-Param-${header}`
      headers.set(name, "")
      headers.delete(name)
      if (value !== undefined) {
        if (field.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== field.type)
          throw new RpcError(-32602, "Invalid parameter type")
        headers.set(name, mirror(String(value)))
      }
    }
    for (const [key, child] of Object.entries(object(field.properties)))
      visit(child, Object.hasOwn(object(value), key) ? object(value)[key] : undefined)
  }
  visit(schema, args)
  return headers
}

export const maxResponseBytes = 32 * 1024 * 1024
export function boundedBody(res: Response, limit = maxResponseBytes) {
  if (!res.body) throw new Error("Missing upstream response")
  let remaining = limit
  return res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        remaining -= chunk.byteLength
        if (remaining < 0) throw new Error("Upstream response too large")
        controller.enqueue(chunk)
      },
    }),
  )
}
