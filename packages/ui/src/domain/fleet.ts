// The rules over terminals and bots that every view shares: what needs the
// person, what works, what is quiet, how a terminal is named and grouped.
// What needs the person is the Inbox's rule, shared with the server's push
// gate (@throne/protocol's inbox.ts).
import {
  attention,
  type Attention,
  type Bot,
  Fleet,
  agentPrograms,
  inboxItems,
  type InboxItem,
  isBot,
  isTerminal,
  kindLabel,
  parentOf,
  parseQuestion,
  permissionCall,
  type Question,
  Terminal,
  trustMessage,
  workingFor,
} from "@throne/protocol"
import { type Ask, openAsks } from "./chat.ts"
import type { AskQuestion } from "./world.ts"

export {
  agentPrograms,
  attention,
  Fleet,
  isBot,
  isTerminal,
  parentOf,
  Terminal,
  trustMessage,
  workingFor,
}
export type { Attention }

/** The part of the world these rules read: terminals, and for bots the asks. */
export interface Fleetish {
  readonly terminals: ReadonlyArray<Terminal>
  /** Agents whose dialog was answered here while herdr-core still reports it (World's `answering`). */
  readonly answering?: ReadonlyArray<string> | undefined
}

/** Whether the person answered this agent's dialog here and herdr-core has not moved on yet. */
export const answeredHere = (world: Fleetish, terminal: Terminal): boolean =>
  world.answering?.includes(terminal.address) === true
export interface Asking extends Fleetish {
  readonly asks: ReadonlyArray<Ask>
  readonly bots?: ReadonlyArray<Bot>
}

/** The machine a terminal is on, from its address (`laptop/t7`), or null for this one. */
export const machineOf = (address: string): string | null => {
  const slash = address.lastIndexOf("/")
  return slash > 0 ? address.slice(0, slash) : null
}

/** The bot a terminal belongs to, by name. */
export const botOf = (terminal: Terminal): string | null =>
  isBot(terminal) ? (terminal.labels["throne.bot"] ?? terminal.name) : null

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
    terminal.labels["throne.project"] || terminal.project || undefined,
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
 * so it reads as its program instead. An agent always keeps its name, even one
 * named for its project: the name matters more than the harness.
 */
