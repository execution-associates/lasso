// Finding an agent the way a person names one: by its address (`t7`,
// `macmini/t2`), its herdr-core name, its bot, or a few words of its title
// ("the hello agent"), as a voice assistant passes them on. And the one row
// every agent tool answers with, so list_agents, get_agent and whoami agree.
import { hostname } from "node:os"
import { botParentOf, pageOf, parentOf, terminalKind, type Terminal } from "@throne/protocol"
import { ActionError } from "./actions.ts"
import { publicHostname } from "./cloudflare.ts"
import { channelsFromLabels } from "./dev-channels.ts"

/** The machine a terminal runs on: null for this one. */
export const machineOfAddress = (address: string): string | null =>
  address.includes("/") ? address.slice(0, address.indexOf("/")) : null

/** This machine's own names: what a caller may say for it. */
export const thisMachineNames = (): ReadonlyArray<string> => {
  const own = hostname().toLowerCase()
  return ["", "local", "localhost", own, own.split(".")[0] ?? own]
}

/** A machine argument as herdr-core takes it: null for this one. */
export const machineArg = (machine: string | null | undefined): string | null => {
  const clean = (machine ?? "").trim()
  return thisMachineNames().includes(clean.toLowerCase()) ? null : clean
}

/**
 * The link that opens a terminal's page (a bot's its bot page), at the public
 * hostname in throne's Cloudflare Access settings; no `url` when it has none.
 */
export const linkTo = (terminal: Pick<Terminal, "address" | "name" | "labels">) => {
  const host = publicHostname(process.env)
  return host ? { url: `https://${host}${pageOf(terminal as Terminal)}` } : {}
}

/** The link to an agent only just started, which the fleet may not list yet. */
export const linkToNew = (address: string | null) =>
  address === null ? {} : linkTo({ address, name: null, labels: {} })

/** One agent as every agent tool answers it. */
/** A fork's labels: the session it was forked from, the terminal that ran it, and (Claude Code) its own session's id. */
export const forkOfLabel = "throne.forkOf"
export const forkFromLabel = "throne.forkFrom"
export const forkSessionLabel = "throne.forkSession"

/** What a fork is told before its prompt, in its first turn. */
export const forkNote = (source: Terminal, task = true): string =>
  `[throne] You are a fork. Throne started you as a new agent in a terminal of your own from a copy of ${source.title ? `"${source.title}" (${source.address})` : source.address}'s session: the conversation above is that agent's, up to the moment it forked you, and it goes on separately. Any tool call left unfinished above was its own. ${task ? "Your task follows." : "Do nothing yet: say in one line that you are a fork and wait for your task."}`

/** Where an agent was forked from, when it was. */
const forkOf = (terminal: Terminal) => {
  const session = terminal.labels[forkOfLabel]
  if (session === undefined) return null
  return {
    session,
    from: terminal.labels[forkFromLabel] ?? null,
    own_session: terminal.labels[forkSessionLabel] ?? null,
  }
}

export function agentEntry(terminal: Terminal) {
  const { entries: channels, mcpConfig } = channelsFromLabels(terminal.labels)
  return {
    address: terminal.address,
    ...linkTo(terminal),
    kind: terminalKind(terminal),
    machine: machineOfAddress(terminal.address) ?? hostname().split(".")[0],
    title: terminal.title || terminal.name || terminal.program || terminal.address,
    name: terminal.name,
    project: terminal.project ?? terminal.labels["throne.project"] ?? null,
    bot: terminal.labels["throne.bot"] ?? null,
    branch: terminal.labels["throne.branch"] ?? null,
    cwd: terminal.cwd,
    program: terminal.program,
    live: terminal.live,
    status: terminal.status?.state ?? null,
    waiting_on: terminal.status?.kind ?? null,
    summary: terminal.status?.msg ?? null,
    started_by_throne: "throne.kind" in terminal.labels,
    /** What it nests under in the sidebar: a terminal's address, or `bot:<name>` for a bot. */
    parent: parentOf(terminal) ?? null,
    /** The bot it works for, by name, when it nests under one. */
    parent_bot: botParentOf(terminal) ?? null,
    /** Forked from another's session (create_agent's fork): that session, and the terminal that ran it. */
    fork: forkOf(terminal),
    /** Development channels it was launched with, and the MCP config file given for them. */
    ...(channels.length > 0 ? { channels } : {}),
    ...(mcpConfig ? { mcp_config: mcpConfig } : {}),
  }
}

