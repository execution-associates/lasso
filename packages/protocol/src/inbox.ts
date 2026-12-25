// The Inbox's membership rule, the one the UI lists and the server's push
// gate obeys: a notification is sent only for something in the Inbox, and
// withdrawn when it leaves. Pure, over the terminals, the asks and the bots.
import { kindLabel, type Terminal } from "./index.ts"

/** What the mark beside a terminal says. */
export type Attention = "needs-you" | "working" | "done" | "error" | "quiet"

/**
 * herdr-core's word while Claude Code's turn is over and only shells it
 * backgrounded (a dev server, a watcher) keep it reporting working.
 */
export const backgroundShells = /^\d+ shells? still running$/

/** Whether herdr-core says the terminal works only because a backgrounded shell runs. */
export const onlyBackgroundShells = (terminal: Terminal): boolean =>
  terminal.status?.state === "working" && backgroundShells.test(terminal.status.msg ?? "")

export const attention = (terminal: Terminal): Attention => {
  switch (terminal.status?.state) {
    case "blocked":
      return "needs-you"
    case "working":
      // The turn has ended; a dev server left running is not work in progress.
      return onlyBackgroundShells(terminal) ? "done" : "working"
    case "done":
      return "done"
    case "error":
      return "error"
    default:
      return "quiet"
  }
}

export const isBot = (terminal: Terminal): boolean => terminal.labels[kindLabel] === "bot"

/** The running program, the harness throne launched, or the stream it attached. */
export const isOmpAgent = (terminal: Pick<Terminal, "program" | "labels">): boolean =>
  terminal.program === "omp" ||
  terminal.labels["throne.harness"] === "omp" ||
  terminal.labels["throne.ompStream"] === "1"

/** The programs that are coding agents, by their process name: Claude Code and Oh My Pi. */
export const agentPrograms: ReadonlySet<string> = new Set(["claude", "omp"])

/** Login shells: what is in the foreground when nothing else runs. */
export const shellPrograms: ReadonlySet<string> = new Set([
  "bash",
  "zsh",
  "sh",
  "fish",
  "dash",
  "nu",
])

/**
 * A shell or a command rather than an agent: labelled a terminal, or running a
 * program that is no agent. An agent whose claude has exited to its shell is a
 * terminal until an agent runs in it again (`claude -c`); only an unknown
 * program keeps a labelled agent an agent. A terminal started outside throne
 * (`hc run claude`) is an agent by its program, labels or none.
 */
export const isTerminal = (terminal: Terminal): boolean =>
  terminal.labels[kindLabel] === "terminal" ||
  (terminal.program !== null &&
    !agentPrograms.has(terminal.program) &&
    // An API-credits agent runs throne's SDK runner, not claude: an agent until its shell is back.
    !(terminal.labels["throne.harness"] === "claude-sdk" && !shellPrograms.has(terminal.program)) &&
    !isBot(terminal))

/**
 * A terminal throne started as a shell that now runs an agent (`claude -c`
 * typed into it): throne relabels it an agent, so it lists, archives and
 * resumes as one from then on.
 */
export const becameAgent = (terminal: Terminal): boolean =>
  terminal.live &&
  terminal.labels[kindLabel] === "terminal" &&
  terminal.program !== null &&
  agentPrograms.has(terminal.program)

/** What a terminal is, by the rule every view lists by. */
export const terminalKind = (terminal: Terminal): "bot" | "agent" | "terminal" =>
  isBot(terminal) ? "bot" : isTerminal(terminal) ? "terminal" : "agent"

/** Nesting follows the live agent terminal, even while its launcher is in the foreground. */
export const isNestingAgent = (terminal: Terminal): boolean =>
  terminal.labels[kindLabel] === "agent" || terminalKind(terminal) === "agent"

/**
 * What a child nests under: herdr-core's own parent (an agent's `hc run
 * --bg`), else the label throne puts on the splits and agents it starts. That
 * is a terminal's address, or for an agent working for a bot `bot:<name>`
 * (`botParentKey`): a bot's terminal changes with each restart, its name does not.
 */
