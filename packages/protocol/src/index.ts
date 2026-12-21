// The wire types lasso's server and UI share.
import { Schema } from "effect"

/**
 * One question of a Claude Code question dialog (AskUserQuestion carries up
 * to four), read from the session's transcript: its tab's header, its text,
 * its options' labels, and whether several may be picked.
 */
export const DialogQuestion = Schema.Struct({
  header: Schema.String,
  text: Schema.String,
  options: Schema.Array(Schema.String),
  multi: Schema.Boolean,
})
export type DialogQuestion = typeof DialogQuestion.Type

/**
 * A Claude Code permission dialog as its screen shows it: what asks ("Bash
 * command · from the general-purpose agent"), what it would do (the command,
 * the file, the URL), and the dialog's own question ("Do you want to proceed?").
 */
export const PermissionDialog = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  question: Schema.String,
})
export type PermissionDialog = typeof PermissionDialog.Type

/** What a program reported about itself through OSC 7501. */
export const TerminalStatus = Schema.Struct({
  state: Schema.String,
  kind: Schema.NullOr(Schema.String),
  msg: Schema.NullOr(Schema.String),
  /**
   * While a Claude Code question dialog is up: every question in it, in
   * order. herdr-core's own status carries only the first, in `msg`; lasso
   * reads the rest from the session's transcript. Absent until it has.
   */
  questions: Schema.optionalKey(Schema.Array(DialogQuestion)),
  /**
   * While a permission dialog is up: the dialog as its screen shows it. The
   * status's `msg` does not always name the tool ("permission prompt"), so
   * lasso reads the screen. Absent until it has.
   */
  permission: Schema.optionalKey(PermissionDialog),
})
export type TerminalStatus = typeof TerminalStatus.Type

/**
 * The tool call a permission status names, without its "approve " prefix:
 * `Bash: git push`, `Write: /a/b.ts`, `Bash(rm -rf build)`. Undefined when the
 * status names none ("permission prompt", "Allow?"): then it says nothing of
 * what the person would approve.
 */
export const permissionCall = (msg: string | null | undefined): string | undefined => {
  const call = (msg ?? "").trim().replace(/^approve\s+/i, "")
  return /^[A-Za-z][\w.-]*(?:(?::\s|\()[\s\S]*)?$/.test(call) ? call : undefined
}

/** herdr-core reports idle before the first turn, or done after a turn ends. */
export const idleStates: ReadonlySet<string> = new Set(["idle", "done"])

/**
 * What one Claude Code record says about taking chat input. Read newest first:
 * side chains, background notifications and bookkeeping say nothing about the
 * main turn. A new turn can show up before its prompt does.
 */
export function mainTurnEnded(value: unknown, since?: number | null): boolean | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.isSidechain === true) return undefined
  if (record.type === "system" && record.subtype === "turn_duration") {
    // A chat can still hold the previous turn's transcript when work starts.
    return (
      since == null ||
      (typeof record.timestamp === "string" && Date.parse(record.timestamp) >= since)
    )
  }
  if (
    record.type === "user" ||
    record.type === "assistant" ||
    record.type === "api-request" ||
    record.type === "lasso-elided" ||
    (record.type === "queue-operation" && record.operation === "dequeue")
  )
    return false
  return undefined
}

/** A message the person sent from an agent's chat while it worked, not yet taken (chat-queue.ts). */
export const QueuedMessage = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  at: Schema.Number,
})
export type QueuedMessage = typeof QueuedMessage.Type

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
  /**
   * The terminal it was started from, as an address here (`t3`,
   * `machine/t3`): a split lasso made beside it, or a child a program
   * started itself with `hc run --bg`. herdr-core sets it once, at start.
   */
  parent: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * The project it groups under: the `lasso.project` label lasso gave it, else
   * what its folder says (a worktree's repository, `scratch`, the git
   * repository it is in). Absent when nothing says; the folder's name then.
   */
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * What the person sent from its chat while it worked and the agent has not
   * taken yet, oldest first (chat-queue.ts). Absent when nothing waits.
   */
  queued: Schema.optionalKey(Schema.Array(QueuedMessage)),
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
  /** Shown as the agent's title (the `lasso.title` label). */
  title: Schema.optional(Schema.String),
  /** Another machine herdr-core knows; null or absent for this one. */
  machine: Schema.optional(Schema.NullOr(Schema.String)),
  /** The model profile the mod follows for the session (`LASSO_MODEL_PROFILE`). */
  profile: Schema.optional(Schema.NullOr(Schema.String)),
  /** A worktree's new branch, and the commit it starts from. */
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  base: Schema.optional(Schema.NullOr(Schema.String)),
  /** `cwd` is a name: the agent gets a new folder `~/scratch/<name>` on its machine. */
  scratch: Schema.optional(Schema.Boolean),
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

