// Everything the prototype knows, as one value: the shapes lasso's server
// sends (protocol.ts, parley.ts, gate.ts), plus the few facts the mock needs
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
import { Grant, Upstream } from "./gate.ts"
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
  machines: Schema.Array(Machine),
  upstreams: Schema.Array(Upstream),
  grants: Schema.Array(Grant),
  projects: Schema.Array(Project),
  usage: Schema.Array(UsageProvider),
})
export type World = typeof World.Type
