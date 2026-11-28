// Gate's admin API as the UI reads it: which agent sees which upstream MCP
// server, which of its tools, and which skills. Gate is reached only through
// lasso's own door, `/api/gate`. A lasso bot is a gate agent of the same name.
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

export const grantOf = (matrix: Matrix, agent: string, upstream: string): Grant | undefined =>
  matrix.grants.find((grant) => grant.agent === agent && grant.upstream === upstream)

const nothing: GrantDraft = { access: { mode: "tools", tools: [] }, skills: { mode: "none" } }

/** A grant as a draft; no grant is a draft that grants nothing. */
export const draftOfGrant = (grant: Grant | undefined): GrantDraft =>
  grant === undefined
    ? nothing
    : {
        access: grant.access,
        ...(grant.pinned === undefined ? {} : { pinned: grant.pinned }),
        skills: grant.skills,
      }

const skillCount = (access: SkillAccess, total: number): number =>
  access.mode === "all" ? total : access.mode === "named" ? access.names.length : 0

/** Whether a draft grants nothing, which is the same as no grant. */
export const grantsNothing = (draft: GrantDraft): boolean =>
  draft.access.mode === "tools" &&
  draft.access.tools.length === 0 &&
  (draft.skills.mode === "none" ||
    (draft.skills.mode === "named" && draft.skills.names.length === 0))

export interface Cell {
  readonly kind: "all" | "some" | "none"
  /** `all`, `2 of 5`, `none`, or `skills only`. */
  readonly text: string
}

/** What one cell of the matrix says: all of the upstream's tools, some, or none. */
export const cellOf = (grant: Grant | undefined, upstream: Upstream): Cell => {
  if (grant === undefined) return { kind: "none", text: "none" }
  if (grant.access.mode === "all") return { kind: "all", text: "all" }
  const total = upstream.tools.length
  const granted = grant.access.tools.length
  if (granted === 0) {
    return skillCount(grant.skills, upstream.skills.length) > 0
      ? { kind: "some", text: "skills only" }
      : { kind: "none", text: "none" }
  }
  return { kind: "some", text: `${granted} of ${Math.max(total, granted)}` }
}

/** The tools a draft grants, by name. */
export const grantedTools = (draft: GrantDraft, upstream: Upstream): ReadonlyArray<string> =>
  draft.access.mode === "all" ? upstream.tools.map((tool) => tool.name) : draft.access.tools

/** The tools a draft pins: its own list, else the upstream's. */
export const pinnedTools = (draft: GrantDraft, upstream: Upstream): ReadonlyArray<string> =>
  draft.pinned ?? upstream.pinned

/**
 * The draft once the person picks every tool, named tools, or none. Named
 * starts from what was granted, so going from all to named unticks nothing.
 * None is no grant at all.
 */
export const withAccess = (
  draft: GrantDraft,
  upstream: Upstream,
  mode: "all" | "tools" | "none",
): GrantDraft | null =>
  mode === "none"
    ? null
    : mode === "all"
      ? { ...draft, access: { mode: "all" } }
      : { ...draft, access: { mode: "tools", tools: grantedTools(draft, upstream) } }

const toggled = (list: ReadonlyArray<string>, name: string, on: boolean): ReadonlyArray<string> =>
  on ? (list.includes(name) ? list : [...list, name]) : list.filter((one) => one !== name)

/** The draft with one tool granted or not. Unticking one of all names the rest. */
export const withTool = (
  draft: GrantDraft,
  upstream: Upstream,
  tool: string,
  granted: boolean,
): GrantDraft => ({
  ...draft,
  access: { mode: "tools", tools: toggled(grantedTools(draft, upstream), tool, granted) },
})

/** The draft with one tool pinned or not, as this grant's own list from now on. */
export const withPin = (
  draft: GrantDraft,
  upstream: Upstream,
  tool: string,
  pinned: boolean,
): GrantDraft => ({ ...draft, pinned: toggled(pinnedTools(draft, upstream), tool, pinned) })

/** The draft following the upstream's pins again. */
export const withDefaultPins = (draft: GrantDraft): GrantDraft => ({
  access: draft.access,
  skills: draft.skills,
})

/** Skill access once the person picks all, named or none; named starts from what was allowed. */
export const withSkillMode = (
  access: SkillAccess,
  all: ReadonlyArray<string>,
  mode: "all" | "named" | "none",
): SkillAccess =>
  mode === "named"
    ? {
        mode,
        names: access.mode === "all" ? all : access.mode === "named" ? access.names : [],
      }
    : { mode }

/** Skill access with one skill allowed or not. */
export const withSkill = (
  access: SkillAccess,
  all: ReadonlyArray<string>,
  name: string,
  allowed: boolean,
): SkillAccess => ({
  mode: "named",
  names: toggled(
    access.mode === "all" ? all : access.mode === "named" ? access.names : [],
    name,
    allowed,
  ),
})

export const skillAllowed = (access: SkillAccess, name: string): boolean =>
  access.mode === "all" || (access.mode === "named" && access.names.includes(name))

