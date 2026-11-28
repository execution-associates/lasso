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
})
export type AgentDetail = typeof AgentDetail.Type

/** A parley job, and the command that makes it a watch. */
export const JobRow = Schema.Struct({
  ...Job.fields,
  command: Schema.optionalKey(Schema.String),
})
export type JobRow = typeof JobRow.Type

export const World = Schema.Struct({
  connected: Schema.Boolean,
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
})
export type World = typeof World.Type
