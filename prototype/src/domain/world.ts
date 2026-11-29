// Everything the prototype knows, as one value: the shapes lasso's server
// sends (protocol.ts, parley.ts), plus the few facts the mock needs
// that the server would compute or hold elsewhere. In the real app each part
// comes from its own endpoint; here the root component holds them all.
import { Schema } from "effect"
import {
  Bot,
  ChangedFile,
  Machine,
  ModelSettings,
  Parked,
  Project,
  Provider,
  Terminal,
} from "../protocol.ts"
import { Ask, Job, Message, Thread } from "./parley.ts"

/** One line of a Claude Code screen, as the mock draws it. */
export const Line = Schema.Struct({
  kind: Schema.Literals(["prompt", "say", "tool", "out", "dim", "ok", "err"]),
  text: Schema.String,
})
export type Line = typeof Line.Type

/** A changed file with its counts and its part of the unified diff. */
export const FileChange = Schema.Struct({
  ...ChangedFile.fields,
  added: Schema.Number,
  removed: Schema.Number,
  diff: Schema.String,
})
export type FileChange = typeof FileChange.Type

/**
 * One question of Claude Code's AskUserQuestion, which carries up to four,
 * each single or multi-select. The status message holds only the first; the
 * full set is what the dialog shows.
 */
export const AskQuestion = Schema.Struct({
  /** A short tag for the question, as the dialog's tab shows it. */
  header: Schema.String,
  text: Schema.String,
  options: Schema.Array(Schema.String),
  multi: Schema.Boolean,
})
export type AskQuestion = typeof AskQuestion.Type

/** One quota window, as `GET /api/usage` reports it (src/usage.go). */
export const UsageLimit = Schema.Struct({
  label: Schema.String,
  percent: Schema.Number,
  resetsAt: Schema.optionalKey(Schema.String),
  countdown: Schema.optionalKey(Schema.Boolean),
  elapsedPct: Schema.Number,
  /** The mock's own: how long the window is, so elapsed and the countdown tick live. */
  windowMs: Schema.Number,
})
export type UsageLimit = typeof UsageLimit.Type

export const UsageProvider = Schema.Struct({
  name: Schema.String,
  plan: Schema.optionalKey(Schema.String),
  limits: Schema.Array(UsageLimit),
  err: Schema.optionalKey(Schema.String),
})
export type UsageProvider = typeof UsageProvider.Type

export const Todo = Schema.Struct({
  text: Schema.String,
  state: Schema.Literals(["done", "active", "pending"]),
})
export type Todo = typeof Todo.Type

/**
 * One event of a Claude Code session, as the chat view reads it from the
 * transcript JSONL (~/.claude/projects/<encoded cwd>/<session>.jsonl): what
 * the person wrote, the assistant's text and thinking, its tool calls with
 * their input and output, a subagent's task, the todo list, a child
 * terminal it started, the end of a turn. Mocked here as already parsed.
 */
export const ChatEvent = Schema.Struct({
  kind: Schema.Literals([
    "user",
    "text",
    "thinking",
    "tool",
    "task",
    "todos",
    "spawn",
    "turnEnd",
    "interrupted",
    "note",
  ]),
  text: Schema.optionalKey(Schema.String),
  seconds: Schema.optionalKey(Schema.Number),
  /** A tool's name (Read, Bash, Edit, Write, Grep, TodoWrite) and what it acted on. */
  name: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  diff: Schema.optionalKey(Schema.String),
  added: Schema.optionalKey(Schema.Number),
  removed: Schema.optionalKey(Schema.Number),
  todos: Schema.optionalKey(Schema.Array(Todo)),
  /** A subagent's own tool calls, folded inside its task. */
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ name: Schema.String, target: Schema.String, summary: Schema.String }),
    ),
  ),
  /** The child terminal a spawn started. */
  address: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ path: Schema.String, added: Schema.Number, removed: Schema.Number }),
    ),
  ),
})
export type ChatEvent = typeof ChatEvent.Type

