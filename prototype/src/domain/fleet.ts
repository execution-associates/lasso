// The rules over terminals and bots that every view shares. Adapted from
// packages/ui/src/domain/fleet.ts; the names match so the port is direct.
import { kindLabel, parseQuestion, type Question, type Terminal, type Bot } from "../protocol.ts"
import type { Ask } from "./parley.ts"
import type { AskQuestion, World } from "./world.ts"

/** What the mark beside a terminal says. */
export type Attention = "needs-you" | "working" | "done" | "error" | "quiet"

export const attention = (terminal: Terminal): Attention => {
  switch (terminal.status?.state) {
    case "blocked":
      return "needs-you"
    case "working":
      return "working"
    case "done":
      return "done"
    case "error":
      return "error"
    default:
      return "quiet"
  }
}

/** The machine a terminal is on, from its address (`minime/t7`), or null for this one. */
export const machineOf = (address: string): string | null => {
  const slash = address.lastIndexOf("/")
  return slash > 0 ? address.slice(0, slash) : null
}

export const isBot = (terminal: Terminal): boolean => terminal.labels[kindLabel] === "bot"

/** A home folder's name would only be a user's, so it is `~`. */
const homeFolder = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)\/?$/

export const folderName = (cwd: string | null): string => {
  if (cwd === null || homeFolder.test(cwd)) return "~"
  return (
    cwd
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? "/"
  )
}

/** A group's name: the project, and the machine when it is not this one. */
export const projectOf = (terminal: Terminal): string => {
  const here = terminal.labels["lasso.project"] ?? folderName(terminal.cwd)
  const machine = machineOf(terminal.address)
  return machine === null ? here : `${here} · ${machine}`
}

/** The agent's id in URLs: its herdr name. */
export const idOf = (terminal: Terminal): string => terminal.name ?? terminal.address

export const titleOf = (terminal: Terminal): string =>
  terminal.title !== "" ? terminal.title : (terminal.program ?? terminal.address)

/** A plain terminal: a command or a shell, no agent in it. */
export const isTerminal = (terminal: Terminal): boolean => terminal.labels[kindLabel] === "terminal"

/** The terminal a child was started from (`hc run --bg` inside it), by address. */
export const parentOf = (terminal: Terminal): string | undefined => terminal.labels["lasso.parent"]

/** Who started a child: the agent itself, or the person. */
export const starterOf = (terminal: Terminal): "agent" | "you" =>
  terminal.labels["lasso.by"] === "agent" ? "agent" : "you"

/** The live children of a terminal, oldest first. */
export const childrenOf = (world: World, address: string): ReadonlyArray<Terminal> =>
  world.terminals.filter((terminal) => terminal.live && parentOf(terminal) === address)

/** Agents and plain terminals at the top level: what the rail and Now list. Children go with their parent. */
export const agents = (world: World): ReadonlyArray<Terminal> =>
  world.terminals.filter(
    (terminal) => terminal.live && !isBot(terminal) && parentOf(terminal) === undefined,
  )

/** Any live terminal that is not a bot's, children included, by its id. */
export const agentById = (world: World, id: string): Terminal | undefined =>
  world.terminals.find((terminal) => terminal.live && !isBot(terminal) && idOf(terminal) === id)

const oldestFirst = (a: Terminal, b: Terminal) => (a.statusMs ?? 0) - (b.statusMs ?? 0)

/** Agents blocked on the person, the longest wait first. */
export const asking = (world: World): ReadonlyArray<Terminal> =>
  agents(world)
    .filter((terminal) => attention(terminal) === "needs-you")
    .toSorted(oldestFirst)

export type Seen = Readonly<Record<string, number>>

/** Agents that ended a turn the person has not looked at. */
export const finished = (world: World, seen: Seen): ReadonlyArray<Terminal> =>
  agents(world)
    .filter(
      (terminal) =>
        (attention(terminal) === "done" || attention(terminal) === "error") &&
        seen[terminal.address] !== terminal.turn,
    )
    .toSorted(oldestFirst)

export const working = (world: World): ReadonlyArray<Terminal> =>
  agents(world).filter((terminal) => attention(terminal) === "working")

export const quiet = (world: World, seen: Seen): ReadonlyArray<Terminal> => {
  const busy = new Set([...asking(world), ...finished(world, seen), ...working(world)])
  return agents(world).filter((terminal) => !busy.has(terminal))
}

export const openAsks = (world: World): ReadonlyArray<Ask> =>
  world.asks.filter((ask) => ask.state === "open")