/** Words that name no agent in particular: "the", "agent", "my". */
const filler = new Set([
  "a",
  "an",
  "the",
  "my",
  "that",
  "this",
  "one",
  "agent",
  "agents",
  "terminal",
  "bot",
  "on",
  "in",
  "called",
  "named",
])

const words = (text: string): ReadonlyArray<string> =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")

const haystack = (terminal: Terminal): string =>
  words(
    [
      terminal.title,
      terminal.name ?? "",
      terminal.labels["throne.bot"] ?? "",
      terminal.project ?? "",
      terminal.labels["throne.branch"] ?? "",
      terminal.cwd?.split("/").pop() ?? "",
    ].join(" "),
  ).join(" ")

const describe = (terminal: Terminal): string => {
  const entry = agentEntry(terminal)
  return `${entry.address} (${entry.title}${entry.live ? "" : ", ended"})`
}

/**
 * The one terminal a query names, or a refusal that says why: none, or which
 * several it could be. A machine narrows the search to that machine's
 * terminals; a bare address there is that machine's (`t2` on macmini is
 * `macmini/t2`). Live terminals win over ended ones, agents over shells.
 */
export function findAgent(
  terminals: ReadonlyArray<Terminal>,
  query: string,
  machine?: string | null,
): Terminal {
  const asked = query.trim()
  if (asked === "") throw new ActionError("say which agent: its name or address")
  const on = machine === undefined ? undefined : machineArg(machine)
  const here = (terminal: Terminal) => on === undefined || machineOfAddress(terminal.address) === on
  const pool = terminals.filter(here)
  const full = on && !asked.includes("/") ? `${on}/${asked}` : asked

  const exact = pool.find((one) => one.address === full || one.address === asked)
  if (exact) return exact
  const lower = asked.toLowerCase()
  const named = pool.filter(
    (one) =>
      one.name?.toLowerCase() === lower ||
      one.labels["throne.bot"]?.toLowerCase() === lower ||
      one.title.toLowerCase() === lower,
  )
  const pick = (found: ReadonlyArray<Terminal>): Terminal | undefined => {
    if (found.length === 1) return found[0]
    if (found.length === 0) return undefined
    const live = found.filter((one) => one.live)
    if (live.length === 1) return live[0]
    const agents = (live.length > 0 ? live : found).filter(
      (one) => terminalKind(one) !== "terminal",
    )
    if (agents.length === 1) return agents[0]
    const shown = (agents.length > 0 ? agents : live.length > 0 ? live : found).slice(0, 8)
    throw new ActionError(
      `"${asked}" could be ${shown.length} agents: ${shown.map(describe).join("; ")}. Say which one, by its address.`,
    )
  }
  const byName = pick(named)
  if (byName) return byName

  const wanted = words(asked).filter((word) => !filler.has(word))
  if (wanted.length > 0) {
    const phrase = wanted.join(" ")
    const byPhrase = pick(pool.filter((one) => haystack(one).includes(phrase)))
    if (byPhrase) return byPhrase
    const byWords = pick(
      pool.filter((one) => {
        const hay = ` ${haystack(one)} `
        return wanted.every((word) => hay.includes(word))
      }),
    )
    if (byWords) return byWords
  }
  throw new ActionError(
    `no agent matches "${asked}"${on ? ` on ${on}` : ""}; list_agents shows them`,
    404,
  )
}

/**
 * A screen as a voice assistant reads it: the blank lines and the rules a
 * terminal UI draws between its parts left out, so what is said comes first.
 */
export function plainScreen(text: string): string {
  const out: Array<string> = []
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+$/, "")
    if (line.trim() === "" || /^[\s─━═╭╮╰╯┌┐└┘▔▁╌╍┄┅]{3,}$/.test(line)) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("")
      continue
    }
    out.push(line)
  }
  while (out[0] === "") out.shift()
  while (out[out.length - 1] === "") out.pop()
  return out.join("\n")
}