/** The program a bot's session runs: Claude Code, or Oh My Pi (omp). */
export const BotHarness = Schema.Literals(["claude", "omp"])
export type BotHarness = typeof BotHarness.Type

/**
 * A bot's settings: a long-lived Claude Code or omp session in a folder, on
 * this machine or another one herdr-core knows.
 */
export const BotSpec = Schema.Struct({
  name: Schema.String,
  folder: Schema.String,
  /** A machine's name in herdr-core, or null for this one. */
  machine: Schema.NullOr(Schema.String),
  /**
   * The program it runs, `claude` unless set. An omp bot runs on this
   * machine only: lasso hands it its channel events through its omp
   * extension, as user turns.
   */
  harness: Schema.optional(BotHarness),
  /** Its model: a Claude Code model, or an omp selector (`provider/id`). */
  model: Schema.NullOr(Schema.String),
  /**
   * The model profile whose chains are this bot's fallbacks: a profile's
   * name, `none` for no fallbacks, or null to follow the active profile.
   */
  profile: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * Its main channel, a server in the bot's `.mcp.json`: `lasso-chat` once
   * it is connected to lasso's chat. Always launched while set.
   */
  channel: Schema.NullOr(Schema.String),
  /**
   * Every server the bot's launch passes to Claude Code as a channel
   * (--dangerously-load-development-channels server:<name>), `channel`
   * included when the list is read. A channel pushes messages into the
   * session: people and jobs reach the bot through it (WhatsApp, mail, a
   * chat bridge). A server of its `.mcp.json` not listed here only offers
   * tools, even one able to be a channel.
   */
  channels: Schema.optional(Schema.Array(Schema.String)),
  /**
   * Extra arguments for its program. For omp, `--effort <level>` is passed as
   * `--thinking <level>` and `--permission-mode bypassPermissions` as
   * `--auto-approve`; other `--permission-mode` values are dropped.
   */
  args: Schema.Array(Schema.String),
  /**
   * Load only the MCP servers in the bot folder's own `.mcp.json`. Without it
   * a bot inherits every connector of the person who runs lasso, and a bot
   * with permissions bypassed will use them. On unless turned off.
   */
  ownMcpOnly: Schema.Boolean,
  /**
   * Its channel servers hand what they carry to lasso (`POST
   * /hooks/bots/<bot>`), which passes it to the bot's own session once,
   * instead of each notifying every session that loaded it. Lasso gives
   * them LASSO_URL, LASSO_BOT and LASSO_CHANNEL_TOKEN as the session starts;
   * a server that does not know them keeps notifying. Off unless turned on.
   */
  pushViaLasso: Schema.optional(Schema.Boolean),
  /** Whether lasso starts it and brings it back when it is gone. */
  autostart: Schema.Boolean,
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
  /** Why its last launch failed, while it has not started since. */
  error: Schema.optional(Schema.NullOr(Schema.String)),
  /**
   * A hold (hold_bot): down on purpose, so lasso does not bring it back and
   * its being gone alerts nobody. Not a stop. `until` null: until released.
   */
  hold: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ until: Schema.NullOr(Schema.String), reason: Schema.NullOr(Schema.String) }),
    ),
  ),
  /**
   * Its liveness as the runner last judged it: ok, starting, stopped, gone,
   * shell, deaf or unknown; `down` once that has been alerted.
   */
  health: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        state: Schema.String,
        reason: Schema.NullOr(Schema.String),
        since: Schema.NullOr(Schema.String),
        down: Schema.Boolean,
        /** This outage was dismissed from the Inbox: it stays out until the next. */
        dismissed: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
  /**
   * Its Claude Code as the daily update check last read it: the version it
   * runs, the one installed on its machine, the newest released, and its
   * last update restart (from, to, when). Null before any check.
   */
  claudeCode: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        running: Schema.NullOr(Schema.String),
        installed: Schema.NullOr(Schema.String),
        latest: Schema.NullOr(Schema.String),
        checkedAt: Schema.NullOr(Schema.String),
        updated: Schema.NullOr(
          Schema.Struct({ from: Schema.String, to: Schema.String, at: Schema.String }),
        ),
      }),
    ),
  ),
})
export type Bot = typeof Bot.Type