export const parentOf = (terminal: Terminal): string | undefined =>
  terminal.parent ?? terminal.labels["throne.parent"]

/** The `throne.parent` of an agent working for a bot: `bot:<name>`, never an address. */
export const botParentKey = (name: string): string => `bot:${name}`

/** The bot an agent works for (its `throne.parent` is `bot:<name>`), by name. */
export const botParentOf = (terminal: Terminal): string | undefined => {
  const parent = parentOf(terminal)
  return parent?.startsWith("bot:") ? parent.slice(4) : undefined
}

/**
 * How deep the sidebar nests agents under a bot or a top-level agent: an agent
 * working for one (1), and an agent working for that agent (2).
 */
export const nestLimit = 2

/** When the agent a terminal is nested under started, so a reused address is never taken for it. */
export const parentMsLabel = "throne.parentMs"

/**
 * The parent a terminal's `throne.parent` names, while it is the same terminal:
 * live, and (when `throne.parentMs` says when it started) started then, since an
 * address can be reused. Undefined for a bot's key or a parent gone.
 */
export const nestHostOf = (
  terminals: ReadonlyArray<Terminal>,
  terminal: Terminal,
): Terminal | undefined => {
  const parent = parentOf(terminal)
  if (parent === undefined || parent.startsWith("bot:")) return undefined
  const host = terminals.find((one) => one.live && one.address === parent)
  const since = terminal.labels[parentMsLabel]
  if (host && since !== undefined && since !== "" && String(host.createdMs) !== since)
    return undefined
  return host
}

/**
 * How many agents up a terminal is from the top of its nest: 0 at the top (or a
 * bot), 1 working for a bot or a top-level agent, 2 working for one of those.
 * One whose parent is not in sight counts as the deepest, so nothing nests below it.
 */
export const nestDepth = (terminals: ReadonlyArray<Terminal>, terminal: Terminal): number => {
  let depth = 0
  let at: Terminal | undefined = terminal
  while (at && workingFor(at) && depth < 8) {
    depth++
    if (botParentOf(at) !== undefined) break
    const host = nestHostOf(terminals, at)
    // A parent out of sight (its machine out of reach) may be nested itself: count it as the deepest.
    if (!host) return Math.max(depth, nestLimit)
    at = host
  }
  return depth
}

/**
 * The bot an agent works for, directly or through the agent it works for
 * (bot › agent › agent), by name.
 */
export const botOwnerOf = (
  terminals: ReadonlyArray<Terminal>,
  terminal: Terminal,
): string | undefined => {
  let at: Terminal | undefined = terminal
  for (let step = 0; at && step < 8; step++) {
    const bot = botParentOf(at)
    if (bot !== undefined) return bot
    if (!workingFor(at)) return undefined
    at = nestHostOf(terminals, at)
  }
  return undefined
}

/**
 * An agent throne started under another (create_agent's parent): nested by
 * throne's label alone, never herdr-core's parent, it outlives its parent and
 * asks the person as any agent does. A split, or what an agent started with
 * `hc run --bg`, has herdr-core's parent.
 */
export const workingFor = (terminal: Terminal): boolean =>
  !terminal.parent &&
  terminal.labels[kindLabel] === "agent" &&
  terminal.labels["throne.parent"] !== undefined

/** What Claude Code's status says while its "trust this folder" dialog is up. */
export const trustMessage = "trust this folder"

/**
 * The folder throne launched a terminal in and vouches for: a worktree it made
 * (`throne.checkout`), or (`throne.trusted`) the folder an agent was started
 * in, a bot's own folder or a parked agent's, resumed.
 */
export const trustedLabel = "throne.trusted"

/**
 * Whether throne answers this terminal's trust dialog itself: it is up, in
 * the folder throne launched the terminal in. Such a dialog never notifies.
 */
