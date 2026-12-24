// Every enabled upstream gets its own native MCP entry. Throne alone knows
// the upstream credential. The harness authenticates to throne as itself.
import type { GatewayGrant } from "@throne/protocol"
import { ActionError } from "./actions.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { owner } from "./gateway/registry.ts"

export interface Selection {
  readonly gatewayServers?: readonly string[] | undefined
  readonly gatewaySkills?: readonly string[] | undefined
}

export interface GrantSelection {
  servers: readonly { id: string; tools: GatewayGrant["tools"]; createdAt?: number }[]
  skills: readonly string[]
}

export function snapshot(gateway: Gateway, address: string): GrantSelection | undefined {
  const principal = `agent:${address}`
  if (gateway.registry.policy(principal).mode !== "custom") return undefined
  const grants = gateway.registry.grants().filter((g) => g.principal === principal)
  return {
    servers: grants
      .filter((g) => g.kind === "server")
      .map((g) => ({
        id: g.target,
        tools: g.tools,
        createdAt: gateway.registry.get(g.target).createdAt,
      })),
    skills: grants.filter((g) => g.kind === "skill").map((g) => g.target),
  }
}

export function selection(gateway: Gateway, args: Selection): GrantSelection {
  const servers = [...new Set(args.gatewayServers)]
  const skills = [...new Set(args.gatewaySkills)]
  if (!servers.length && !skills.length)
    throw new ActionError("Name a server or skill, or omit both to inherit agents")
  for (const id of servers) gateway.registry.get(id)
  const available = new Set(gateway.skills.granted(undefined).map((s) => s.name))
  for (const name of skills)
    if (!available.has(name)) throw new ActionError(`Unknown or unavailable gateway skill ${name}`)
  return { servers: servers.map((id) => ({ id, tools: null })), skills }
}

// A deleted server's id can be used again while this agent is archived.
function selectedServers(gateway: Gateway, selected: GrantSelection) {
  const available = new Map(gateway.registry.all().map((s) => [s.id, s]))
  return selected.servers.filter((grant) => {
    const server = available.get(grant.id)
    return server && (grant.createdAt === undefined || grant.createdAt === server.createdAt)
  })
}

export function handoff(
  gateway: Gateway,
  principal: string,
  selected?: ReturnType<typeof selection>,
) {
  if (selected) {
    const servers = selectedServers(gateway, selected)
      .filter((s) => gateway.registry.get(s.id).enabled)
      .map((s) => s.id)
      .toSorted()
    return { servers, hasSkills: gateway.skills.ready && selected.skills.length > 0, all: false }
  }
  const access = gateway.effective(principal)
  // A temporarily unavailable skill can come back during a session.
  let hasSkills = access.skills.length > 0
  if (gateway.skills.ready && !hasSkills && !access.all) {
    const allowed = gateway.registry.permissions({ ...owner, principal }, "skill")
    hasSkills = gateway.registry.grants().some((g) => g.kind === "skill" && allowed(g.target))
  }
  return { servers: access.servers.map((s) => s.id).toSorted(), hasSkills, all: access.all }
}

export const gatewayPath = (id: string) => `/gw/s/${id}/mcp`
export const skillsPath = "/gw/skills/mcp"
export function entries(
  granted: Pick<ReturnType<typeof handoff>, "servers" | "hasSkills">,
  base: string,
  authorization?: string,
) {
  const headers: Record<string, string> = authorization
    ? { Authorization: authorization }
    : { "X-Throne-Terminal": "${HC_TERMINAL_ID}" }
  const entry = (path: string) => ({ type: "http", url: base + path, headers })
  const servers = Object.fromEntries(granted.servers.map((id) => [id, entry(gatewayPath(id))]))
  if (granted.hasSkills) {
    let name = "skills"
    while (Object.hasOwn(servers, name)) name = `throne-${name}`
    servers[name] = entry(skillsPath)
  }
  return servers
}

export async function forgetGrants(gateway: Gateway, address: string): Promise<void> {
  await gateway.registry.setPrincipal(`agent:${address}`, "default")
}

// terminal.run assigns the address. Only after it succeeds can the grants
// follow the session. Inherited defaults stay inherited across resumes.
export async function bindGrants(
  gateway: Gateway,
  address: string,
  selected?: ReturnType<typeof selection>,
): Promise<void> {
  const registry = gateway.registry
  const principal = `agent:${address}`
  await registry.change(async () => {
    // A new terminal can reuse an old address before the next fleet update.
    await forgetGrants(gateway, address)
    if (selected) {
      await registry.setPrincipal(principal, "custom")
      for (const { id, tools } of selectedServers(gateway, selected))
        await registry.set({ principal, kind: "server", target: id, tools })
      for (const target of selected.skills)
        await registry.set({ principal, kind: "skill", target, tools: null })
    }
  })
}
