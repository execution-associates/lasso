// The rules over terminals and bots that every view shares: what needs the
// person, what works, what is quiet, how a terminal is named and grouped.
import { type Bot, Fleet, kindLabel, parseQuestion, type Question, Terminal } from "@lasso/protocol"
import { type Ask, askMs, openAsks, pressing } from "./chat.ts"
import type { AskQuestion } from "./world.ts"

export { Fleet, Terminal }

/** The part of the world these rules read: terminals, and for bots the asks. */
export interface Fleetish {
  readonly terminals: ReadonlyArray<Terminal>
}
export interface Asking extends Fleetish {
  readonly asks: ReadonlyArray<Ask>
}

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

/** The machine a terminal is on, from its address (`laptop/t7`), or null for this one. */
export const machineOf = (address: string): string | null => {
  const slash = address.lastIndexOf("/")
  return slash > 0 ? address.slice(0, slash) : null
}

export const isBot = (terminal: Terminal): boolean => terminal.labels[kindLabel] === "bot"

/** The bot a terminal belongs to, by name. */
export const botOf = (terminal: Terminal): string | null =>
  isBot(terminal) ? (terminal.labels["lasso.bot"] ?? terminal.name) : null

/** A running bot's terminal. */
export const terminalOfBot = (
  terminals: ReadonlyArray<Terminal>,
  name: string,
): Terminal | undefined => terminals.find((terminal) => terminal.live && botOf(terminal) === name)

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

/** A group's name: the project label, else the folder's, then the machine when it is not this one. */
export const groupName = (
  machine: string | null,
  label: string | undefined,
  cwd: string | null,
): string => {
  const here = label ?? folderName(cwd)
  return machine === null ? here : `${here} · ${machine}`
}

/** A group's name: the project, and the machine when it is not this one. */
export const projectOf = (terminal: Terminal): string =>
  groupName(
    machineOf(terminal.address),
    terminal.labels["lasso.project"] || terminal.project || undefined,
    terminal.cwd,
  )

/**
 * The agent's id in URLs: its herdr name, else its address with the
 * machine's slash made a tilde, so it stays one path segment that needs no escaping.
 */
export const idOf = (terminal: Terminal): string =>
  terminal.name ?? terminal.address.replaceAll("/", "~")

export const titleOf = (terminal: Terminal): string =>
  terminal.title !== ""
    ? shellTitle(terminal.title)
    : (terminal.name ?? terminal.program ?? terminal.address)

/**
 * A shell's own title, "user@host: /some/long/path", is mostly noise: the
 * project and machine are shown beside it already. It reads as its path,
 * long ones by their last two folders.
 */
export const shellTitle = (title: string): string => {
  const prompt = /^[\w.-]+@[\w.-]+:\s*(.+)$/.exec(title)
  if (!prompt) return title
  const path = (prompt[1] ?? "").trim()
  const parts = path.split("/").filter((one) => one !== "")
  return path.length > 24 && parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path
}

/**
 * The title a row shows. A shell sitting in its project's own folder has the
 * project for a title, which the row's group or project label already says,
 * so it reads as its program instead.
 */
export const rowTitleOf = (terminal: Terminal): string => {
  const title = titleOf(terminal)
  const project = projectOf(terminal).split(" · ")[0] ?? ""
  const last =
    title
      .split("/")
      .filter((one) => one !== "")
      .at(-1) ?? title
  return title === "~" || (project !== "" && last === project)
    ? (terminal.program ?? "shell")
    : title
}

/** The programs that are coding agents, by their process name: Claude Code and Oh My Pi. */
export const agentPrograms: ReadonlySet<string> = new Set(["claude", "omp"])

/**
 * A plain terminal: a command or a shell, no agent in it. An agent lasso
 * started stays one when claude exits and its shell takes the foreground, so
 * its row stays where it was, ready for `claude -c`.
 */
/**
 * A shell or a command rather than an agent: labelled a terminal, or running a
 * program that is no agent. An agent whose claude has exited to its shell is a
 * terminal until an agent runs in it again (`claude -c`); only an unknown
 * program keeps a labelled agent an agent.
 */