export const rowTitleOf = (terminal: Terminal): string => {
  const title = titleOf(terminal)
  if (!isTerminal(terminal)) return title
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

/**
 * What a row shows beside its title: the project, or, when the title already
 * says the project, the agent's program (its harness) instead.
 */
export const besideTitleOf = (terminal: Terminal, title: string): string => {
  const project = projectOf(terminal)
  return project.split(" · ")[0] === title && !isTerminal(terminal)
    ? (terminal.program ?? project)
    : project
}

/** Who started a child: the person (throne's split), or the agent itself. */
export const starterOf = (terminal: Terminal): "agent" | "you" => {
  const by = terminal.labels["throne.by"]
  if (by === "agent" || by === "you") return by
  return terminal.parent ? "agent" : "you"
}

/**
 * Everything nested under a terminal in the sidebar, oldest first: its splits,
 * and the agents working for it (create_agent's parent).
 */
export const nestedOf = (world: Fleetish, address: string): ReadonlyArray<Terminal> =>
  world.terminals
    .filter((terminal) => terminal.live && parentOf(terminal) === address)
    .toSorted((a, b) => a.createdMs - b.createdMs)

/**
 * A terminal's splits, oldest first: the children shown as tabs on its page and
 * closed with it. An agent working for it has a page of its own and outlives it.
 */
export const childrenOf = (world: Fleetish, address: string): ReadonlyArray<Terminal> =>
  nestedOf(world, address).filter((terminal) => !workingFor(terminal))

/** Agents and plain terminals at the top level: what the rail and Now list. Children go with their parent. */
export const agents = (world: Fleetish): ReadonlyArray<Terminal> =>
  world.terminals.filter(
    (terminal) => terminal.live && !isBot(terminal) && parentOf(terminal) === undefined,
  )

/**
 * Every agent and plain terminal that is its own: the top level and the agents
 * working for another (create_agent's parent), never a split. What needs the
 * person, works or ended a turn, wherever the sidebar nests it.
 */
export const ownAgents = (world: Fleetish): ReadonlyArray<Terminal> =>
  world.terminals.filter(
    (terminal) =>
      terminal.live &&
      !isBot(terminal) &&
      (parentOf(terminal) === undefined || workingFor(terminal)),
  )

/** The top-level terminals with an agent in them (Claude Code and the like). */
export const runningAgents = (world: Fleetish): ReadonlyArray<Terminal> =>
  agents(world).filter((terminal) => !isTerminal(terminal))

/** The top-level terminals with no agent in them: shells and commands. */
export const shells = (world: Fleetish): ReadonlyArray<Terminal> => agents(world).filter(isTerminal)

/** Any live terminal that is not a bot's, children included, by its id. */
/** By its id in URLs, or by its address in that form, the one a just-created agent is known by. */
/** The agent or bot terminal a split hangs from, by its page's id: never a split itself. */
export const splitHostById = (world: Fleetish, id: string): Terminal | undefined =>
  world.terminals.find(
    (terminal) =>
      terminal.live &&
      (parentOf(terminal) === undefined || workingFor(terminal)) &&
      (idOf(terminal) === id || terminal.address.replaceAll("/", "~") === id),
  )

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
  ownAgents(world)
    .filter((terminal) => attention(terminal) === "needs-you")
    .toSorted(oldestFirst)

/** The turn each finished terminal was at when the person last looked, by address. */
export type Seen = Readonly<Record<string, number>>

/** Agents that ended a turn the person has not looked at. */
export const finished = (world: Fleetish, seen: Seen): ReadonlyArray<Terminal> =>
  ownAgents(world)
    .filter(
      (terminal) =>
        (attention(terminal) === "done" || attention(terminal) === "error") &&
        seen[terminal.address] !== terminal.turn,
    )
    .toSorted(oldestFirst)

export const working = (world: Fleetish): ReadonlyArray<Terminal> =>
  ownAgents(world).filter((terminal) => attention(terminal) === "working")

/** The rest: agents first, then plain terminals, each in the fleet's order. */
export const quiet = (world: Fleetish, seen: Seen): ReadonlyArray<Terminal> => {
  const busy = new Set([...asking(world), ...finished(world, seen), ...working(world)])
  const rest = ownAgents(world).filter((terminal) => !busy.has(terminal))
  return [
    ...rest.filter((terminal) => !isTerminal(terminal)),
    ...rest.filter((terminal) => isTerminal(terminal)),
  ]
}

/** One thing that needs the person: an agent's dialog, a bot's ask, a bot that is down. */
export type Waiting = InboxItem<Ask, Bot>

/**
 * Everything that needs the person, the longest wait first: the Inbox, by
 * the rule the server's notifications obey too.
 */
export const waiting = (world: Asking): ReadonlyArray<Waiting> =>
  inboxItems(world).filter((item) => item.kind !== "agent" || !answeredHere(world, item.terminal))

/** How many things need the person: open dialogs and open asks, all of them. */
export const needsCount = (world: Asking): number => waiting(world).length

export const questionOf = (terminal: Terminal): Question | undefined =>
  attention(terminal) === "needs-you" && terminal.status?.kind === "question"
    ? parseQuestion(terminal.status.msg)
    : undefined

/**
 * Every question an agent is blocked on: the dialog's full set, which throne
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

export const asksTrust = (terminal: Terminal): boolean =>
  attention(terminal) === "needs-you" &&
  terminal.status?.kind === "permission" &&
  terminal.status.msg === trustMessage

/** The tool call a permission dialog is about: `Bash(rm -rf build)`. */
export const permissionOf = (terminal: Terminal): string | undefined =>
  attention(terminal) === "needs-you" &&
  terminal.status?.kind === "permission" &&
  terminal.status.msg !== trustMessage
    ? (terminal.status.msg ?? (terminal.program === "omp" ? undefined : "a tool"))
    : undefined

/** What a permission dialog asks the person to allow, as the card shows it. */
export interface PermissionAsked {
  /** The dialog's own question: "Do you want to create notes.txt?". */
  readonly question: string
  /** What asks: "Bash command", "Fetch · from the web-fetch agent". Empty when unknown. */
  readonly what: string
  /** What it would do: the command, the file, the URL. Empty when unknown. */
  readonly detail: string
}

/**
 * The permission an agent waits on, as the person reads it: the dialog as
 * its screen showed it, else the tool call its status names, else only that
 * it asks (its status named nothing, and the screen has not been read).
 */
export const permissionAsked = (terminal: Terminal): PermissionAsked | undefined => {
  if (permissionOf(terminal) === undefined) return undefined
  const dialog = terminal.status?.permission
  if (dialog) return { question: dialog.question, what: dialog.title, detail: dialog.body }
  const call = permissionCall(terminal.status?.msg)
  if (call === undefined) return { question: "Allow what it asks?", what: "", detail: "" }
  // `Bash(rm -rf build)` or `Bash: rm -rf build`: the tool, then what it does.
  const parts = /^([^(:]+?)(?:\((.*)\)|:\s+(.*))?$/s.exec(call)
  const tool = parts?.[1] ?? call
  const detail = parts?.[2] ?? parts?.[3] ?? ""
  return tool === "Bash"
    ? { question: "Allow this command?", what: "", detail: detail || call }
    : { question: `Allow ${tool}?`, what: "", detail }
}

/**
 * Whether the terminal can be parked: an agent throne started, and not in the
 * middle of a turn. A bot is kept running, and a foreign terminal is not throne's to end.
 */
export const parkable = (terminal: Terminal): boolean =>
  archivable(terminal) && attention(terminal) !== "working"

/**
 * Whether its session can be forked into a new agent nested under it
 * (create_agent's fork): a running Claude Code or omp agent or bot, never a
 * shell or an API-credits agent.
 */
export const forkable = (terminal: Terminal): boolean =>
  terminal.live && !isTerminal(terminal) && terminal.labels["throne.harness"] !== "claude-sdk"

/** Whether the terminal can be archived at all: an agent throne started, working or not (its header's Archive interrupts a turn). */
export const archivable = (terminal: Terminal): boolean =>
  terminal.live && terminal.labels[kindLabel] === "agent"

/** How ending it reads: an agent is deleted (Archive keeps one), a shell is closed. */
export const endLabel = (terminal: Terminal): "Delete" | "Close" =>
  terminal.labels[kindLabel] === "agent" ? "Delete" : "Close"

/** Whether throne started the terminal, and so may close it. */
export const startedByThrone = (terminal: Terminal): boolean => kindLabel in terminal.labels

/** The status line under an agent's title. */
export const statusLine = (terminal: Terminal): string => {
  const question = questionOf(terminal)
  if (question) return question.text
  if (asksTrust(terminal)) return "Asks to trust its folder"
  const permission = permissionOf(terminal)
  if (permission) {
    if (permission.trim().toLowerCase() === "approve plan") return "Asks to approve its plan"
    const call = permissionCall(permission)
    if (call) return `Wants to run ${call}`
    const dialog = terminal.status?.permission
    return dialog ? `Asks to allow: ${dialog.title}` : "Asks for your permission"
  }
  if (attention(terminal) === "needs-you") return terminal.status?.msg ?? "Waiting for you"
  if (isTerminal(terminal) && attention(terminal) === "quiet") {
    return terminal.labels["throne.command"] || terminal.program || "Shell"
  }
  switch (attention(terminal)) {
    case "working":
      return terminal.status?.msg ?? "Working"
    case "done":
      return terminal.status?.msg ?? "Finished"
    case "error":
      return terminal.status?.msg ?? "Stopped on an error"
    default: {
      if (!agentPrograms.has(terminal.program ?? "")) return "Shell"
      // herdr-core's word, or that it has none: throne does not call a silent agent idle.
      const word = terminal.status?.state
      if (word === undefined) return "No status yet"
      return word === "idle" ? "Idle, waiting for a prompt" : (terminal.status?.msg ?? word)
    }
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

/**
 * The mark a row shows, matching where the priority order puts it: a finished
 * turn the person has looked at reads as idle, as it ranks.
 */
export const markOf = (terminal: Terminal, seen: Seen): ReturnType<typeof attention> => {
  const kind = attention(terminal)
  return kind === "done" && seen[terminal.address] === terminal.turn ? "quiet" : kind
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

/** A bot's pin key; a terminal's is its address, which never holds a colon. */
export const botPin = (name: string): string => `bot:${name}`

/** One thing pinned to the sidebar: a bot, or an agent or plain terminal. */
export type Pinned =
  | { readonly key: string; readonly kind: "bot"; readonly bot: Bot }
  | { readonly key: string; readonly kind: "terminal"; readonly terminal: Terminal }

/**
 * What the person pinned, in their order: each pin as the bot or top-level
 * terminal it names. A pin of one that is not there (yet, or any more) shows nothing.
 */
export const pinnedOf = (
  world: Fleetish & { readonly bots: ReadonlyArray<Bot> },
  pins: ReadonlyArray<string>,
): ReadonlyArray<Pinned> => {
  const top = agents(world)
  return pins.flatMap((key): ReadonlyArray<Pinned> => {
    if (key.startsWith("bot:")) {
      const bot = world.bots.find((one) => one.name === key.slice(4))
      return bot ? [{ key, kind: "bot", bot }] : []
    }
    const terminal = top.find((one) => one.address === key)
    return terminal ? [{ key, kind: "terminal", terminal }] : []
  })
}

/**
 * The terminals the person pinned, in the order pinned, apart from the rest,
 * which keep their order. A pin of a terminal not among them shows nothing.
 */
export const pinnedApart = (
  terminals: ReadonlyArray<Terminal>,
  pins: ReadonlyArray<string>,
): { readonly pinned: ReadonlyArray<Terminal>; readonly rest: ReadonlyArray<Terminal> } => ({
  pinned: pins.flatMap((address) => terminals.filter((one) => one.address === address)),
  rest: terminals.filter((one) => !pins.includes(one.address)),
})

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

/** Where a bot runs, as a person says it: its machine's name. */
export const whereOf = (bot: Bot, core: string): string => bot.machine ?? (core || "this machine")

/**
 * How throne reaches a machine, in words: `via ssh <target>`, or the command
 * it was added with. Null for this machine or one throne does not know.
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
