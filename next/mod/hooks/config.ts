// ~/.config/lasso/models.json: the file the lasso server and this mod both read and
// write. Pure (no `$`), so tests run it directly. models.schema.json is its contract.

/** The model gateway of lasso's own server, on loopback: where gateway requests go unless told otherwise. */
export const DEFAULT_GATEWAY = "http://127.0.0.1:8390/llm"

export type Profile = { session: string[]; subagent: string[]; fast: string[] }
export type AgentEntry = {
  name: string
  model: string
  description: string
  prompt: string | null
  effort: string | null
}
export type Config = {
  /** `url` is null when the file names none: the default, or LASSO_GATEWAY_URL, is used. */
  gateway: { url: string | null }
  profiles: Record<string, Profile>
  /** The profile in force; "" when the file names none that exists. */
  active: string
  agents: AgentEntry[]
}

export const EMPTY_PROFILE: Profile = { session: [], subagent: [], fast: [] }
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const

/** What a missing file is created as: one profile with no fallbacks. */
export const DEFAULT_FILE = {
  profiles: { default: { session: [], subagent: [], fast: [] } },
  active: "default",
  agents: [],
}

export const serialize = (raw: unknown) => `${JSON.stringify(raw, null, 2)}\n`

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const MODEL = /^[^\s"\\]{1,200}$/
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const defaultDescription = (model: string) =>
  `A general-purpose worker on ${model || "another model"}: hand it self-contained tasks (research, code changes, analysis) with everything it needs in the prompt.`

/** A chain as written: model ids in order, each kept once. */
function chain(v: unknown, where: string, warnings: string[]): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) {
    warnings.push(`${where} is not a list; ignored`)
    return []
  }
  const out: string[] = []
  for (const m of v) {
    if (typeof m !== "string" || !MODEL.test(m)) {
      warnings.push(`${where}: ${JSON.stringify(m)} is not a model id; skipped`)
      continue
    }
    if (!out.includes(m)) out.push(m)
  }
  return out
}

export type Parsed =
  | { ok: true; config: Config; raw: Record<string, unknown>; warnings: string[] }
  | { ok: false; error: string }

/**
 * Reads the file's text. Lenient where it can be: a bad entry is skipped with a
 * warning and the rest stands; only text that is not a JSON object fails.
 */
export function parseConfig(text: string): Parsed {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return { ok: false, error: `models.json is not JSON (${(e as Error).message})` }
  }
  if (!isObject(raw)) return { ok: false, error: "models.json must hold a JSON object" }
  const warnings: string[] = []

  let url: string | null = null
  const g = raw.gateway
  if (isObject(g) && typeof g.url === "string" && g.url.trim()) {
    if (/^https?:\/\/[^/\s]+/.test(g.url.trim())) url = g.url.trim().replace(/\/+$/, "")
    else warnings.push(`gateway.url ${JSON.stringify(g.url)} is not an http(s) URL; ignored`)
  }

  const profiles: Record<string, Profile> = {}
  if (isObject(raw.profiles)) {
    for (const [name, p] of Object.entries(raw.profiles)) {
      if (!NAME.test(name)) {
        warnings.push(
          `profile ${JSON.stringify(name)}: a name is lowercase letters, digits and hyphens; skipped`,
        )
        continue
      }
      if (name === "none") {
        warnings.push(
          "a profile cannot be named none (LASSO_MODEL_PROFILE=none means no profile); skipped",
        )
        continue
      }
      if (!isObject(p)) {
        warnings.push(`profile ${name} is not an object; skipped`)
        continue
      }
      profiles[name] = {
        session: chain(p.session, `profiles.${name}.session`, warnings),
        subagent: chain(p.subagent, `profiles.${name}.subagent`, warnings),
        fast: chain(p.fast, `profiles.${name}.fast`, warnings),
      }
    }
  } else if (raw.profiles !== undefined) warnings.push("profiles is not an object; ignored")

  let active = typeof raw.active === "string" ? raw.active : ""
  if (active && !profiles[active]) {
    warnings.push(
      `active names profile ${JSON.stringify(active)}, which is not defined; no profile is in force`,
    )
    active = ""
  }

  const agents: AgentEntry[] = []
  if (Array.isArray(raw.agents)) {
    for (const a of raw.agents) {
      if (!isObject(a) || typeof a.name !== "string" || !NAME.test(a.name)) {
        warnings.push(
          `agent ${JSON.stringify(isObject(a) ? a.name : a)}: a name is lowercase letters, digits and hyphens; skipped`,
        )
        continue
      }
      if (typeof a.model !== "string" || !MODEL.test(a.model)) {
        warnings.push(`agent ${a.name} has no model; skipped`)
        continue
      }
      if (agents.some((x) => x.name === a.name)) {
        warnings.push(`agent ${a.name} is listed twice; the first stands`)
        continue
      }
      agents.push({
        name: a.name,
        model: a.model,
        description:
          typeof a.description === "string" && a.description.trim()
            ? a.description.trim()
            : defaultDescription(a.model),
        prompt: typeof a.prompt === "string" && a.prompt.trim() ? a.prompt : null,
        effort:
          typeof a.effort === "string" && (EFFORTS as readonly string[]).includes(a.effort)
            ? a.effort
            : null,
      })
    }
  } else if (raw.agents !== undefined) warnings.push("agents is not a list; ignored")

  return { ok: true, config: { gateway: { url }, profiles, active, agents }, raw, warnings }
}

