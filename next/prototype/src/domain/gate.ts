// The wire shapes of packages/ui/src/domain/gate.ts, copied as they are.
import { Schema } from "effect"

export const SkillAccess = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("all") }),
  Schema.Struct({ mode: Schema.Literal("named"), names: Schema.Array(Schema.String) }),
  Schema.Struct({ mode: Schema.Literal("none") }),
])
export type SkillAccess = typeof SkillAccess.Type

export const Access = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("all") }),
  Schema.Struct({ mode: Schema.Literal("tools"), tools: Schema.Array(Schema.String) }),
])
export type Access = typeof Access.Type

export const UpstreamSpec = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("stdio"),
    command: Schema.String,
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("http"),
    url: Schema.String,
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
])
export type UpstreamSpec = typeof UpstreamSpec.Type

export const Upstream = Schema.Struct({
  name: Schema.String,
  spec: UpstreamSpec,
  /** idle: never asked for. starting. running. error: down, and `detail` says why. */
  status: Schema.Literals(["idle", "starting", "running", "error"]),
  detail: Schema.String,
  /** Its tools, live or as it last reported them. */
  tools: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.optionalKey(Schema.String) }),
  ),
  /** The tools every grant on it pins unless the grant names its own. */
  pinned: Schema.Array(Schema.String),
  skills: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.optionalKey(Schema.String) }),
  ),
})
export type Upstream = typeof Upstream.Type

export const Grant = Schema.Struct({
  agent: Schema.String,
  upstream: Schema.String,
  access: Access,
  /** This grant's own pinned tools; absent, the upstream's apply. */
  pinned: Schema.optionalKey(Schema.Array(Schema.String)),
  skills: SkillAccess,
})
export type Grant = typeof Grant.Type

export const AgentMode = Schema.Literals(["tools", "code"])
export type AgentMode = typeof AgentMode.Type

export const Agent = Schema.Struct({
  name: Schema.String,
  /** Live MCP sessions on this agent's token. */
  sessions: Schema.Number,
  /** Which skills of gate's own library it may load. */
  skills: SkillAccess,
  mode: AgentMode,
})
export type Agent = typeof Agent.Type

export const Matrix = Schema.Struct({
  agents: Schema.Array(Agent),
  upstreams: Schema.Array(Upstream),
  grants: Schema.Array(Grant),
  /** Gate's own skill library. */
  skills: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
})
export type Matrix = typeof Matrix.Type

/** What a grant says, as the panel edits it. `null` is no grant at all. */
export const GrantDraft = Schema.Struct({
  access: Access,
  pinned: Schema.optionalKey(Schema.Array(Schema.String)),
  skills: SkillAccess,
})
export type GrantDraft = typeof GrantDraft.Type
