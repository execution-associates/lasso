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
  const allowed = gateway.registry.permissions({ ...owner, principal })
  const servers = gateway.registry
    .all()
    .filter((s) => s.enabled && (selected ? selected.servers.includes(s.id) : allowed(s.id)))
  // Keep the Claude skills endpoint discoverable even when a granted
  // skill directory is temporarily unavailable. omp needs actual paths.
  const skillAllowed = gateway.registry.permissions({ ...owner, principal }, "skill")
  const hasSkills = selected
    ? selected.skills.length > 0
    : gateway.registry.grants().some((g) => g.kind === "skill" && skillAllowed(g.target))
  const skills = !hasSkills
    ? []
    : selected
      ? gateway.skills.granted(undefined).filter((s) => selected.skills.includes(s.name))
      : gateway.skills.granted(principal)
  return { servers: servers.map((s) => s.id), skills, hasSkills }
}

export const gatewayPath = (id: string) => `/gw/s/${id}/mcp`
export const skillsPath = "/gw/skills/mcp"
export function entries(
  granted: ReturnType<typeof handoff>,
  base: string,
  authorization?: string,
  omp = false,
) {
  const headers: Record<string, string> = authorization
    ? { Authorization: authorization }
    : { "X-Lasso-Terminal": "${HC_TERMINAL_ID}" }
  const entry = (path: string) => ({ type: "http", url: base + path, headers })
  const servers = Object.fromEntries(granted.servers.map((id) => [id, entry(gatewayPath(id))]))
  if (!omp && granted.hasSkills) servers.skills = entry(skillsPath)
  return servers
}

export function forgetGrants(gateway: Gateway, address: string) {
  const principal = `agent:${address}`
  for (const grant of gateway.registry.grants())
    if (grant.principal === principal) gateway.registry.revoke(grant)
}

// terminal.run assigns the address. Only after it succeeds can the grants
// follow the session. Inherited defaults stay inherited across resumes.
export function bindGrants(
  gateway: Gateway,
  address: string,
  previous?: string | null,
  selected?: ReturnType<typeof selection>,
) {
  if (previous === address || (!selected && !previous)) return
  const registry = gateway.registry
  const principal = `agent:${address}`
  registry.db.transaction(() => {
    if (previous) {
      for (const grant of registry.grants()) {
        if (grant.principal !== `agent:${previous}`) continue
        registry.set({ ...grant, principal })
        registry.revoke(grant)
      }
    } else if (selected) {
      const grant = (kind: GatewayGrant["kind"], target: string) =>
        registry.set({ principal, kind, target, tools: null })
      for (const id of selected.servers) grant("server", id)
      for (const name of selected.skills) grant("skill", name)
    }
  })()
}