/** Skill access in a word or two: `all`, `2 of 5`, `none`. */
export const skillsText = (access: SkillAccess, total: number): string =>
  access.mode === "all"
    ? "all"
    : access.mode === "none" || access.names.length === 0
      ? "none"
      : `${access.names.length} of ${Math.max(total, access.names.length)}`

export interface GateRequest {
  readonly method: "PUT" | "DELETE"
  readonly path: string
  readonly body?: GrantDraft
}

/**
 * The request that makes a grant what the draft says. A grant is replaced
 * whole, and a draft that grants nothing deletes it.
 */
export const requestOfGrant = (
  agent: string,
  upstream: string,
  draft: GrantDraft | null,
): GateRequest => {
  const path = `/api/gate/grants/${encodeURIComponent(agent)}/${encodeURIComponent(upstream)}`
  return draft === null || grantsNothing(draft)
    ? { method: "DELETE", path }
    : { method: "PUT", path, body: draft }
}

/** The matrix with one grant as the draft says, before gate has answered. */
export const withGrant = (
  matrix: Matrix,
  agent: string,
  upstream: string,
  draft: GrantDraft | null,
): Matrix => {
  const rest = matrix.grants.filter(
    (grant) => !(grant.agent === agent && grant.upstream === upstream),
  )
  return {
    ...matrix,
    grants:
      draft === null || grantsNothing(draft) ? rest : [...rest, { agent, upstream, ...draft }],
  }
}

/** The matrix with one agent's own settings changed. */
export const withAgent = (
  matrix: Matrix,
  name: string,
  change: { readonly skills?: SkillAccess; readonly mode?: AgentMode },
): Matrix => ({
  ...matrix,
  agents: matrix.agents.map((agent) => (agent.name === name ? { ...agent, ...change } : agent)),
})

/** A cell's place in the page's bookkeeping; an empty upstream is gate's own column. */
export const cellKey = (agent: string, upstream: string | null): string =>
  `${agent}/${upstream ?? ""}`

/** What the dot beside an upstream says. */
export const upstreamAttention = (
  status: Upstream["status"],
): "done" | "working" | "error" | "quiet" =>
  status === "running"
    ? "done"
    : status === "starting"
      ? "working"
      : status === "error"
        ? "error"
        : "quiet"

/** How an upstream is reached, in one line, with no value that could be a secret. */
export const reachOf = (spec: UpstreamSpec): string =>
  spec.kind === "http" ? spec.url : [spec.command, ...(spec.args ?? [])].join(" ")

/** What the form for a new upstream holds. */
export interface UpstreamDraft {
  readonly name: string
  readonly kind: "stdio" | "http"
  readonly command: string
  /** One argument per line. */
  readonly args: string
  readonly url: string
  /** Environment for stdio, headers for http: names and references. */
  readonly pairs: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

export const emptyUpstream: UpstreamDraft = {
  name: "",
  kind: "stdio",
  command: "",
  args: "",
  url: "",
  pairs: [],
}

export type CheckedUpstream =
  | { readonly ok: true; readonly upstream: { readonly name: string; readonly spec: UpstreamSpec } }
  | { readonly ok: false; readonly field: string; readonly reason: string }

/** The upstream a draft asks for, or the first thing wrong with it. The rules are gate's. */
export const checkUpstream = (draft: UpstreamDraft): CheckedUpstream => {
  const name = draft.name.trim()
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name)) {
    return {
      ok: false,
      field: "name",
      reason: "A server's name is 1 to 32 of a-z, 0-9 and -, and starts with a letter or a digit.",
    }
  }
  const pairs: Record<string, string> = {}
  for (const pair of draft.pairs) {
    const key = pair.name.trim()
    const value = pair.value.trim()
    if (key === "" && value === "") continue
    const what = draft.kind === "stdio" ? "variable" : "header"
    if (key === "") return { ok: false, field: "pairs", reason: `A ${what} has a name.` }
    if (key in pairs) return { ok: false, field: "pairs", reason: `${key} is there twice.` }
    if (value === "") return { ok: false, field: "pairs", reason: `${key} has no value.` }
    pairs[key] = value
  }
  const some = Object.keys(pairs).length > 0
  if (draft.kind === "stdio") {
    const command = draft.command.trim()
    if (command === "")
      return { ok: false, field: "command", reason: "A stdio server has a command." }
    const args = draft.args
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
    return {
      ok: true,
      upstream: {
        name,
        spec: {
          kind: "stdio",
          command,
          ...(args.length > 0 ? { args } : {}),
          ...(some ? { env: pairs } : {}),
        },
      },
    }
  }
  const url = draft.url.trim()
  if (!/^https?:\/\/\S+$/.test(url)) {
    return {
      ok: false,
      field: "url",
      reason: "An http server has a URL that starts with http:// or https://.",
    }
  }
  return {
    ok: true,
    upstream: { name, spec: { kind: "http", url, ...(some ? { headers: pairs } : {}) } },
  }
}