export const isTerminal = (terminal: Terminal): boolean =>
  terminal.labels[kindLabel] === "terminal" ||
  (terminal.program !== null &&
    !agentPrograms.has(terminal.program) &&
    // An API-credits agent runs lasso's SDK runner, not claude: an agent until its shell is back.
    !(terminal.labels["lasso.harness"] === "claude-sdk" && !shellPrograms.has(terminal.program)) &&
    !isBot(terminal))

/** Login shells: what is in the foreground when nothing else runs. */
const shellPrograms: ReadonlySet<string> = new Set(["bash", "zsh", "sh", "fish", "dash", "nu"])

/**
 * The terminal a child was started from, by address: herdr-core's own
 * parent (an agent's `hc run --bg`), else the label lasso puts on the
 * splits it starts.
 */
export const parentOf = (terminal: Terminal): string | undefined =>
  terminal.parent ?? terminal.labels["lasso.parent"]

/** Who started a child: the person (lasso's split), or the agent itself. */
export const starterOf = (terminal: Terminal): "agent" | "you" => {
  const by = terminal.labels["lasso.by"]
  if (by === "agent" || by === "you") return by
  return terminal.parent ? "agent" : "you"
}

/** The live children of a terminal, oldest first. */
export const childrenOf = (world: Fleetish, address: string): ReadonlyArray<Terminal> =>
  world.terminals
    .filter((terminal) => terminal.live && parentOf(terminal) === address)
    .toSorted((a, b) => a.createdMs - b.createdMs)

/** Agents and plain terminals at the top level: what the rail and Now list. Children go with their parent. */
export const agents = (world: Fleetish): ReadonlyArray<Terminal> =>
  world.terminals.filter(
    (terminal) => terminal.live && !isBot(terminal) && parentOf(terminal) === undefined,
  )

/** The top-level terminals with an agent in them (Claude Code and the like). */
export const runningAgents = (world: Fleetish): ReadonlyArray<Terminal> =>
  agents(world).filter((terminal) => !isTerminal(terminal))

/** The top-level terminals with no agent in them: shells and commands. */
export const shells = (world: Fleetish): ReadonlyArray<Terminal> => agents(world).filter(isTerminal)

/** Any live terminal that is not a bot's, children included, by its id. */
/** By its id in URLs, or by its address in that form, the one a just-created agent is known by. */
export const agentById = (world: Fleetish, id: string): Terminal | undefined =>
  world.terminals.find(
    (terminal) =>
      terminal.live &&
      !isBot(terminal) &&
      (idOf(terminal) === id || terminal.address.replaceAll("/", "~") === id),
  )

/**
 * A finished terminal by its id, when nothing live answers to it: an agent
 * whose claude exited with no shell after it (older agents, a failed resume).
 * Closing one removes it, so a closed agent is never found here.
 */
export const endedById = (world: Fleetish, id: string): Terminal | undefined =>
  world.terminals.find(
    (terminal) =>
      !terminal.live &&
      !isBot(terminal) &&
      (idOf(terminal) === id || terminal.address.replaceAll("/", "~") === id),
  )

const oldestFirst = (a: Terminal, b: Terminal) => (a.statusMs ?? 0) - (b.statusMs ?? 0)

/** Agents blocked on the person, the longest wait first. */
export const asking = (world: Fleetish): ReadonlyArray<Terminal> =>
  agents(world)
    .filter((terminal) => attention(terminal) === "needs-you")
    .toSorted(oldestFirst)

/** The turn each finished terminal was at when the person last looked, by address. */
export type Seen = Readonly<Record<string, number>>

/** Agents that ended a turn the person has not looked at. */
export const finished = (world: Fleetish, seen: Seen): ReadonlyArray<Terminal> =>
  agents(world)
    .filter(
      (terminal) =>
        (attention(terminal) === "done" || attention(terminal) === "error") &&
        seen[terminal.address] !== terminal.turn,
    )
    .toSorted(oldestFirst)

export const working = (world: Fleetish): ReadonlyArray<Terminal> =>
  agents(world).filter((terminal) => attention(terminal) === "working")

export const quiet = (world: Fleetish, seen: Seen): ReadonlyArray<Terminal> => {
  const busy = new Set([...asking(world), ...finished(world, seen), ...working(world)])
  return agents(world).filter((terminal) => !busy.has(terminal))
}