export const throneAnswersTrust = (terminal: Terminal): boolean =>
  terminal.live &&
  terminal.status?.state === "blocked" &&
  terminal.status.msg === trustMessage &&
  terminal.cwd !== null &&
  (terminal.labels["throne.checkout"] === terminal.cwd ||
    terminal.labels[trustedLabel] === terminal.cwd)

/** The part of an ask the rule reads. */
export interface InboxAsk {
  readonly id: string
  readonly bot: string
  readonly state: string
  readonly category: string
  readonly created_at: string
  /** An agent's ask (throne's own, not chat's): the terminal that asked, and what filed it. */
  readonly agent?: { readonly address: string; readonly source?: string } | undefined
  /** Throne's own notice, not a question: it goes below everything that asks. */
  readonly alert?: boolean | undefined
  /** The agent cannot go on without the answer. */
  readonly blocking?: boolean | undefined
  /** One question of a dialog of several, answered together on one card. */
  readonly group?:
    | { readonly key: string; readonly index: number; readonly size: number }
    | undefined
}

/** Which dialog a grouped ask belongs to, across terminals; undefined when it stands alone. */
export const askGroupId = (ask: InboxAsk): string | undefined =>
  ask.group === undefined ? undefined : `${ask.agent?.address ?? ""}\u0000${ask.group.key}`

/**
 * The asks a list shows a card for: one per dialog of several questions (its
 * first open question stands for it), and every ask that stands alone, in
 * their order.
 */
export const groupLeads = <A extends InboxAsk>(asks: ReadonlyArray<A>): ReadonlyArray<A> => {
  const lead = new Map<string, A>()
  for (const ask of asks) {
    const id = askGroupId(ask)
    if (id === undefined || ask.state !== "open") continue
    const held = lead.get(id)
    if (!held || (ask.group?.index ?? 0) < (held.group?.index ?? 0)) lead.set(id, ask)
  }
  return asks.filter((ask) => {
    const id = askGroupId(ask)
    return id === undefined || ask.state !== "open" || lead.get(id) === ask
  })
}

/**
 * How many of a dialog's questions throne has filed so far, in any state: one
 * answered elsewhere (an MCP tool) counts, as the server counts it.
 */
export const groupArrived = (asks: ReadonlyArray<InboxAsk>, ask: InboxAsk): number => {
  const id = askGroupId(ask)
  if (id === undefined) return 1
  return new Set(asks.filter((one) => askGroupId(one) === id).map((one) => one.id)).size
}

/** The open asks of the dialog this ask is part of, in its order; just this one when it stands alone. */
export const groupMembers = <A extends InboxAsk>(
  asks: ReadonlyArray<A>,
  ask: A,
): ReadonlyArray<A> => {
  const id = askGroupId(ask)
  if (id === undefined) return [ask]
  return asks
    .filter((one) => one.state === "open" && askGroupId(one) === id)
    .toSorted((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0))
}

/**
 * Whether an open ask stands for this terminal's dialog: the throne mod files
 * one when Claude Code shows AskUserQuestion, and the Inbox shows that ask in
 * place of the terminal's own card, so the dialog is one item.
 */
export const dialogAsk = (asks: ReadonlyArray<InboxAsk>, terminal: Terminal): boolean =>
  asks.some(
    (ask) =>
      ask.state === "open" &&
      ask.agent?.source === "hook" &&
      ask.agent.address === terminal.address,
  )

/** The part of a bot the rule reads. */
export interface InboxBot {
  readonly name: string
  readonly held: boolean
  readonly hold?: unknown
  readonly health?:
    | {
        readonly down: boolean
        readonly since: string | null
        readonly state?: string
        readonly dismissed?: boolean | undefined
      }
    | null
    | undefined
}

export interface InboxWorld<A extends InboxAsk, B extends InboxBot> {
  readonly terminals: ReadonlyArray<Terminal>
  readonly asks: ReadonlyArray<A>
  readonly bots?: ReadonlyArray<B> | undefined
}

