// A copy of packages/protocol/src/index.ts, so the prototype builds on its own
// with one copy of effect. In the port, import from "@lasso/protocol" instead.
// The wire types lasso's server and UI share.
import { Schema } from "effect"

/** What a program reported about itself through OSC 7501. */
export const TerminalStatus = Schema.Struct({
  state: Schema.String,
  kind: Schema.NullOr(Schema.String),
  msg: Schema.NullOr(Schema.String),
})
export type TerminalStatus = typeof TerminalStatus.Type

export const Terminal = Schema.Struct({
  /** `t7`, or `machine/t7` for a terminal on another machine. */
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
  title: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  /** The foreground program's name: `claude`, `bash`. */
  program: Schema.NullOr(Schema.String),
  live: Schema.Boolean,
  status: Schema.NullOr(TerminalStatus),
  /** When the status last changed. */
  statusMs: Schema.NullOr(Schema.Number),
  /** How many turns have ended; it rises each time the program stops working. */
  turn: Schema.Number,
  labels: Schema.Record(Schema.String, Schema.String),
  cols: Schema.Number,
  rows: Schema.Number,
  createdMs: Schema.Number,
})
export type Terminal = typeof Terminal.Type

export const Fleet = Schema.Struct({
  /** This machine's herdr-core name. */
  core: Schema.String,
  connected: Schema.Boolean,
  terminals: Schema.Array(Terminal),
})
export type Fleet = typeof Fleet.Type

/** Text frames on a terminal websocket, viewer to server. */
export type TerminalControl =
  | { readonly type: "resize"; readonly cols: number; readonly rows: number }
  | { readonly type: "focus"; readonly focused: boolean }

/** Text frames on a terminal websocket, server to viewer. */
export type TerminalNotice = {
  readonly type: "closed"
  readonly reason: string
}

/**
 * The body of `POST /api/agents`: start Claude Code on a repository with a
 * prompt. `checkout` says where it works: in the repository itself (`none`,
 * the default) or in a git worktree of its own on a new branch (`worktree`).
 */
export const StartAgent = Schema.Struct({
  cwd: Schema.String,
  prompt: Schema.String,
  checkout: Schema.optional(Schema.Literals(["none", "worktree"])),
})
export type StartAgent = typeof StartAgent.Type

/** A terminal lasso started carries this label; its value is the kind. */
export const kindLabel = "lasso.kind"
/** The repository's name, which groups its agents. */
export const projectLabel = "lasso.project"
/** The repository an agent's checkout was made from. */
export const repoLabel = "lasso.repo"
/** The agent's own worktree, when it has one, and the branch made for it. */
export const checkoutLabel = "lasso.checkout"
export const branchLabel = "lasso.branch"

/**
 * The body of `POST /api/answer`: pick one option of the question a terminal
 * is blocked on. `expect` is the question as the card showed it; lasso types
 * nothing when the terminal has moved on from it.
 */
export const AnswerQuestion = Schema.Struct({
  terminal: Schema.String,
  /** The option's place in the dialog, from 1. */
  choice: Schema.Number,
  expect: Schema.String,
})
export type AnswerQuestion = typeof AnswerQuestion.Type

export interface Question {
  readonly text: string
  readonly options: ReadonlyArray<string>
}

/**
 * Reads the question out of Claude Code's status message, which has the form
 * `answer: <question> (<option> · <option>)`. Undefined for anything else.
 */
export const parseQuestion = (message: string | null | undefined): Question | undefined => {
  const match = /^answer: ([\s\S]+) \(([^()]+)\)$/.exec(message ?? "")
  if (!match?.[1] || !match[2]) return undefined
  const options = match[2].split(" · ").map((option) => option.trim())
  if (options.length < 2 || options.length > 9 || options.some((option) => option === "")) {
    return undefined
  }
  return { text: match[1], options }
}

/** A repository an agent can be started in. `GET /api/projects` lists them. */
export const Project = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
})
export type Project = typeof Project.Type

/** The body of `POST /api/terminals/close`: end a terminal and forget it. */
export const CloseTerminal = Schema.Struct({ terminal: Schema.String })
export type CloseTerminal = typeof CloseTerminal.Type

/**
 * A bot's settings: a long-lived Claude Code session in a folder, on this
 * machine or another one herdr-core knows.
 */
export const BotSpec = Schema.Struct({
  name: Schema.String,
  folder: Schema.String,
  /** A machine's name in herdr-core, or null for this one. */
  machine: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /**
   * The model profile whose chains are this bot's fallbacks: a profile's
   * name, `none` for no fallbacks, or null to follow the active profile.
   */
  profile: Schema.optional(Schema.NullOr(Schema.String)),
  /** The server in the bot's `.mcp.json` that is its channel, such as `parley`. */
  channel: Schema.NullOr(Schema.String),
  /**
   * Further servers in the bot's `.mcp.json` that are channels too: a mail
   * channel, a chat bridge. Each pushes events into the session as `channel` does.
   */
  channels: Schema.optional(Schema.Array(Schema.String)),
  /** Extra arguments for `claude`. */
  args: Schema.Array(Schema.String),
  /**
   * Load only the MCP servers in the bot folder's own `.mcp.json`. Without it
   * a bot inherits every connector of the person who runs lasso, and a bot
   * with permissions bypassed will use them. On unless turned off.
   */
  ownMcpOnly: Schema.Boolean,
  /**
   * Run the bot's shell commands in Claude Code's own sandbox: no reading of
   * credential folders, no network beyond `shellHosts`, and no retry outside
   * it. It wraps shell commands only; the file tools, MCP servers and the
   * process itself are outside it, which is what a `sandbox` container is for.
   */
  shellSandbox: Schema.Boolean,
  /** Hosts the bot's shell commands may reach, such as `github.com` or `*.npmjs.org`. */
  shellHosts: Schema.Array(Schema.String),
  /** Whether lasso starts it and brings it back when it is gone. */
  autostart: Schema.Boolean,
  /**
   * Run it in an isb sandbox that holds only its folder. Lasso makes the
   * sandbox and sets `machine` itself.
   */
  sandbox: Schema.Boolean,
  /** Loopback ports of this machine the sandbox may reach: its channel, its gateway. */
  forwards: Schema.Array(Schema.Number),
  /**
   * Environment for the bot's process. A value is a reference, never a secret:
   * `op://vault/item/field` is read from 1Password at each launch,
   * `fnox:NAME` from the fnox store in the bot's folder, `env:NAME` from
   * lasso's own environment, and anything else is taken as written.
   */
  env: Schema.Record(Schema.String, Schema.String),
})
export type BotSpec = typeof BotSpec.Type