/** One thing that needs the person: an agent's dialog or a bot's ask. */
export type Waiting =
  | { readonly kind: "agent"; readonly terminal: Terminal; readonly at: number }
  | { readonly kind: "ask"; readonly ask: Ask; readonly at: number }

const minute = 60_000

/**
 * Everything that needs the person, the longest wait first. Within one
 * minute, a bot's ask about money, people or a permission goes first.
 */
export const waiting = (world: Asking): ReadonlyArray<Waiting> => {
  const all: Array<Waiting> = [
    ...asking(world).map((terminal): Waiting => ({
      kind: "agent",
      terminal,
      at: terminal.statusMs ?? 0,
    })),
    ...openAsks(world.asks).map((ask): Waiting => ({ kind: "ask", ask, at: askMs(ask) })),
  ]
  const rank = (one: Waiting) => (one.kind === "ask" && pressing(one.ask) ? 0 : 1)
  return all.toSorted(
    (a, b) =>
      Math.floor(a.at / minute) - Math.floor(b.at / minute) || rank(a) - rank(b) || a.at - b.at,
  )
}

/** How many things need the person: open dialogs and open asks. */
export const needsCount = (world: Asking): number => waiting(world).length

export const questionOf = (terminal: Terminal): Question | undefined =>
  attention(terminal) === "needs-you" && terminal.status?.kind === "question"
    ? parseQuestion(terminal.status.msg)
    : undefined

/**
 * Every question an agent is blocked on: the dialog's full set, which lasso
 * reads from the session's transcript, else the one herdr-core's status carries.
 */
export const questionsOf = (terminal: Terminal): ReadonlyArray<AskQuestion> => {
  if (attention(terminal) !== "needs-you" || terminal.status?.kind !== "question") return []
  const all = terminal.status.questions
  if (all && all.length > 0) return all
  const question = questionOf(terminal)
  return question
    ? [
        {
          header: "Question",
          text: question.text,
          options: question.options,
          multi: false,
        },
      ]
    : []
}

/** What Claude Code's status says while its "trust this folder" dialog is up. */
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
    ? (terminal.status.msg ?? "a tool")
    : undefined

/**
 * Whether the terminal can be parked: an agent lasso started, and not in the
 * middle of a turn. A bot is kept running, and a foreign terminal is not lasso's to end.
 */
export const parkable = (terminal: Terminal): boolean =>
  terminal.live && terminal.labels[kindLabel] === "agent" && attention(terminal) !== "working"

/** Whether lasso started the terminal, and so may close it. */
export const startedByLasso = (terminal: Terminal): boolean => kindLabel in terminal.labels

/** The status line under an agent's title. */
export const statusLine = (terminal: Terminal): string => {
  const question = questionOf(terminal)
  if (question) return question.text
  if (asksTrust(terminal)) return "Asks to trust its folder"
  const permission = permissionOf(terminal)
  if (permission) return `Wants to run ${permission}`
  if (attention(terminal) === "needs-you") return terminal.status?.msg ?? "Waiting for you"
  if (isTerminal(terminal) && attention(terminal) === "quiet") {
    return terminal.labels["lasso.command"] || terminal.program || "Shell"
  }
  switch (attention(terminal)) {
    case "working":
      return terminal.status?.msg ?? "Working"
    case "done":
      return terminal.status?.msg ?? "Finished"
    case "error":
      return terminal.status?.msg ?? "Stopped on an error"
    default:
      return agentPrograms.has(terminal.program ?? "") ? "Idle, waiting for a prompt" : "Shell"
  }
}

/** How the agents are listed: most urgent first, or under their projects. */
export type AgentOrder = "priority" | "grouped"

/**
 * How urgent an agent is: 0 needs you (a dialog, or an error), 1 working,
 * 2 finished a turn the person has not looked at, 3 idle.
 */
export const urgencyOf = (terminal: Terminal, seen: Seen): number => {
  const kind = attention(terminal)
  if (kind === "needs-you") return 0
  if (kind === "working") return 1
  if ((kind === "done" || kind === "error") && seen[terminal.address] !== terminal.turn) return 2
  return 3
}