/** What the agent's page shows beyond its terminal record. */
export const AgentDetail = Schema.Struct({
  model: Schema.String,
  profile: Schema.String,
  screen: Schema.Array(Line),
  files: Schema.Array(FileChange),
  /** Uncommitted changes in its worktree: closing it asks first. */
  dirty: Schema.Boolean,
  /** The status lines a working agent moves through. */
  steps: Schema.Array(Schema.String),
  /** Its one-line summary once its turn ends. */
  finish: Schema.String,
  /** Its session as the chat view shows it; absent, the chat is read from its screen. */
  chat: Schema.optionalKey(Schema.Array(ChatEvent)),
  /** A command the agent starts as a child terminal once it is let go on (`hc run --bg`). */
  spawn: Schema.optionalKey(Schema.String),
  /** The questions of its open AskUserQuestion, when it asks more than one. */
  questions: Schema.optionalKey(Schema.Array(AskQuestion)),
})
export type AgentDetail = typeof AgentDetail.Type

/** A parley job, and the command that makes it a watch. */
export const JobRow = Schema.Struct({
  ...Job.fields,
  command: Schema.optionalKey(Schema.String),
})
export type JobRow = typeof JobRow.Type

/**
 * A bot's fnox store (`fnox.toml` in its folder): which provider holds its
 * values, and which of its variables are secrets. The values are the bot's env.
 */
export const FnoxStore = Schema.Struct({
  provider: Schema.String,
  secret: Schema.Record(Schema.String, Schema.Boolean),
})
export type FnoxStore = typeof FnoxStore.Type

/** One of a bot's MCP servers, from its `.mcp.json`. */
export const McpServer = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["stdio", "http"]),
  target: Schema.String,
  auth: Schema.Literals(["signed-in", "needs-sign-in", "none"]),
  addedBy: Schema.Literals(["bot", "person"]),
})
export type McpServer = typeof McpServer.Type

export const World = Schema.Struct({
  connected: Schema.Boolean,
  fnox: Schema.Record(Schema.String, FnoxStore),
  terminals: Schema.Array(Terminal),
  details: Schema.Record(Schema.String, AgentDetail),
  bots: Schema.Array(Bot),
  /** What each bot is for, in a few words. */
  roles: Schema.Record(Schema.String, Schema.String),
  threads: Schema.Array(Thread),
  messages: Schema.Array(Message),
  /** Unread messages per thread. */
  unread: Schema.Record(Schema.String, Schema.Number),
  asks: Schema.Array(Ask),
  jobs: Schema.Array(JobRow),
  parked: Schema.Array(Parked),
  models: ModelSettings,
  providers: Schema.Array(Provider),
  /**
   * Naming: the model lasso asks first for its own errands, a new agent's
   * title from its prompt and a terminal's from its command (lasso's llm
   * setting and the auto-title toggles), then the CLI chain.
   */
  naming: Schema.Struct({
    model: Schema.String,
    fallback: Schema.Literals(["clis", "none"]),
    agents: Schema.Boolean,
    terminals: Schema.Boolean,
    test: Schema.NullOr(
      Schema.Struct({
        running: Schema.Boolean,
        title: Schema.String,
        ms: Schema.Number,
        by: Schema.String,
      }),
    ),
  }),
  machines: Schema.Array(Machine),
  /** Each bot's own MCP servers, as its `.mcp.json` lists them; the bot edits that file itself. */
  mcp: Schema.Record(Schema.String, Schema.Array(McpServer)),
  /** Each bot's skills: folders in the bot, listed read-only. */
  skills: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  ),
  /** Who may use each bot besides the admin: clients, by email. */
  people: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ email: Schema.String, invited: Schema.Number })),
  ),
  /** Bots whose Access application has drifted from what lasso keeps. */
  drifted: Schema.Record(Schema.String, Schema.Boolean),
  /** Lasso's front door: the Cloudflare connection, the hostname, the admins, client sessions. */
  access: Schema.Struct({
    team: Schema.String,
    account: Schema.String,
    connected: Schema.Boolean,
    hostname: Schema.String,
    admins: Schema.Array(Schema.String),
    sessionHours: Schema.Number,
  }),
  /** Web Push: this lasso's key, and the admin's devices, each with the kinds that interrupt it. */
  push: Schema.Struct({
    key: Schema.Boolean,
    devices: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        added: Schema.Number,
        /** The browser this page runs in. */
        here: Schema.Boolean,
        kinds: Schema.Record(Schema.String, Schema.Boolean),
      }),
    ),
  }),
  projects: Schema.Array(Project),
  usage: Schema.Array(UsageProvider),
})
export type World = typeof World.Type