/** One thing that needs the person: an agent's dialog, a bot's ask, a bot that is down. */
export type InboxItem<A extends InboxAsk = InboxAsk, B extends InboxBot = InboxBot> =
  | { readonly kind: "agent"; readonly terminal: Terminal; readonly at: number }
  | { readonly kind: "ask"; readonly ask: A; readonly at: number }
  | { readonly kind: "bot"; readonly bot: B; readonly at: number }

/** The notification tag of an item: the one a push carries and the one that closes it. */
export const inboxTag = (item: InboxItem<InboxAsk, InboxBot>): string =>
  item.kind === "agent"
    ? `agent:${item.terminal.address}`
    : item.kind === "ask"
      ? `ask:${item.ask.id}`
      : `bot-alert:${item.bot.name}`

/** The tags a throne notification may carry, so a page or the gate can tell throne's own. */
export const inboxTagPrefixes: ReadonlyArray<string> = ["agent:", "ask:", "bot-alert:"]

const ms = (instant: string | null | undefined): number => {
  const at = instant ? Date.parse(instant) : Number.NaN
  return Number.isNaN(at) ? 0 : at
}

/** Asks about money, people and permissions go ahead of whatever else arrived that minute. */
export const pressingAsk = (ask: InboxAsk): boolean =>
  ask.category === "money" ||
  ask.category === "people" ||
  ask.category === "permission" ||
  ask.blocking === true

const minute = 60_000

/**
 * Whether a bot alerted down still needs the person: not once it is starting
 * (a restart is on its way) or ok again (waiting out its recovery window).
 */
export const stillFailing = (state: string | undefined) =>
  state !== "starting" && state !== "ok" && state !== "stopped"

/**
 * Everything in the Inbox, the longest wait first: each top-level agent (not
 * a bot, not a child, but an agent working for another) blocked on a dialog (unless an ask of its stands for the
 * dialog: `dialogAsk`), each open ask, a bot's or an agent's (a dialog of
 * several questions once: `groupLeads`), and each bot whose
 * outage was alerted, that still fails, and that is neither stopped nor held. Throne's own
 * alerts go last. Within one
 * minute, a bot that is down and an ask about money, people or a permission
 * go first.
 */
export const inboxItems = <A extends InboxAsk, B extends InboxBot>(
  world: InboxWorld<A, B>,
): ReadonlyArray<InboxItem<A, B>> => {
  const all: Array<InboxItem<A, B>> = [
    ...world.terminals
      .filter(
        (terminal) =>
          terminal.live &&
          !isBot(terminal) &&
          (parentOf(terminal) === undefined || workingFor(terminal)) &&
          attention(terminal) === "needs-you" &&
          !dialogAsk(world.asks, terminal),
      )
      .map((terminal): InboxItem<A, B> => ({
        kind: "agent",
        terminal,
        at: terminal.statusMs ?? 0,
      })),
    // A dialog of several questions is one item: its first open question stands for it.
    ...groupLeads(world.asks.filter((ask) => ask.state === "open")).map((ask): InboxItem<A, B> => ({
      kind: "ask",
      ask,
      at: ms(ask.created_at),
    })),
    ...(world.bots ?? [])
      .filter(
        (bot) =>
          bot.health?.down === true &&
          bot.health.dismissed !== true &&
          stillFailing(bot.health.state) &&
          !bot.held &&
          !bot.hold,
      )
      .map((bot): InboxItem<A, B> => ({ kind: "bot", bot, at: ms(bot.health?.since) })),
  ]
  const rank = (one: InboxItem<A, B>) =>
    one.kind === "bot" || (one.kind === "ask" && pressingAsk(one.ask)) ? 0 : 1
  const alert = (one: InboxItem<A, B>) => (one.kind === "ask" && one.ask.alert ? 1 : 0)
  return all.toSorted(
    (a, b) =>
      alert(a) - alert(b) ||
      Math.floor(a.at / minute) - Math.floor(b.at / minute) ||
      rank(a) - rank(b) ||
      a.at - b.at,
  )
}