/** The agents flat, by urgency, then the most recent activity first. */
export const byPriority = (
  terminals: ReadonlyArray<Terminal>,
  seen: Seen,
): ReadonlyArray<Terminal> =>
  terminals.toSorted(
    (a, b) =>
      urgencyOf(a, seen) - urgencyOf(b, seen) ||
      (b.statusMs ?? b.createdMs) - (a.statusMs ?? a.createdMs),
  )

/**
 * Agents by project, in the order their projects first appear, home shells
 * last; this machine's groups first, then each other machine's, by name.
 * Every group names its machine, this one as `core` (its hostname).
 */
export const byProject = (
  terminals: ReadonlyArray<Terminal>,
  core = "",
): ReadonlyArray<{
  readonly name: string
  readonly machine: string | null
  readonly terminals: ReadonlyArray<Terminal>
}> => {
  const groups = new Map<string, Array<Terminal>>()
  for (const terminal of terminals) {
    const name = projectOf(terminal)
    const group = groups.get(name)
    if (group) group.push(terminal)
    else groups.set(name, [terminal])
  }
  return [...groups]
    .map(([name, list]) => {
      const machine = machineOf(list[0]!.address)
      return {
        name: machine === null && core !== "" ? `${name} · ${core}` : name,
        machine,
        home: name === "~" || name.startsWith("~ · "),
        terminals: list,
      }
    })
    .toSorted(
      (a, b) =>
        Number(a.machine !== null) - Number(b.machine !== null) ||
        (a.machine ?? "").localeCompare(b.machine ?? "") ||
        Number(a.home) - Number(b.home),
    )
    .map(({ name, machine, terminals: list }) => ({ name, machine, terminals: list }))
}

/** Groups in machine order, this machine's first, keeping their order within each. */
export const byMachine = <G extends { readonly machine: string | null }>(
  groups: ReadonlyArray<G>,
): ReadonlyArray<G> =>
  groups.toSorted(
    (a, b) =>
      Number(a.machine !== null) - Number(b.machine !== null) ||
      (a.machine ?? "").localeCompare(b.machine ?? ""),
  )

export type BotState = "running" | "stopped" | "needs-you" | "starting"

export const botState = (world: Asking, bot: Bot): BotState => {
  const terminal = terminalOfBot(world.terminals, bot.name)
  // Whether it runs comes first: a stopped bot with open asks is still stopped,
  // so its header offers Start (its asks show on their own).
  if (bot.held || (bot.terminal === null && terminal === undefined)) {
    return bot.held ? "stopped" : bot.autostart ? "starting" : "stopped"
  }
  if (openAsks(world.asks).some((ask) => ask.bot === bot.name)) return "needs-you"
  if (terminal && attention(terminal) === "needs-you") return "needs-you"
  if (bot.status?.state === "starting") return "starting"
  return "running"
}

export const unreadOf = (
  world: {
    readonly threads: ReadonlyArray<{
      readonly id: string
      readonly bot: string
      readonly archived: boolean
    }>
    readonly unread: Readonly<Record<string, number>>
  },
  bot: string,
): number =>
  world.threads
    .filter((thread) => thread.bot === bot && !thread.archived)
    .reduce((sum, thread) => sum + (world.unread[thread.id] ?? 0), 0)

/** Where a bot runs, as a person says it: its machine's name. */
export const whereOf = (bot: Bot, core: string): string => bot.machine ?? (core || "this machine")

/**
 * How lasso reaches a machine, in words: `via ssh <target>`, or the command
 * it was added with. Null for this machine or one lasso does not know.
 */
export const reachOf = (
  machine: string | null,
  machines: ReadonlyArray<{
    readonly name: string
    readonly target: string
    readonly via: boolean
  }>,
): string | null => {
  if (machine === null) return null
  const found = machines.find((one) => one.name === machine)
  if (!found) return null
  return found.via ? `via ${found.target}` : `via ssh ${found.target}`
}

/** The mark that looking at a terminal makes, or undefined when its turn is seen already. */
export const unseen = (
  terminals: ReadonlyArray<Terminal>,
  seen: Seen,
  address: string,
): { readonly terminal: string; readonly turn: number } | undefined => {
  const terminal = terminals.find((one) => one.address === address)
  return terminal && seen[address] !== terminal.turn
    ? { terminal: address, turn: terminal.turn }
    : undefined
}
