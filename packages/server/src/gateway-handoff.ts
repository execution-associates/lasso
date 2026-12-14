// Every enabled upstream gets its own native MCP entry. Lasso alone knows
// the upstream credential. The harness authenticates to lasso as itself.
import type { GatewayGrant } from "@lasso/protocol"
import { ActionError } from "./actions.ts"
import type { Gateway } from "./gateway/catalog.ts"
import { owner } from "./gateway/registry.ts"

export interface Selection {
  readonly gatewayServers?: readonly string[] | undefined
  readonly gatewaySkills?: readonly string[] | undefined
}

export function selection(gateway: Gateway, args: Selection) {
  const servers = [...new Set(args.gatewayServers)]
  const skills = [...new Set(args.gatewaySkills)]
  if (!servers.length && !skills.length)
    throw new ActionError("Name a server or skill, or omit both to inherit agents")
  for (const id of servers) gateway.registry.get(id)
  const available = new Set(gateway.skills.granted(undefined).map((s) => s.name))
  for (const name of skills)
    if (!available.has(name)) throw new ActionError(`Unknown or unavailable gateway skill ${name}`)
  return { servers, skills }
}

export function handoff(
  gateway: Gateway,
  principal: string,
  selected?: ReturnType<typeof selection>,
) {
  if (selected) {
    const servers = selected.servers.filter((id) => gateway.registry.get(id).enabled).toSorted()
    return { servers, hasSkills: selected.skills.length > 0, all: false }
  }
  const access = gateway.effective(principal)
  // A temporarily unavailable skill can come back during a session.
  let hasSkills = access.skills.length > 0
  if (!hasSkills && !access.all) {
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
    : { "X-Lasso-Terminal": "${HC_TERMINAL_ID}" }
  const entry = (path: string) => ({ type: "http", url: base + path, headers })
  const servers = Object.fromEntries(granted.servers.map((id) => [id, entry(gatewayPath(id))]))
  if (granted.hasSkills) {
    let name = "skills"
    while (Object.hasOwn(servers, name)) name = `lasso-${name}`
    servers[name] = entry(skillsPath)
  }
  return servers
}

export function forgetGrants(gateway: Gateway, address: string) {
  gateway.registry.setPrincipal(`agent:${address}`, "default")
}

// terminal.run assigns the address. Only after it succeeds can the grants
// follow the session. Inherited defaults stay inherited across resumes.
export function bindGrants(
  gateway: Gateway,
  address: string,
  previous?: string | null,
  selected?: ReturnType<typeof selection>,
) {
  if (previous === address) return
  const registry = gateway.registry
  const principal = `agent:${address}`
  registry.db.transaction(() => {
    // A new terminal can reuse an old address before the next fleet update.
    forgetGrants(gateway, address)
    if (previous) {
      if (registry.policy(`agent:${previous}`).mode === "custom")
        registry.setPrincipal(principal, "custom")
      for (const grant of registry.grants()) {
        if (grant.principal !== `agent:${previous}`) continue
        registry.set({ ...grant, principal })
      }
      forgetGrants(gateway, previous)
    } else if (selected) {
      const grant = (kind: GatewayGrant["kind"], target: string) =>
        registry.set({ principal, kind, target, tools: null })
      for (const id of selected.servers) grant("server", id)
      for (const name of selected.skills) grant("skill", name)
    }
  })()
}
