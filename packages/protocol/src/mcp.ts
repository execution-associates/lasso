type Fields = Record<string, unknown>
const record = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value)

export const modern = "2026-07-28"
export const versions = [modern]
export const prefix = "io.modelcontextprotocol/"

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

export function modernParams(
  params: Fields,
  clientInfo: { name: string; version: string },
  capabilities?: Fields,
) {
  const meta = record(params._meta) ? params._meta : {}
  return {
    ...params,
    _meta: {
      ...meta,
      [prefix + "protocolVersion"]: modern,
      [prefix + "clientInfo"]: clientInfo,
      [prefix + "clientCapabilities"]: capabilities ?? meta[prefix + "clientCapabilities"] ?? {},
    },
  }
}

export function mirror(value: string) {
  if (/^[\x20-\x7e]+$/.test(value) && value.trim() === value && !value.startsWith("=?base64?"))
    return value
  let binary = ""
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte)
  return `=?base64?${btoa(binary)}?=`
}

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

export function mcpHeaders(method: string, params: Fields) {
  const headers = mirrors(method, params)
  headers.set("Content-Type", "application/json")
  headers.set("Accept", "application/json, text/event-stream")
  return headers
}

export function mcpMediaError(headers: Headers): 406 | 415 | undefined {
  if (headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json")
    return 415
  const accept = headers.get("accept")?.toLowerCase().split(",") ?? []
  for (const type of ["application/json", "text/event-stream"])
    if (!accept.some((entry) => entry.split(";", 1)[0]?.trim() === type)) return 406
  return undefined
}

// Stdio has the same per-request metadata but no HTTP mirrors.
export function validateVersion(headers: Headers | undefined, method: string, params: Fields) {
  const meta = record(params._meta) ? params._meta : {}
  const version = meta[prefix + "protocolVersion"]
  const requested = version ?? headers?.get("MCP-Protocol-Version")
  if (typeof requested === "string" && requested !== modern)
    throw new RpcError(-32022, "Unsupported protocol version", { supported: versions, requested })
  if (version !== modern || !record(meta[prefix + "clientCapabilities"]))
    throw new RpcError(-32602, "Missing protocol metadata")
  if (headers)
    for (const [key, value] of mirrors(method, params))
      if (headers.get(key) !== value) throw new RpcError(-32020, "Header mismatch")
}
