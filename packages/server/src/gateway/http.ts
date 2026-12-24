import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import type { AccessIdentity } from "../access.ts"
import { ActionError } from "../actions.ts"
import { mcpAdmitted } from "../mcp.ts"
import type { Gateway } from "./catalog.ts"
import { serveGateway } from "./dispatch.ts"
import { type Caller, owner } from "./registry.ts"
import { headerOf } from "@throne/protocol"

// Both action adapters use the same static action table. Identity comes from the
// listener at invocation time, never a tool argument or query parameter.
export const gatewayContext = new AsyncLocalStorage<Caller | undefined>()
export function admin() {
  const caller = gatewayContext.getStore()
  if (!caller || caller.principal) throw new ActionError("Gateway administrator required", 403)
  return caller.user
}
// A domain-separated generation, not the token or even its stored verifier.
export const botGeneration = (verifier: string) =>
  createHash("sha256").update("lasso:bot-generation:").update(verifier).digest("base64url")

export function botCaller(bot: string, token: string): Caller {
  const credential = botGeneration(createHash("sha256").update(token).digest("hex"))
  return { ...owner, principal: `bot:${bot}`, credential }
}

export function gatewayCaller(
  request: Request,
  role: "local" | "access" | "bots",
  identity: AccessIdentity | undefined,
  admins: readonly string[],
  botOf: (token: string) => string | undefined,
): Caller | undefined {
  // A client label attributes edits only after owner authentication. A bot or
  // terminal cannot choose its principal by supplying a client name.
  const person =
    headerOf(request.headers, "x-throne-client")?.toLowerCase() === "duet"
      ? { ...owner, client: "Duet" as const }
      : owner
  const auth = request.headers.get("authorization")
  if (role === "access")
    return identity && mcpAdmitted(identity, admins, auth)
      ? { ...person, access: true, email: identity.email.toLowerCase() }
      : undefined
  if (auth) {
    const token = /^Bearer\s+(lbt_\S+)$/i.exec(auth)?.[1]
    const bot = token && botOf(token)
    return bot && token ? botCaller(bot, token) : undefined
  }
  if (role === "bots") return undefined
  const address = headerOf(request.headers, "x-throne-terminal")
  return address === null
    ? person
    : address.trim()
      ? { ...owner, principal: `agent:${address.trim()}` }
      : undefined
}
export async function gatewayRoute(req: Request, gateway: Gateway, caller: Caller | undefined) {
  const url = new URL(req.url)
  if (!caller) return new Response("forbidden", { status: 403 })
  if (url.pathname !== "/gw/oauth/callback") return serveGateway(req, gateway, caller)
  if (caller.principal || req.method !== "GET") return new Response("not found", { status: 404 })
  const result = await gateway.credentials.complete(url.searchParams, caller.user)
  return new Response(
    result.ok ? "Connected. You can close this window." : `Connection failed. ${result.reason}`,
    {
      status: result.ok ? 200 : 400,
      headers: {
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-type": "text/plain; charset=utf-8",
      },
    },
  )
}