/** One thing that needs the person: an agent's dialog or a bot's ask. */
export type Waiting =
  | { readonly kind: "agent"; readonly terminal: Terminal; readonly at: number }
  | { readonly kind: "ask"; readonly ask: Ask; readonly at: number }

/** Everything that needs the person, oldest first. */
export const waiting = (world: World): ReadonlyArray<Waiting> =>
  [
    ...asking(world).map((terminal): Waiting => ({
      kind: "agent",
      terminal,
      at: terminal.statusMs ?? 0,
    })),
    ...openAsks(world).map((ask): Waiting => ({
      kind: "ask",
      ask,
      at: Date.parse(ask.created_at),
    })),
  ].toSorted((a, b) => a.at - b.at)

export const questionOf = (terminal: Terminal): Question | undefined =>
  attention(terminal) === "needs-you" && terminal.status?.kind === "question"
    ? parseQuestion(terminal.status.msg)
    : undefined

/**
 * Every question an agent is blocked on: the dialog's full set when the mock
 * holds one, else the single question its status carries.
 */
export const questionsOf = (world: World, terminal: Terminal): ReadonlyArray<AskQuestion> => {
  const question = questionOf(terminal)
  if (!question) return []
  const held = world.details[terminal.address]?.questions
  return held && held.length > 0
    ? held
    : [{ header: "Question", text: question.text, options: question.options, multi: false }]
}

export const trustMessage = "trust this folder"

export const asksTrust = (terminal: Terminal): boolean =>
  attention(terminal) === "needs-you" &&
  terminal.status?.kind === "permission" &&
  terminal.status.msg === trustMessage

/** The tool call a permission dialog is about: `Bash(rm -rf build)`. */
export const permissionOf = (terminal: Terminal): string | undefined =>
  attention(terminal) === "needs-you" &&
  terminal.status?.kind === "permission" &&
  terminal.status.msg !== trustMessage
    ? (terminal.status.msg ?? undefined)
    : undefined

export const parkable = (terminal: Terminal): boolean =>
  terminal.live && terminal.labels[kindLabel] === "agent" && attention(terminal) !== "working"

/** The status line under an agent's title. */
export const statusLine = (terminal: Terminal, step: string | undefined): string => {
  const question = questionOf(terminal)
  if (question) return question.text
  if (asksTrust(terminal)) return "Asks to trust its folder"
  const permission = permissionOf(terminal)
  if (permission) return `Wants to run ${permission}`
  if (isTerminal(terminal)) return terminal.labels["lasso.command"] || "Login shell"
  switch (attention(terminal)) {
    case "working":
      return step ?? terminal.status?.msg ?? "Working"
    case "done":
      return terminal.status?.msg ?? "Finished"
    case "error":
      return terminal.status?.msg ?? "Stopped on an error"
    default:
      return terminal.program === "claude" ? "Idle, waiting for a prompt" : "Shell"
  }
}

/** Agents by project, in the order their projects first appear. */
export const byProject = (
  terminals: ReadonlyArray<Terminal>,
): ReadonlyArray<{ readonly name: string; readonly terminals: ReadonlyArray<Terminal> }> => {
  const groups = new Map<string, Array<Terminal>>()
  for (const terminal of terminals) {
    const name = projectOf(terminal)
    const group = groups.get(name)
    if (group) group.push(terminal)
    else groups.set(name, [terminal])
  }
  // The home shells go last: they belong to no project.
  return [...groups]
    .map(([name, list]) => ({ name, terminals: list }))
    .toSorted((a, b) => Number(a.name === "~") - Number(b.name === "~"))
}

export type BotState = "running" | "stopped" | "needs-you" | "starting"

export const botState = (world: World, bot: Bot): BotState => {
  if (openAsks(world).some((ask) => ask.bot === bot.name)) return "needs-you"
  if (bot.held || bot.terminal === null) return "stopped"
  if (bot.status?.state === "starting") return "starting"
  return "running"
}

export const unreadOf = (world: World, bot: string): number =>
  world.threads
    .filter((thread) => thread.bot === bot && !thread.archived)
    .reduce((sum, thread) => sum + (world.unread[thread.id] ?? 0), 0)

/** Where a bot runs, as a person says it. */
export const whereOf = (bot: Bot): string =>
  bot.sandbox ? `sandbox ${bot.machine ?? `lasso-bot-${bot.name}`}` : (bot.machine ?? "titan")

/** How many things need the person: open dialogs, open asks, and unseen finished work. */
export const needsCount = (world: World): number => waiting(world).length
