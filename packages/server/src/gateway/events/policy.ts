import { Schema as S } from "effect"
import ipaddr from "ipaddr.js"
import { action, ActionError, type ThroneAction } from "../../actions.ts"
import { BotToolTokens } from "../../bot-tools.ts"
import { admin, gatewayContext } from "../http.ts"
import { type Caller, owner, secureURL } from "../registry.ts"
import { aggregate, type Policy, type Runtime, type Subscription } from "./model.ts"

function destination(value: string, origin = false) {
  const url = secureURL(value)
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (
    !/^https:\/\/[^/?#@]+(?:[/?]|$)/i.test(value) ||
    /[\\#\s*]/.test(value) ||
    (origin && !/^https:\/\/[^/?#]+\/?$/i.test(value)) ||
    (ipaddr.isValid(host)
      ? ipaddr.parse(host).range() !== "unicast"
      : !host.includes(".") || /\.(localhost|local|internal|home\.arpa)$/.test(host))
  )
    throw new ActionError(origin ? "Expected a public HTTPS origin" : "Expected an exact HTTPS URL")
  return url.origin
}

export function policyActions(rt: Runtime): ThroneAction[] {
  return [
    action({
      name: "set_mcp_event_policy",
      description:
        "Replace MCP Events policy locally. Specify exact HTTPS destinations, bot:<name> or agent:<address> grants by aggregate event name, optional public HTTPS callback origin and positive poll floor in ms (default 1000). agentsDefault and botsDefault are all (the default: any event of the servers they may use) or custom (the grants alone). serversOff names gateway servers whose events nobody takes.",
      method: "PUT",
      path: "mcp-events/policy",
      strict: true,
      input: S.Struct({
        callbackOrigin: S.optionalKey(S.String),
        allowedUrls: S.Array(S.String),
        grants: S.Array(S.Struct({ principal: S.String, name: S.String, webhook: S.Boolean })),
        pollFloorMs: S.optionalKey(S.Number),
        agentsDefault: S.optionalKey(S.Literals(["all", "custom"])),
        botsDefault: S.optionalKey(S.Literals(["all", "custom"])),
        serversOff: S.optionalKey(S.Array(S.String)),
      }),
      run: async ({
        callbackOrigin,
        allowedUrls,
        grants,
        pollFloorMs = 1000,
        agentsDefault,
        botsDefault,
        serversOff,
      }) => {
        admin()
        if (gatewayContext.getStore()?.access) throw new ActionError("Local listener required", 403)
        if (!Number.isSafeInteger(pollFloorMs) || pollFloorMs <= 0)
          throw new ActionError("Invalid poll floor")
        for (const url of allowedUrls) destination(url)
        for (const { principal, name } of grants) {
          if (!/^(bot|agent):[^*\s]+$/.test(principal) || !name.trim() || name.includes("*"))
            throw new ActionError("Expected a specific principal and event name")
        }
        const next = {
          allowedUrls,
          grants,
          pollFloorMs,
          ...(agentsDefault === undefined ? {} : { agentsDefault }),
          ...(botsDefault === undefined ? {} : { botsDefault }),
          ...(serversOff === undefined ? {} : { serversOff }),
          ...(callbackOrigin === undefined
            ? {}
            : { callbackOrigin: destination(callbackOrigin, true) }),
        }
        const row = await rt.db.get<{ revision: number }>(
          "UPDATE mcp_event_policy SET policy=?, revision=revision+1 WHERE id=1 RETURNING revision",
          JSON.stringify(next),
        )
        rt.poke()
        return row
      },
    }),
    action({
      name: "get_mcp_event_servers",
      description: "The gateway servers whose events are off, for everyone.",
      method: "GET",
      path: "mcp-events/servers",
      run: async () => {
        admin()
        return { off: (await policy(rt)).serversOff ?? [] }
      },
    }),
    action({
      name: "set_mcp_event_server",
      description:
        "Turn one gateway server's events on or off, for everyone. Off, its subscriptions stop; its tools stay.",
      method: "PUT",
      path: "mcp-events/servers/:id",
      strict: true,
      input: S.Struct({ id: S.String, on: S.Boolean }),
      run: async ({ id, on }) => {
        admin()
        return rt.db.tx(async () => {
          const was = await policy(rt)
          const off = (was.serversOff ?? []).filter((one) => one !== id)
          if (!on) off.push(id)
          await rt.db.run(
            "UPDATE mcp_event_policy SET policy=?, revision=revision+1 WHERE id=1",
            JSON.stringify({ ...was, serversOff: off }),
          )
          rt.db.afterCommit(rt.poke)
          return { off }
        })
      },
    }),
  ]
}

export async function policy(rt: Runtime): Promise<Policy> {
  const row = await rt.db.get<{ policy: Policy }>("SELECT policy FROM mcp_event_policy WHERE id=1")
  if (!row) throw new ActionError("MCP Events policy unavailable", 503)
  return row.policy
}

export async function sourceGeneration(rt: Runtime, server: string | null): Promise<string | null> {
  if (server === null) return null
  const row = await rt.db.get<{ generation: string }>(
    "SELECT event_generation::text AS generation FROM gateway_servers WHERE id=?",
    server,
  )
  return row?.generation ?? null
}

/** Whether an agent or bot needs no grant for each event. */
export const openTo = (p: Policy, principal: string): boolean =>
  ((principal.startsWith("bot:") ? p.botsDefault : p.agentsDefault) ?? "all") === "all"

function granted(
  rt: Runtime,
  p: Policy,
  caller: Caller,
  server: string | null,
  name: string,
  webhook: boolean,
) {
  if (
    server !== null &&
    (!rt.gateway.registry.all().some((s) => s.id === server && s.enabled) ||
      !rt.gateway.registry.allowed(caller, server))
  )
    return false
  if (server !== null && p.serversOff?.includes(server)) return false
  if (webhook && !p.allowedUrls.length) return false
  if (!caller.principal) {
    if (caller.access)
      return !!caller.email && rt.admins().some((email) => email.toLowerCase() === caller.email)
    return !webhook && caller.user === owner.user
  }
  // Whoever may use a server may take its events; sending them to an address outside is granted.
  // Throne's own tell of every agent and job, which a bot is otherwise not shown: granted by name.
  if (
    !webhook &&
    openTo(p, caller.principal) &&
    !(server === null && caller.principal.startsWith("bot:"))
  )
    return true
  const event = aggregate(server, name)
  return p.grants.some(
    (g) => g.principal === caller.principal && g.name === event && (!webhook || g.webhook),
  )
}

async function current(rt: Runtime, caller: Caller, webhook: boolean) {
  const principal = caller.principal
  if (!principal) return true
  if (principal.startsWith("agent:")) return !webhook
  if (!principal.startsWith("bot:")) return false
  if (caller.credential) {
    if ((await new BotToolTokens(rt.db).generation(principal.slice(4))) !== caller.credential)
      return false
  } else if (webhook) return false
  return (await rt.target(principal))?.kind === "bot"
}

// One principal and one policy revision for an entire discovery page. Delivery
// uses permitted/authorized instead, which always read the current grant.
export async function catalogAccess(rt: Runtime, caller: Caller) {
  const settings = await policy(rt)
  const live = await current(rt, caller, false)
  const webhookIdentity = !caller.principal || !!caller.credential
  return {
    settings,
    allows: (server: string | null, name: string, webhook = false) =>
      live && (!webhook || webhookIdentity) && granted(rt, settings, caller, server, name, webhook),
  }
}

export async function permitted(
  rt: Runtime,
  caller: Caller,
  server: string | null,
  name: string,
  webhook = false,
): Promise<boolean> {
  return (
    granted(rt, await policy(rt), caller, server, name, webhook) && current(rt, caller, webhook)
  )
}

export async function authorized(rt: Runtime, sub: Subscription): Promise<boolean> {
  const { caller, server, name, target } = sub
  const p = await policy(rt)
  const webhook = target.kind === "webhook"
  if (!granted(rt, p, caller, server, name, webhook)) return false
  if (sub.expires !== null && sub.expires <= Date.now()) return false
  if (
    sub.mode === "webhook" &&
    (!p.callbackOrigin ||
      (sub.callback !== null &&
        sub.callback !== `${p.callbackOrigin}/hooks/mcp-events/${sub.route}`))
  )
    return false
  if (
    server !== null &&
    (!sub.source_generation || sub.source_generation !== (await sourceGeneration(rt, server)))
  )
    return false
  if (!(await current(rt, caller, webhook))) return false
  if (target.kind === "webhook") return p.allowedUrls.includes(target.url)
  if (target.kind === "source")
    return !!(await rt.db.get("SELECT 1 FROM push_sources WHERE id=? AND enabled=1", target.id))
  const principal = target.kind === "bot" ? `bot:${target.name}` : `agent:${target.address}`
  if (caller.principal && principal !== caller.principal) return false
  if (!granted(rt, p, { ...owner, principal }, server, name, false)) return false
  // A missing terminal while disconnected is not evidence that its incarnation ended.
  if (target.kind === "agent" && !rt.connected()) throw new ActionError("Fleet unavailable", 503)
  const live = await rt.target(principal)
  if (target.kind === "bot")
    return live?.kind === "bot" && live.id === target.id && live.name === target.name
  return (
    live?.kind === "agent" &&
    live.address === target.address &&
    live.createdMs === target.createdMs &&
    live.program === target.program &&
    live.owner === target.owner
  )
}
