import { accessHeader, type AccessIdentity } from "./access.ts"
import { refuse } from "./guard.ts"
import { gateAccess, type Health, serveHealth } from "./healthz.ts"
import { serveClientMetadata } from "./gateway/metadata.ts"
import type { Registry } from "./gateway/registry.ts"
import type { PageTokens } from "./page-assets.ts"
import type { DocSocketData } from "./docs-socket.ts"
import { pushHookPath } from "./push/hook.ts"

// These POST paths need matching Cloudflare Access exceptions. Jobs verify
// their key or signature (jobs/hook.ts); MCP Events verify the signature over the raw body.
export const jobHookPath = /^\/hooks\/jobs\/(trg_[A-Za-z0-9]+)$/
/** A push source's webhook (push/hook.ts), which checks its key or signature. */
export { pushHookPath } from "./push/hook.ts"
export const eventHookPath = /^\/hooks\/mcp-events\/([A-Za-z0-9_-]{43})$/

/** The role comes from the listener, never from a request header. A Doc
 * upgrade can only be returned after the same checks as an API request. */
export async function listenerEntry(
  request: Request,
  url: URL,
  role: "local" | "access" | "bots",
  deps: {
    verify: (token: string | null) => Promise<AccessIdentity | undefined>
    health: Health
    registry?: Registry
    assetTokens?: PageTokens
  },
): Promise<Response | { caller: AccessIdentity | undefined; socket?: DocSocketData }> {
  const refusal = refuse(request, role === "local", deps.assetTokens)
  if (refusal) return refusal
  let caller: AccessIdentity | undefined
  const eventHook = eventHookPath.test(url.pathname)
  if (eventHook && (role === "bots" || (role === "local" && request.method !== "POST")))
    return new Response("not found", { status: 404 })
  if (
    role === "access" &&
    request.method === "POST" &&
    (jobHookPath.test(url.pathname) || pushHookPath.test(url.pathname) || eventHook)
  ) {
    return { caller: undefined }
  }
  if (role === "access") {
    const gated = await gateAccess(
      request,
      url,
      deps.verify,
      deps.health,
      accessHeader,
      deps.registry,
    )
    if (gated instanceof Response) return gated
    caller = gated
  } else {
    const document =
      role === "local" && deps.registry && serveClientMetadata(request, url, deps.registry)
    if (document) return document
    const healthy = serveHealth(request, url, deps.health)
    if (healthy) return healthy
  }
  if (url.pathname.startsWith("/ws/docs/")) {
    const doc = /^\/ws\/docs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (role === "bots" || !doc) return new Response("not found", { status: 404 })
    return { caller, socket: { doc, caller: caller?.email || "owner" } }
  }
  return { caller }
}