/** A bot as `GET /api/bots` lists it. */
export const Bot = Schema.Struct({
  ...BotSpec.fields,
  /** Stopped by the person; lasso leaves it alone until it is started again. */
  held: Schema.Boolean,
  /** Its terminal while it runs. */
  terminal: Schema.NullOr(Schema.String),
  status: Schema.NullOr(TerminalStatus),
})
export type Bot = typeof Bot.Type

/** Another machine herdr-core reaches, over ssh or a command. */
export const Machine = Schema.Struct({
  name: Schema.String,
  /** connected, connecting, or why it is not. */
  state: Schema.String,
  target: Schema.String,
  /** Reached through a command instead of ssh, as a sandbox is. */
  via: Schema.Boolean,
  temporary: Schema.Boolean,
})
export type Machine = typeof Machine.Type

/** The body of `POST /api/machines`: add a machine ssh reaches. */
export const AddMachine = Schema.Struct({
  /** How ssh reaches it: a Host from `~/.ssh/config`, or `user@host`. */
  target: Schema.String,
  name: Schema.optional(Schema.String),
})
export type AddMachine = typeof AddMachine.Type

export const ChangedFile = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["modified", "added", "deleted", "renamed", "untracked"]),
})
export type ChangedFile = typeof ChangedFile.Type

/** `GET /api/changes?t=<address>`: what a terminal's folder has changed. */
export const Changes = Schema.Struct({
  /** False when the folder is not in a git repository. */
  repository: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  files: Schema.Array(ChangedFile),
  /** Tracked changes against the last commit, as a unified diff. */
  diff: Schema.String,
  truncated: Schema.Boolean,
})
export type Changes = typeof Changes.Type

/**
 * An agent that was parked: its terminal ended, its conversation kept in its
 * folder. `GET /api/parked` lists them; `POST /api/parked/<id>/resume` brings
 * one back.
 */
export const Parked = Schema.Struct({
  id: Schema.Number,
  title: Schema.String,
  cwd: Schema.String,
  machine: Schema.NullOr(Schema.String),
  labels: Schema.Record(Schema.String, Schema.String),
  /** What it last reported, such as its one-line summary. */
  summary: Schema.NullOr(Schema.String),
  parkedMs: Schema.Number,
})
export type Parked = typeof Parked.Type

/**
 * `GET /api/seen` answers `{seen}`: the turn of each terminal the person has
 * looked at. `POST /api/seen {terminal, turn}` marks one. Shared by every
 * browser, so a card dismissed on the phone is gone on the desk.
 */
export const SeenMark = Schema.Struct({ terminal: Schema.String, turn: Schema.Number })
export type SeenMark = typeof SeenMark.Type

/** A chain of model ids: the first is asked, the next when it cannot serve. */
const ModelChain = Schema.Array(Schema.String)

export const ModelProfile = Schema.Struct({
  session: ModelChain,
  subagent: ModelChain,
  fast: ModelChain,
})
export type ModelProfile = typeof ModelProfile.Type

/**
 * `GET /api/models` and `PUT /api/models`: the model settings the lasso mod
 * follows. Sessions pick a change up at their next turn.
 */
export const ModelSettings = Schema.Struct({
  gateway: Schema.Struct({ url: Schema.String }),
  profiles: Schema.Record(Schema.String, ModelProfile),
  active: Schema.NullOr(Schema.String),
  agents: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      model: Schema.String,
      description: Schema.optional(Schema.String),
    }),
  ),
})
export type ModelSettings = typeof ModelSettings.Type

/** One model a provider serves. Its id as the provider knows it. */
export const ProviderModel = Schema.Struct({
  id: Schema.String,
  contextWindow: Schema.optional(Schema.Number),
  maxOutputTokens: Schema.optional(Schema.Number),
  /** It reasons before it answers, and wants its reasoning back between tool calls. */
  reasoning: Schema.optional(Schema.Boolean),
  /** The `reasoning_effort` values the provider takes for it; none means the field is never sent. */
  reasoningEfforts: Schema.optional(Schema.Array(Schema.String)),
})
export type ProviderModel = typeof ProviderModel.Type

/**
 * A model provider behind lasso's model gateway (`/llm`). A session asks for
 * `<name>/<model id>`. `key` is a secret reference (`op://vault/item/field` or
 * `env:NAME`), never the key.
 */
export const Provider = Schema.Struct({
  name: Schema.String,
  baseUrl: Schema.String,
  api: Schema.Literals(["openai-chat", "anthropic"]),
  key: Schema.String,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  models: Schema.Array(ProviderModel),
})
export type Provider = typeof Provider.Type
