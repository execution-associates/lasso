import { Fleet, kindLabel, parseQuestion, type Question, Terminal } from "@lasso/protocol"

export { Fleet, Terminal }

/** What the dot beside a terminal says. */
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

/** The machine a terminal is on, from its address (`machine/t7`), or null for this one. */
export const machineOf = (address: string): string | null => {
  const slash = address.lastIndexOf("/")
  return slash > 0 ? address.slice(0, slash) : null
}

/** A home folder, whoever's it is: its name would only be a user's. */
const homeFolder = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)\/?$/

/** A folder as a group's name: `~` for a home folder (or one not known), else its last part. */
export const folderName = (cwd: string | null): string => {
  if (cwd === null || homeFolder.test(cwd)) return "~"
  return (
    cwd
      .split("/")
      .filter((part) => part !== "")
      .at(-1) ?? "/"
  )
}

/**
 * A group's name: the project label, else the folder's. On another machine
 * the machine's name comes first, so its terminals never join this one's.
 */
export const groupName = (
  machine: string | null,
  label: string | undefined,
  cwd: string | null,
): string => {
  const here = label ?? folderName(cwd)
  return machine === null ? here : `${machine} · ${here}`
}

/** The project a terminal belongs to: its label, else its folder's name. Bots are a group of their own. */
export const projectOf = (terminal: Terminal): string =>
  terminal.labels[kindLabel] === "bot"
    ? "bots"
    : groupName(machineOf(terminal.address), terminal.labels["lasso.project"], terminal.cwd)

export const titleOf = (terminal: Terminal): string =>
  terminal.name ?? (terminal.title !== "" ? terminal.title : (terminal.program ?? terminal.address))

/** Whether the terminal is a bot's: a long-lived session lasso keeps running. */
export const isBot = (terminal: Terminal): boolean => terminal.labels[kindLabel] === "bot"

/** The bot a terminal belongs to, by name. */
export const botOf = (terminal: Terminal): string | null =>
  isBot(terminal) ? (terminal.labels["lasso.bot"] ?? terminal.name) : null

/** A running bot's terminal. */
export const terminalOfBot = (
  terminals: ReadonlyArray<Terminal>,
  name: string,
): Terminal | undefined => terminals.find((terminal) => terminal.live && botOf(terminal) === name)

export interface Project {
  readonly name: string
  readonly terminals: ReadonlyArray<Terminal>
}

export const byProject = (terminals: ReadonlyArray<Terminal>): ReadonlyArray<Project> => {
  const groups = new Map<string, Array<Terminal>>()
  for (const terminal of terminals) {
    if (!terminal.live) continue
    const name = projectOf(terminal)
    const group = groups.get(name)
    if (group) group.push(terminal)
    else groups.set(name, [terminal])
  }
  return [...groups].map(([name, list]) => ({ name, terminals: list }))
}

/** The turn each finished terminal was at when the person last looked, by address. */
export type Seen = Readonly<Record<string, number>>

const oldestFirst = (a: Terminal, b: Terminal) => (a.statusMs ?? 0) - (b.statusMs ?? 0)

/** Terminals blocked on the person, the longest wait first. */
export const asking = (terminals: ReadonlyArray<Terminal>): ReadonlyArray<Terminal> =>
  terminals
    .filter((terminal) => terminal.live && attention(terminal) === "needs-you")
    .sort(oldestFirst)

/**
 * Terminals that finished or failed a turn the person has not looked at. A
 * bot ends turns all day, which is only an FYI, so it is never one of them.
 */
export const finished = (terminals: ReadonlyArray<Terminal>, seen: Seen): ReadonlyArray<Terminal> =>
  terminals
    .filter(
      (terminal) =>
        terminal.live &&
        !isBot(terminal) &&
        (attention(terminal) === "done" || attention(terminal) === "error") &&
        seen[terminal.address] !== terminal.turn,
    )
    .sort(oldestFirst)

/** What needs the person, most urgent first: questions, then finished work. */
export const queue = (terminals: ReadonlyArray<Terminal>, seen: Seen): ReadonlyArray<Terminal> => [
  ...asking(terminals),
  ...finished(terminals, seen),
]

/** Agents at work. Bots have a list of their own. */
export const working = (terminals: ReadonlyArray<Terminal>): ReadonlyArray<Terminal> =>
  terminals.filter(
    (terminal) => terminal.live && !isBot(terminal) && attention(terminal) === "working",
  )

/** Live terminals that neither need the person nor are working, bots aside. */
export const quiet = (terminals: ReadonlyArray<Terminal>, seen: Seen): ReadonlyArray<Terminal> => {
  const busy = new Set([...queue(terminals, seen), ...working(terminals)])
  return terminals.filter((terminal) => terminal.live && !isBot(terminal) && !busy.has(terminal))
}

/** The running bots' terminals that raise no card: whatever they do, short of asking. */
export const botsRunning = (terminals: ReadonlyArray<Terminal>): ReadonlyArray<Terminal> =>
  terminals.filter(
    (terminal) => terminal.live && isBot(terminal) && attention(terminal) !== "needs-you",
  )

/** The next terminal that needs the person, other than the one on stage. */
export const nextNeedingYou = (
  terminals: ReadonlyArray<Terminal>,
  seen: Seen,
  focused: string | null,
): Terminal | undefined => queue(terminals, seen).find((terminal) => terminal.address !== focused)

/** The terminals worth a miniature beside the stage, most urgent first. */
export const peeks = (
  terminals: ReadonlyArray<Terminal>,
  seen: Seen,
  focused: string | null,
  limit = 4,
): ReadonlyArray<Terminal> =>
  [...queue(terminals, seen), ...working(terminals)]
    .filter((terminal) => terminal.address !== focused)
    .slice(0, limit)

/** `seen` once the person has looked at a terminal. */
export const look = (terminals: ReadonlyArray<Terminal>, seen: Seen, address: string): Seen => {
  const terminal = terminals.find((one) => one.address === address)
  return terminal ? { ...seen, [address]: terminal.turn } : seen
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

/**
 * Whether the terminal can be parked: an agent lasso started, and not in the
 * middle of a turn. A bot is kept running, and a foreign terminal is not lasso's to end.
 */
export const parkable = (terminal: Terminal): boolean =>
  terminal.live && terminal.labels[kindLabel] === "agent" && attention(terminal) !== "working"

/** Whether lasso started the terminal, and so may close it. */
export const startedByLasso = (terminal: Terminal): boolean => kindLabel in terminal.labels

/** The question a terminal is blocked on, when its status carries one. */
export const questionOf = (terminal: Terminal): Question | undefined =>
  attention(terminal) === "needs-you" && terminal.status?.kind === "question"
    ? parseQuestion(terminal.status.msg)
    : undefined

/** What Claude Code's status says while its "trust this folder" dialog is up. */
export const trustMessage = "trust this folder"

/** Whether the terminal waits on that dialog: a decision about its folder. */
export const asksTrust = (terminal: Terminal): boolean =>
  attention(terminal) === "needs-you" &&
  terminal.status?.kind === "permission" &&
  terminal.status.msg === trustMessage

/** One line for a card: the program's own message, else what its state means. */
export const summary = (terminal: Terminal): string => {
  if (terminal.status?.msg) return terminal.status.msg
  switch (attention(terminal)) {
    case "needs-you":
      return terminal.status?.kind === "permission"
        ? "Waiting for permission."
        : "Waiting for your answer."
    case "done":
      return "Finished."
    case "error":
      return "Stopped on an error."
    default:
      return ""
  }
}
