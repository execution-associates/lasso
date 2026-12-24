import { workingFor, type Terminal } from "@throne/protocol"
import { machineOf } from "./changes.ts"
import type { PageOwner } from "./pages.ts"

export function ownerIdentity(t: Terminal) {
  return t.labels["throne.shareOwner"] ?? JSON.stringify([t.address, t.createdMs])
}
export function pageOwnerAt(
  terminals: readonly Terminal[],
  address: string,
): PageOwner | undefined {
  const found = terminals.find((one) => one.live && one.address === address)
  if (!found) return undefined
  // A split shares its parent's pane. An agent working for another has its own.
  const parent = workingFor(found) ? undefined : found.labels["throne.parent"]
  const owner = (parent && terminals.find((one) => one.live && one.address === parent)) || found
  const bot =
    owner.labels["throne.kind"] === "bot" ? (owner.labels["throne.bot"] ?? owner.name) : null
  return {
    page: bot ? `bot:${bot}` : (owner.name ?? owner.address.replaceAll("/", "~")),
    address: owner.address,
    title: bot ?? (owner.title || owner.name || owner.address),
    identity: bot ? `bot:${bot}` : ownerIdentity(owner),
    machine: machineOf(owner.address) ?? null,
    cwd: owner.cwd ?? null,
  }
}

export function pageAddress(
  terminals: readonly Terminal[],
  page: string,
  opener?: string,
): string | undefined {
  const owns = (one: Terminal) => {
    if (!one.live || (one.program !== "claude" && one.program !== "omp")) return false
    const owner = pageOwnerAt(terminals, one.address)
    return owner?.address === one.address && owner.page === page
  }
  const preferred = terminals.find((one) => one.address === opener)
  if (preferred && owns(preferred)) return preferred.address
  const matches = terminals.filter(owns)
  return matches.length === 1 ? matches[0]!.address : undefined
}

/**
 * The bot a terminal is, or works for however far down; null for an agent's or
 * the person's own; undefined when that cannot be told: the terminal, or one
 * it works for, is not there.
 */
export function botOfTerminal(
  terminals: readonly Terminal[],
  address: string,
): string | null | undefined {
  let at = terminals.find((one) => one.live && one.address === address)
  const seen = new Set<string>()
  while (at && !seen.has(at.address)) {
    seen.add(at.address)
    if (at.labels["throne.kind"] === "bot") return at.labels["throne.bot"] ?? at.name ?? undefined
    // An agent a bot started names the bot, not a terminal.
    const up: string | undefined = at.labels["throne.parent"] || at.parent || undefined
    if (up === undefined) return null
    if (up.startsWith("bot:")) return up.slice(4)
    at = terminals.find((one) => one.live && one.address === up)
  }
  return undefined
}
