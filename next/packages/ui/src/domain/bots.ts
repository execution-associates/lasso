import { Bot, BotSpec, type Machine, parseQuestion } from "@lasso/protocol"
import { Schema } from "effect"
import { type Attention, attention, type Terminal, terminalOfBot } from "./fleet.ts"

export { Bot, BotSpec }

const decodeBots = Schema.decodeUnknownSync(Schema.Struct({ bots: Schema.Array(Bot) }))

/**
 * The bots in a `GET /api/bots` answer; it throws on one that makes no sense.
 * A server a step behind the protocol leaves the newest settings out, and
 * they read as off.
 */
export const botsOf = (answer: unknown): ReadonlyArray<Bot> => {
  const bots = (answer as { readonly bots?: unknown } | null)?.bots
  return decodeBots({
    bots: Array.isArray(bots)
      ? bots.map((bot: unknown) =>
          typeof bot === "object" && bot !== null
            ? { shellSandbox: false, shellHosts: [], ownMcpOnly: true, ...bot }
            : bot,
        )
      : bots,
  }).bots
}

/** What the bot form holds: every field as the person typed it. */
export interface BotDraft {
  readonly name: string
  readonly folder: string
  /** The machine it runs on, by its herdr-core name; empty for this one. */
  readonly machine: string
  readonly model: string
  /** The model profile its fallbacks come from: a name, `none`, or empty to follow the active one. */
  readonly profile: string
  readonly channel: string
  readonly sandbox: boolean
  /** Load only the MCP servers in its folder's own `.mcp.json`. */
  readonly ownMcpOnly: boolean
  /** Run its shell commands in Claude Code's own sandbox. */
  readonly shellSandbox: boolean
  /** Hosts those commands may reach, separated by commas or spaces. */
  readonly shellHosts: string
  readonly autostart: boolean
  /** Extra arguments for `claude`, one per line. */
  readonly args: string
  readonly env: ReadonlyArray<{ readonly name: string; readonly reference: string }>
  /** Loopback ports the sandbox may reach, separated by commas or spaces. */
  readonly forwards: string
}

export const emptyDraft: BotDraft = {
  name: "",
  folder: "",
  machine: "",
  model: "",
  profile: "",
  channel: "",
  sandbox: false,
  ownMcpOnly: true,
  shellSandbox: false,
  shellHosts: "",
  autostart: true,
  args: "",
  env: [],
  forwards: "",
}

export const draftOf = (bot: BotSpec): BotDraft => ({
  name: bot.name,
  folder: bot.folder,
  // A sandbox's machine is lasso's to name, so it is not a choice to keep.
  machine: bot.sandbox ? "" : (bot.machine ?? ""),
  model: bot.model ?? "",
  profile: bot.profile ?? "",
  channel: bot.channel ?? "",
  sandbox: bot.sandbox,
  ownMcpOnly: bot.ownMcpOnly,
  shellSandbox: bot.shellSandbox,
  shellHosts: bot.shellHosts.join(", "),
  autostart: bot.autostart,
  args: bot.args.join("\n"),
  env: Object.entries(bot.env).map(([name, reference]) => ({ name, reference })),
  forwards: bot.forwards.join(", "),
})

export type Checked =
  | { readonly ok: true; readonly spec: BotSpec }
  | { readonly ok: false; readonly field: string; readonly reason: string }

const refuse = (field: string, reason: string): Checked => ({ ok: false, field, reason })

/**
 * The settings a draft asks for, or the first thing wrong with it. The rules
 * are the server's, checked here so a slip is caught before anything is sent.
 * A sandbox names its own machine, so the draft's is left out for one.
 */
