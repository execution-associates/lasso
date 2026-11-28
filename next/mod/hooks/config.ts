// ~/.config/lasso/models.json: the subagent types the lasso server and this mod both
// read and write. Pure (no `$`), so tests run it directly. models.schema.json is its
// contract. A model profile is not kept here: it is a set of environment variables
// lasso gives a session it starts (ANTHROPIC_BASE_URL, ANTHROPIC_MODEL, …).

/** The model gateway: lasso's own server, on loopback (LASSO_GATEWAY_URL when lasso gives another address). */
export const DEFAULT_GATEWAY = "http://127.0.0.1:8390/llm"

export type AgentEntry = {
  name: string
  model: string
  description: string
  prompt: string | null
  effort: string | null
}
export type Config = {
  agents: AgentEntry[]
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const

/** What a missing file is created as: no agents. */
export const DEFAULT_FILE = { agents: [] }

export const serialize = (raw: unknown) => `${JSON.stringify(raw, null, 2)}\n`

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const MODEL = /^[^\s"\\]{1,200}$/
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const defaultDescription = (model: string) =>
  `A general-purpose worker on ${model || "another model"}: hand it self-contained tasks (research, code changes, analysis) with everything it needs in the prompt.`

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

  return { ok: true, config: { agents }, raw, warnings }
}

export const EMPTY_CONFIG: Config = { agents: [] }

// ---- edits: each takes the file's object as read and returns the one to write,
// leaving every key it does not own as it was (the server may keep more there).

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
