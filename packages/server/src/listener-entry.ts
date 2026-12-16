import { accessHeader, type AccessIdentity } from "./access.ts"
import { refuse } from "./guard.ts"
import { gateAccess, type Health, serveHealth } from "./healthz.ts"
import { serveClientMetadata } from "./gateway/metadata.ts"
import type { Registry } from "./gateway/registry.ts"
import type { PageTokens } from "./page-assets.ts"
import type { DocSocketData } from "./docs-socket.ts"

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