export const checkDraft = (draft: BotDraft): Checked => {
  const name = draft.name.trim()
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) {
    return refuse(
      "name",
      "A name is 1 to 31 of a-z, 0-9 and -, and starts with a letter or a digit.",
    )
  }
  const folder = draft.folder.trim()
  if (!folder.startsWith("/")) return refuse("folder", "The folder is an absolute path.")
  const channel = draft.channel.trim()
  const env: Record<string, string> = {}
  for (const row of draft.env) {
    const key = row.name.trim()
    const reference = row.reference.trim()
    if (key === "" && reference === "") continue
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return refuse("env", `${key === "" ? "An empty name" : key} is not a variable name.`)
    }
    if (key in env) return refuse("env", `${key} is there twice.`)
    if (reference === "") return refuse("env", `${key} has no reference.`)
    env[key] = reference
  }
  const ports = draft.sandbox
    ? draft.forwards
        .split(/[\s,]+/)
        .filter((part) => part !== "")
        .map(Number)
    : []
  if (ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) {
    return refuse("forwards", "A forward is a port number, 1 to 65535.")
  }
  const hosts = draft.shellSandbox
    ? draft.shellHosts.split(/[\s,]+/).filter((part) => part !== "")
    : []
  return {
    ok: true,
    spec: {
      name,
      folder: folder.length > 1 ? folder.replace(/\/+$/, "") : folder,
      machine: draft.sandbox || draft.machine.trim() === "" ? null : draft.machine.trim(),
      model: draft.model.trim() === "" ? null : draft.model.trim(),
      profile: draft.profile === "" ? null : draft.profile,
      channel: channel === "" ? null : channel,
      args: draft.args
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
      ownMcpOnly: draft.ownMcpOnly,
      shellSandbox: draft.shellSandbox,
      shellHosts: hosts,
      autostart: draft.autostart,
      sandbox: draft.sandbox,
      forwards: ports,
      env,
    },
  }
}

/** What marks a machine as a bot's own sandbox, which no other bot runs on. */
const sandboxPrefix = "lasso-bot-"

export interface MachineChoice {
  /** The machine's herdr-core name; empty for this machine. */
  readonly value: string
  readonly label: string
}

/**
 * The machines a bot can be put on: this one, then each one herdr-core
 * reaches, saying so when it is not connected. Another bot's sandbox is left
 * out. The bot's own machine is always there, listed or not.
 */
export const machineChoices = (
  machines: ReadonlyArray<Machine>,
  current: string,
): ReadonlyArray<MachineChoice> => {
  const offered = machines.filter(
    (machine) => !machine.name.startsWith(sandboxPrefix) || machine.name === current,
  )
  return [
    { value: "", label: "This machine" },
    ...offered.map((machine) => ({
      value: machine.name,
      label: machine.state === "connected" ? machine.name : `${machine.name} (${machine.state})`,
    })),
    ...(current !== "" && !offered.some((machine) => machine.name === current)
      ? [{ value: current, label: `${current} (not listed)` }]
      : []),
  ]
}

/** Where a bot runs, in the person's words. */
export const whereOf = (bot: BotSpec): string =>
  bot.sandbox ? "sandbox" : bot.machine === null ? "this machine" : bot.machine

export interface BotState {
  readonly attention: Attention
  readonly running: boolean
  /** One line: what it is doing, or why it is not. */
  readonly text: string
}

/**
 * How a bot is now. The fleet is live and the list is only as new as its
 * last read, so the fleet's terminal wins when it has one.
 */
export const stateOf = (bot: Bot, terminals: ReadonlyArray<Terminal>): BotState => {
  const terminal = terminalOfBot(terminals, bot.name)
  const status = terminal ? terminal.status : bot.status
  const running = terminal !== undefined || bot.terminal !== null
  if (bot.held && !terminal) {
    return { attention: "quiet", running: false, text: "Stopped by you" }
  }
  if (!running) {
    return {
      attention: "quiet",
      running: false,
      text: bot.autostart ? "Starting…" : "Not running",
    }
  }
  const now = terminal
    ? attention(terminal)
    : attention({ status, live: true } as unknown as Terminal)
  return {
    attention: now,
    running: true,
    text:
      parseQuestion(status?.msg)?.text ??
      status?.msg ??
      (now === "needs-you"
        ? "Waiting for you"
        : now === "working"
          ? "Working"
          : now === "error"
            ? "Stopped on an error"
            : "Running"),
  }
}

/** What a bot's fallbacks can follow: no profile of its own, none at all, or one by name. */
export const noFallbacks = "none"

export interface ProfileChoice {
  /** Empty to follow the active profile, `none` for no fallbacks, else a profile's name. */
  readonly value: string
  readonly label: string
}

/**
 * The profiles a bot can be given: the active one, whichever that is, none,
 * then each by name. The bot's own is always there, listed or not.
 */
export const profileChoices = (
  names: ReadonlyArray<string>,
  active: string | null,
  current: string,
): ReadonlyArray<ProfileChoice> => [
  { value: "", label: active === null ? "Active profile" : `Active profile (${active} now)` },
  { value: noFallbacks, label: "No fallbacks" },
  ...names.filter((name) => name !== noFallbacks).map((name) => ({ value: name, label: name })),
  ...(current !== "" && current !== noFallbacks && !names.includes(current)
    ? [{ value: current, label: `${current} (not in the settings)` }]
    : []),
]
