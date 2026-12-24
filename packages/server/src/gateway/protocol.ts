import { mirror, modernParams as requestParams, prefix, RpcError } from "@throne/protocol"
import { throneVersion } from "../version.ts"

export { mirror, mirrors, modern, prefix, RpcError } from "@throne/protocol"
export type Fields = Record<string, unknown>
export type Progress = (message: Fields) => void
export const object = (v: unknown): Fields =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {}
// Only the upstream client negotiates older versions.
export const legacy = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
export const identity = { name: "throne-gateway", version: throneVersion }
export const eventsExtension = prefix + "events"
export function modernParams(params: Fields) {
  const capabilities = object(object(params._meta)[prefix + "clientCapabilities"])
  return requestParams(params, identity, {
    ...capabilities,
    extensions: { ...object(capabilities.extensions), [eventsExtension]: {} },
  })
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