/**
 * One entry of a bot's environment, its folder's fnox store. Its value is
 * never listed: `GET /api/bots/<name>/env/<key>` reveals it to the admin.
 */
export const BotEnvEntry = Schema.Struct({
  name: Schema.String,
  /** False only for a value kept by a `plain` provider, which is not encrypted. */
  secret: Schema.Boolean,
  /** The fnox provider that holds it, by name, when the store says. */
  provider: Schema.NullOr(Schema.String),
  /** The value of an entry that is not secret (a `plain` provider's, kept in fnox.toml as written). */
  value: Schema.optionalKey(Schema.String),
})
export type BotEnvEntry = typeof BotEnvEntry.Type

/**
 * One server of a bot's `.mcp.json`, as lasso shows it: what runs or where it
 * is, and the names of its environment and headers. A value is shown only
 * when it names an entry of the bot's environment (`${NAME}`); anything else
 * is `(set)`, since it may be a credential.
 */
export const BotMcpServer = Schema.Struct({
  granted: Schema.optionalKey(Schema.Boolean),
  enabled: Schema.optionalKey(Schema.Boolean),
  written: Schema.optionalKey(Schema.Boolean),
  conflict: Schema.optionalKey(Schema.Boolean),
  needsRestart: Schema.optionalKey(Schema.Boolean),
  inherited: Schema.optionalKey(Schema.Boolean),
  gateway: Schema.optionalKey(Schema.Boolean),
  tools: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  name: Schema.String,
  kind: Schema.Literals(["stdio", "http", "sse", "other"]),
  command: Schema.NullOr(Schema.String),
  args: Schema.Array(Schema.String),
  url: Schema.NullOr(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  headers: Schema.Record(Schema.String, Schema.String),
  /** Written by lasso on connect or start (chat, tools and gateway). */
  managed: Schema.Boolean,
})
export type BotMcpServer = typeof BotMcpServer.Type

/**
 * One of a bot's connections, as `GET /api/bots/<name>/connections` sorts
 * them. A channel is launched with Claude Code's development-channels flag
 * and declares `claude/channel`: it pushes messages INTO the session
 * (WhatsApp, mail). lasso-chat is listed as a channel, since people and jobs
 * reach the bot through it, but it is no claude/channel server: lasso types
 * its events into the bot's terminal. A tool server only offers tools.
 */
export const BotConnection = Schema.Struct({
  name: Schema.String,
  /** channel: launched as one, or able to be (declares it, off); tools: a plain tool server. */
  role: Schema.Literals(["channel", "tools"]),
  /** Whether the bot's launch names it as a channel (its `channel` or `channels`). */
  launched: Schema.Boolean,
  /** Whether its source declares `claude/channel`: read from its script where it names one. */
  capability: Schema.Literals(["declared", "absent", "unknown"]),
  /** What a channel carries, such as WhatsApp messages, when lasso can tell. */
  carries: Schema.NullOr(Schema.String),
  /** Whether its process runs under the bot's session now; null when the bot is stopped or lasso cannot tell. */
  live: Schema.NullOr(Schema.Literals(["up", "down"])),
  /** What is worth knowing about it, such as a channel that cannot start. */
  note: Schema.NullOr(Schema.String),
  /** Its entry in the bot's .mcp.json, or null when the launch names a server the file lacks. */
  server: Schema.NullOr(BotMcpServer),
})
export type BotConnection = typeof BotConnection.Type

/** Another machine herdr-core reaches, over ssh or a command. */
export const Machine = Schema.Struct({
  name: Schema.String,
  /** connected, connecting, or why it is not. */
  state: Schema.String,
  target: Schema.String,
  /** Reached through a command of its own (`hc machine add --via`) instead of plain ssh. */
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
  /** The Claude Code session it ran, which a resume continues; absent for one parked before lasso kept it. */
  session: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The terminal it was and that terminal's name, so an old link to its page finds it; absent for one archived before lasso kept them. */
  address: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type Parked = typeof Parked.Type

/**
 * `GET /api/seen` answers `{seen}`: the turn of each terminal the person has
 * looked at. `POST /api/seen {terminal, turn}` marks one. Shared by every
 * browser, so a card dismissed on the phone is gone on the desk.
 */
export const SeenMark = Schema.Struct({ terminal: Schema.String, turn: Schema.Number })
export type SeenMark = typeof SeenMark.Type

/**
 * A model profile: the environment an agent or bot that names it starts with,
 * for a session that should not run on the person's own Claude Code
 * subscription. No profile is plain `claude`; there is no default profile.
 * `baseUrl` is "lasso" (lasso's model gateway, which serves
 * `<provider>/<model>` ids), "" (Claude Code's own endpoint) or a URL. Each
 * model slot left empty is not set (on the gateway it takes `model`).
 * `authToken` is a reference (`op://…`, `env:NAME`) or "", never a token:
 * one typed in is kept in lasso and only `authTokenSet` says it is there.
 * `GET /api/profiles`, `PUT /api/profiles/:name`, `DELETE /api/profiles/:name`.
 */
export const Profile = Schema.Struct({
  name: Schema.String,
  baseUrl: Schema.String,
  /** ANTHROPIC_MODEL: the session's own model. */
  model: Schema.String,
  /** ANTHROPIC_DEFAULT_OPUS_MODEL, _SONNET_, _HAIKU_: what each alias asks. */
  opus: Schema.String,
  sonnet: Schema.String,
  haiku: Schema.String,
  /** CLAUDE_CODE_SUBAGENT_MODEL. */
  subagent: Schema.String,
  /** ANTHROPIC_AUTH_TOKEN, as a reference; "" when none or when a value is kept. */
  authToken: Schema.String,
  /** True when a token was typed in and is kept in lasso; its value is never returned. */
  authTokenSet: Schema.optional(Schema.Boolean),
  /** More variables, as written. */
  env: Schema.Record(Schema.String, Schema.String),
})
export type Profile = typeof Profile.Type

/** The picker needs to know which profiles can take gateway overrides. */
export const ModelProfile = Schema.Struct({
  gateway: Schema.optionalKey(Schema.Boolean),
  session: Schema.Array(Schema.String),
  subagent: Schema.Array(Schema.String),
  fast: Schema.Array(Schema.String),
})
export type ModelProfile = typeof ModelProfile.Type

/**
 * `GET /api/models` and `PUT /api/models`: the subagent types the lasso mod
 * offers (`agents`). `profiles` lists each profile's gateway flag with empty chains,
 * and `active` is always null; a PUT changes `agents` only.
 */
export const ModelSettings = Schema.Struct({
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
  /** Listed only: false when it is switched off (offered nowhere, served by no one). */
  available: Schema.optional(Schema.Boolean),
  /** When a refresh of the provider's model list first found it (ISO); none for one named by hand. */
  addedAt: Schema.optional(Schema.String),
  /** The provider's model list stopped offering it: kept so nothing naming it breaks silently. */
  gone: Schema.optional(Schema.Boolean),
})
export type ProviderModel = typeof ProviderModel.Type

/**
 * A model provider behind lasso's model gateway (`/llm`). A session asks for
 * `<name>/<model id>`. `key` is a secret reference (`op://vault/item/field` or
 * `env:NAME`), never the key. The `codex` provider is detected, not saved.
 */
export const Provider = Schema.Struct({
  name: Schema.String,
  baseUrl: Schema.String,
  /** `codex`: ChatGPT's Codex backend, through this machine's Codex login. */
  /** `subscription`: the Claude Code sign-in's own models, listed only, which a session asks Anthropic for itself. */
  api: Schema.Literals(["openai-chat", "anthropic", "codex", "subscription"]),
  key: Schema.String,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  models: Schema.Array(ProviderModel),
  /** Found on this machine (the Codex login), not set up: read-only, never saved. */
  detected: Schema.optional(Schema.Boolean),
  /** Listed only: the last time lasso read its model list (ISO), and why the last try failed. */
  refreshed: Schema.optional(
    Schema.Struct({ at: Schema.String, error: Schema.optional(Schema.String) }),
  ),
})
export type Provider = typeof Provider.Type

/** `<provider>/<model>`: the provider's name, then the id as the provider knows it. */
export function findModel(
  providers: ReadonlyArray<Provider>,
  id: string,
): { provider: Provider; model: ProviderModel } | undefined {
  const slash = id.indexOf("/")
  if (slash <= 0) return undefined
  const provider = providers.find((one) => one.name === id.slice(0, slash))
  const model = provider?.models.find((one) => one.id === id.slice(slash + 1))
  return provider && model ? { provider, model } : undefined
}

/**
 * `GET /api/naming` and `PUT /api/naming`: how lasso names a new agent (from
 * its prompt) and a new terminal (from its command and folder) when no title
 * was given. `model` is a gateway model, `<provider>/<model id>`, asked first;
 * `fallback` is what is asked when there is none or it fails.
 */
/**
 * An OpenAI-compatible endpoint for lasso's own errands (naming): its base
 * URL (`…/v1`), the model asked, and its API key as a reference
 * (`op://vault/item/field`, or an environment variable's name), never the key.
 */
export const NamingLlm = Schema.Struct({
  baseUrl: Schema.String,
  model: Schema.String,
  key: Schema.String,
})
export type NamingLlm = typeof NamingLlm.Type

export const NamingSettings = Schema.Struct({
  /** The OpenAI-compatible endpoint asked first (today's lasso's Internal AI); null for none. */
  llm: Schema.NullOr(NamingLlm),
  /** claude: then the local agent CLIs in turn (claude, codex, opencode, omp, pi); none: the endpoint alone. */
  fallback: Schema.Literals(["claude", "none"]),
  agents: Schema.Boolean,
  terminals: Schema.Boolean,
})
export type NamingSettings = typeof NamingSettings.Type

/**
 * A browser lasso keeps for agents and bots, as `GET /api/browsers` lists it:
 * launched by lasso with a profile of its own (optionally through a proxy),
 * or a remote one at its DevTools address. Its address is never listed; a
 * holder gets it as LASSO_BROWSER_URL, the admin from `browser_address`.
 */
export const Browser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["launch", "remote"]),
  /** A remote browser's DevTools address, http(s)://host:port. */
  cdpUrl: Schema.NullOr(Schema.String),
  /** socks5://, socks4://, http:// or https:// host:port, without credentials. */
  proxy: Schema.NullOr(Schema.String),
  /** Chromium's --proxy-bypass-list, such as "localhost;*.internal". */
  proxyBypass: Schema.NullOr(Schema.String),
  headless: Schema.Boolean,
  /** More Chromium flags, each --name or --name=value. */
  extraArgs: Schema.Array(Schema.String),
  /** Stopped after this long with no client; 0 keeps it running. */
  idleStopMinutes: Schema.Number,
  /** Bot names, and "agents" for agents started with it. */
  grants: Schema.Array(Schema.String),
  /** Given to every new agent that names no browser. */
  defaultForAgents: Schema.Boolean,
  running: Schema.Boolean,
  pid: Schema.NullOr(Schema.Number),
  /** Why the last launch failed. */
  error: Schema.NullOr(Schema.String),
  /** A remote browser's: whether it answered at its DevTools address just now. */
  reachable: Schema.optionalKey(Schema.Boolean),
})
export type Browser = typeof Browser.Type

export * from "./theme.ts"
export * from "./inbox.ts"
export * from "./askurl.ts"
export * from "./notice.ts"

/**
 * The person's next meeting, read from their CalDAV calendar
 * (`GET /api/calendar/next`): one under way counts until it ends. Times are
 * ISO instants; `link` is the first web link the event names (its URL, then
 * its location, then its description), usually where to join.
 */
export const Meeting = Schema.Struct({
  title: Schema.String,
  start: Schema.String,
  end: Schema.NullOr(Schema.String),
  location: Schema.NullOr(Schema.String),
  link: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
})
export type Meeting = typeof Meeting.Type

export * from "./gateway.ts"
export * from "./mcp.ts"

export { shareErrors, shareErrorText } from "./share-errors.ts"
export * from "./plan.ts"
export * from "./jobui.ts"