export const EMPTY_CONFIG: Config = { gateway: { url: null }, profiles: {}, active: "", agents: [] }

export const activeProfile = (c: Config): Profile => c.profiles[c.active] ?? EMPTY_PROFILE

/** The profile one session follows, and where that choice came from. */
export type Followed = {
  /** The profile's name; "" when the session follows none. */
  name: string
  profile: Profile
  /** `environment`: LASSO_MODEL_PROFILE named it (or said `none`). `file`: the file's `active`. */
  source: "environment" | "file"
  /** Set when the environment names a profile the file does not define: the session follows none. */
  problem: string | null
}

/**
 * Which profile a session follows: LASSO_MODEL_PROFILE when set (`none` for no
 * fallbacks at all; a name the file does not define is none too, with a problem to
 * log), else the file's `active`.
 */
export function followedProfile(c: Config, env: string | undefined | null): Followed {
  const name = (env ?? "").trim()
  if (name === "")
    return { name: c.active, profile: activeProfile(c), source: "file", problem: null }
  if (name === "none")
    return { name: "", profile: EMPTY_PROFILE, source: "environment", problem: null }
  const profile = c.profiles[name]
  if (profile) return { name, profile, source: "environment", problem: null }
  return {
    name: "",
    profile: EMPTY_PROFILE,
    source: "environment",
    problem: `LASSO_MODEL_PROFILE names profile ${JSON.stringify(name)}, which models.json does not define; this session has no fallbacks`,
  }
}

// ---- edits: each takes the file's object as read and returns the one to write,
// leaving every key it does not own as it was (the server may keep more there).

export function withActive(raw: Record<string, unknown>, name: string): Record<string, unknown> {
  return { ...raw, active: name }
}

/** A chain typed as text: ids split on commas, spaces or arrows, each kept once. */
export function parseChainText(text: string): string[] {
  const out: string[] = []
  for (const m of text
    .split(/[\s,]+|->|→/)
    .map((s) => s.trim())
    .filter(Boolean))
    if (!out.includes(m)) out.push(m)
  return out
}

export function withChain(
  raw: Record<string, unknown>,
  profile: string,
  which: "session" | "subagent" | "fast",
  chain: readonly string[],
): Record<string, unknown> {
  const profiles = isObject(raw.profiles) ? raw.profiles : {}
  const before = isObject(profiles[profile]) ? (profiles[profile] as Record<string, unknown>) : {}
  return { ...raw, profiles: { ...profiles, [profile]: { ...before, [which]: [...chain] } } }
}

export function withAgent(
  raw: Record<string, unknown>,
  agent: {
    name: string
    model: string
    description?: string
    prompt?: string | null
    effort?: string | null
  },
  replaces?: string,
): Record<string, unknown> {
  const list = Array.isArray(raw.agents) ? [...raw.agents] : []
  const at = list.findIndex((a) => isObject(a) && a.name === (replaces ?? agent.name))
  const before = at >= 0 && isObject(list[at]) ? (list[at] as Record<string, unknown>) : {}
  const next: Record<string, unknown> = { ...before, name: agent.name, model: agent.model }
  for (const k of ["description", "prompt", "effort"] as const) {
    const v = agent[k]
    if (v === undefined) continue
    if (v === null || v === "") delete next[k]
    else next[k] = v
  }
  if (at >= 0) list[at] = next
  else list.push(next)
  return { ...raw, agents: list }
}

export function withoutAgent(raw: Record<string, unknown>, name: string): Record<string, unknown> {
  return {
    ...raw,
    agents: (Array.isArray(raw.agents) ? raw.agents : []).filter(
      (a) => !(isObject(a) && a.name === name),
    ),
  }
}

export const validName = (s: string) => NAME.test(s)
export const validModel = (s: string) => MODEL.test(s)
