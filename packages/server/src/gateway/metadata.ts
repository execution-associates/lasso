import { boundedBody } from "./protocol.ts"
import { metadataPath, secureURL, type Registry } from "./registry.ts"

function documentFor(callback: string, id: string) {
  return {
    client_id: id,
    client_name: "Throne MCP gateway",
    redirect_uris: [callback],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }
}

// Derive public URLs only from configuration, never from a caller's Host header.
export function serveClientMetadata(request: Request, url: URL, registry: Registry) {
  if (url.pathname !== metadataPath || (request.method !== "GET" && request.method !== "HEAD"))
    return undefined
  const { callbackUrl } = registry.settings()
  const document = documentFor(callbackUrl, new URL(metadataPath, callbackUrl).href)
  return new Response(request.method === "HEAD" ? null : JSON.stringify(document), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
  })
}

export async function checkClientMetadata(registry: Registry) {
  const { callbackUrl, clientMetadataUrl } = registry.settings()
  const id = clientMetadataUrl || new URL(metadataPath, callbackUrl).href
  let status = 0
  try {
    const url = secureURL(id, registry.options.allowLocalHttp)
    const response = await fetch(url, {
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { accept: "application/json" },
    })
    status = response.status
    if (
      status !== 200 ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")
    ) {
      await response.body?.cancel()
      return {
        ok: false,
        status,
        problem: "Expected public JSON with HTTP 200. Check the URL and Access bypass.",
      }
    }
    const body = await new Response(boundedBody(response, 65536)).json()
    for (const [name, value] of Object.entries(documentFor(callbackUrl, id)))
      if (JSON.stringify(body?.[name]) !== JSON.stringify(value))
        return { ok: false, status, problem: `Client metadata does not match ${name}.` }
    if (body.client_secret !== undefined)
      return { ok: false, status, problem: "Remove the secret from the public document." }
    return { ok: true, status, problem: "" }
  } catch {
    return {
      ok: false,
      status,
      problem: status
        ? "Invalid client metadata JSON."
        : "Cannot fetch the public HTTPS client metadata URL.",
    }
  }
}
