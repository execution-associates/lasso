// Which model requests go to lasso's model gateway, and how. The gateway speaks
// plain Anthropic Messages: a request goes to it unchanged in body, and it answers
// with Anthropic's stream events and error shapes. Pure (no `$`), so tests run it.
import type { AgentEntry } from "./config"

/**
 * How the signature begins on the `thinking` blocks the gateway makes from a
 * provider's reasoning: `lasso-llm:<provider>/<model>`. It is the gateway's
 * placeholder, not Anthropic's: Anthropic refuses it, so such blocks are removed
 * from a request on its way there.
 */
export const GATEWAY_THINKING_PREFIX = "lasso-llm:"

const signedByGateway = (b: any) =>
  b &&
  (b.type === "thinking" || b.type === "redacted_thinking") &&
  typeof b.signature === "string" &&
  b.signature.startsWith(GATEWAY_THINKING_PREFIX)

/** `/v1/messages` or `/v1/messages/count_tokens` with its query, or null for any other URL. */
export function messagesPath(url: string): string | null {
  const m = /^https?:\/\/[^/]+(?:\/[^?]*)?(\/v1\/messages(?:\/count_tokens)?)(\?.*)?$/.exec(url)
  return m ? m[1]! + (m[2] ?? "") : null
}

/** An id the gateway serves: `<provider>/<model>`. Anthropic's own ids carry no `/`. */
export function isGatewayModel(id: string): boolean {
  return /^[^\s/]+\/\S+$/.test(id)
}

const LEAD = /^\{\s*"model"\s*:\s*"([^"\\]{1,300})"/

/** The model a request body names at its top level, or null. The engine writes it first, so most bodies are never parsed. */
export function topModel(body: string): string | null {
  const m = LEAD.exec(body)
  if (m) return m[1]!
  if (!body.includes('"model"')) return null
  try {
    const top = JSON.parse(body)?.model
    return typeof top === "string" ? top : null
  } catch {
    return null
  }
}

/**
 * Headers for the gateway: the session's Claude credentials removed (the login,
 * an API key, cookies, and the OAuth capability in `anthropic-beta`), and the
 * gateway's own key as the Bearer token when there is one.
 */
export function gatewayHeaders(
  h: Record<string, string> | undefined,
  key: string | null,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h ?? {})) {
    const l = k.toLowerCase()
    if (
      v === "[redacted]" ||
      l === "authorization" ||
      l === "x-api-key" ||
      l === "cookie" ||
      l === "proxy-authorization"
    )
      continue
    if (l === "anthropic-beta") {
      const kept = v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "" && !/^oauth/i.test(s))
      if (kept.length) out[k] = kept.join(",")
      continue
    }
    out[k] = v
  }
  if (key) out.authorization = `Bearer ${key}`
  return out
}

const SIGNED_BY_GATEWAY = `"signature":"${GATEWAY_THINKING_PREFIX}`

/**
 * A body on its way to Anthropic. A conversation that ran a step on a gateway model
 * holds thinking blocks whose signature begins with the gateway's prefix; they are removed,
 * and a body without any goes on as the same string.
 */
export function anthropicBody(body: string): string {
  if (!body.includes(SIGNED_BY_GATEWAY)) return body
  try {
    const j = JSON.parse(body)
    if (!Array.isArray(j.messages)) return body
    j.messages = j.messages.map((m: any) => {
      if (!m || !Array.isArray(m.content)) return m
      let content = m.content.filter((b: any) => !signedByGateway(b))
      if (content.length === m.content.length) return m
      if (m.role === "assistant" && content.length === 0)
        content = [{ type: "text", text: "(no content)" }]
      return { ...m, content }
    })
    return JSON.stringify(j)
  } catch {
    return body
  }
}

/** A response the mod answers itself: the engine reads it as an API error and does not retry it. */
export function errorValue(status: number, message: string) {
  return {
    value: {
      status,
      ok: false,
      headers: { "content-type": "application/json", "x-should-retry": "false" } as Record<
        string,
        string
      >,
      text: JSON.stringify({ type: "error", error: { type: "api_error", message } }),
    },
  }
}

/** The general-purpose agent's prompt, for configured agents that give none. */
export const GENERAL_PURPOSE_PROMPT = `You are an agent for Claude Code, Anthropic's official CLI for Claude. Given the user's message, you should use the tools available to complete the task. Complete the task fully—don't gold-plate, but don't leave it half-done. When you complete the task, respond with a concise report covering what was done and any key findings — the caller will relay this to the user, so it only needs the essentials.

Your strengths:
- Searching for code, configurations, and patterns across large codebases
- Analyzing multiple files to understand system architecture
- Investigating complex questions that require exploring many files
- Performing multi-step research tasks

Guidelines:
- For file searches: search broadly when you don't know where something lives. Use Read when you know the specific file path.
- For analysis: Start broad and narrow down. Use multiple search strategies if the first doesn't yield results.
- Be thorough: Check multiple locations, consider different naming conventions, look for related files.
- NEVER create files unless they're absolutely necessary for achieving your goal. ALWAYS prefer editing an existing file to creating a new one.
- NEVER proactively create documentation files (*.md) or README files. Only create documentation files if explicitly requested.`

/**
 * The token count a conversation on a model with this context window compacts at,
 * or null to leave Claude Code's own: an unknown window, or one no smaller than the
 * 1M Claude Code gives a model it does not know. Claude Code takes 100K at least.
 */
export function compactWindow(contextWindow: number | null | undefined): number | null {
  if (
    typeof contextWindow !== "number" ||
    !Number.isFinite(contextWindow) ||
    contextWindow <= 0 ||
    contextWindow >= 1_000_000
  )
    return null
  return Math.max(100_000, Math.floor(contextWindow))
}

/** The `$.agent.register` spec for a configured agent; `contextWindow` is its model's, where the gateway told it. */
export function agentSpec(a: AgentEntry, contextWindow?: number | null): Record<string, unknown> {
  const spec: Record<string, unknown> = {
    name: a.name,
    description: a.description,
    prompt: a.prompt ?? GENERAL_PURPOSE_PROMPT,
    model: a.model,
  }
  if (a.effort) spec.effort = a.effort
  // A subagent on an id Claude Code does not know gets a 1M window; autoCompactWindow
  // can only lower that, so a model with a smaller window compacts at its own size.
  const win = compactWindow(contextWindow)
  if (win !== null) spec.autoCompactWindow = win
  return spec
}

export type GatewayModel = {
  id: string
  contextWindow: number | null
  maxOutputTokens: number | null
}

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null)

/**
 * The models in the gateway's `GET /v1/models` answer, `{ data: [{ id, context_window?,
 * max_output_tokens? }] }` as Anthropic lists models, sorted by id; null when it is no list.
 */
export function parseModelList(text: string): GatewayModel[] | null {
  try {
    const j = JSON.parse(text)
    const list = Array.isArray(j)
      ? j
      : Array.isArray(j?.data)
        ? j.data
        : Array.isArray(j?.models)
          ? j.models
          : null
    if (!list) return null
    const out = new Map<string, GatewayModel>()
    for (const m of list) {
      const id = typeof m === "string" ? m : m?.id
      if (typeof id !== "string" || id === "" || out.has(id)) continue
      out.set(id, {
        id,
        contextWindow: count(m?.context_window),
        maxOutputTokens: count(m?.max_output_tokens),
      })
    }
    return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
  } catch {
    return null
  }
}

/** True for the rejection of a request the person stopped: it is passed on, never answered or retried. */
export function isAbort(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null
  return (
    e?.name === "AbortError" ||
    (typeof e?.message === "string" && /\babort(ed)?\b/i.test(e.message))
  )
}

type FetchEvent = {
  url: string
  init?: {
    headers?: Record<string, string>
    body?: unknown
    compress?: unknown
    socketPath?: string
    auth?: string
    method?: string
  }
}

export type RouteContext = {
  /** The gateway's base URL, without a trailing slash. */
  base: string
  /** LASSO_GATEWAY_KEY, or null: sent as the Bearer token when set. */
  key: string | null
  /** Lasso's fallbacks (`GET <base>/v1/fallbacks`), for leaving a subscription model Anthropic refused. */
  fallbacks?: () => Promise<GatewayFallbacks | null>
}

/** What the gateway's `/v1/fallbacks` says. */
export type GatewayFallbacks = {
  /** By model id: the subscription's as `claude/<name>`. */
  chains: Record<string, string[]>
  /** Which failures walk a chain. */
  triggers: Record<string, boolean>
  /** The subscription's models by name in the pool, as Anthropic names them. */
  models: Record<string, string>
}

/** The pool's name for an Anthropic model id (`claude-opus-5-5` → `claude/opus`), or null. */
export function poolName(model: string, models: Record<string, string>): string | null {
  for (const [name, id] of Object.entries(models)) {
    if (id === model || model === name || model.startsWith(`${id}-`) || model.startsWith(`${id}[`))
      return `claude/${name}`
  }
  return null
}

/** Which of lasso's fallback triggers an Anthropic refusal is, or null for one no fallback helps. */
export function triggerOf(status: number, text: string): string | null {
  if (status === 429)
    return /usage|limit (has been )?reached|quota|weekly|allowance/i.test(text)
      ? "usageLimit"
      : "rateLimit"
  if (status === 401 || status === 403) return "authRefused"
  if (status === 529 || status >= 500) return "overloaded"
  return null
}

/** A request body with its model swapped. */
const withModel = (body: string, model: string): string => {
  try {
    return JSON.stringify({ ...JSON.parse(body), model })
  } catch {
    return body
  }
}

const header = (h: Record<string, string> | undefined, name: string): string | null => {
  for (const [k, v] of Object.entries(h ?? {})) if (k.toLowerCase() === name) return v
  return null
}

/**
 * The http.fetch decision for one model request, with `send` standing for the
 * hook's `next`: a request for a `<provider>/<model>` id goes to the gateway, its
 * body unchanged and the Claude credentials removed; a gateway that cannot be
 * reached is a loud error, never a request to Claude; everything else goes on to
 * Anthropic, less any thinking the gateway signed.
 */
export async function routeFetch<E extends FetchEvent>(
  e: E,
  ctx: RouteContext,
  send: (e: E) => Promise<any>,
  log: (m: string) => void = () => {},
): Promise<any> {
  const body = e.init?.body
  if (typeof body !== "string") return send(e)
  const path = messagesPath(e.url)
  if (!path) return send(e)
  const model = topModel(body)
  if (!model || !isGatewayModel(model)) {
    const clean = anthropicBody(body)
    const answer = await send(clean === body ? e : { ...e, init: { ...e.init, body: clean } })
    return leaveRefused(e, model, answer, ctx, send, path, log)
  }
  // The engine's own handling of the body and of the session's login stay behind.
  const { compress: _c, socketPath: _s, auth: _a, ...init } = e.init ?? {}
  const to = {
    ...e,
    url: `${ctx.base}${path}`,
    init: {
      ...init,
      headers: { ...gatewayHeaders(e.init?.headers, ctx.key), "x-lasso-can-hand-off": "1" },
      body,
    },
  }
  let res: any
  try {
    res = await send(to)
  } catch (err) {
    if (isAbort(err)) throw err
    return errorValue(
      503,
      `lasso: the model gateway at ${ctx.base} is not answering (${(err as Error)?.message ?? err}). Nothing was sent to Claude.`,
    )
  }
  if (!res || !("value" in res) || !res.value) {
    return errorValue(
      503,
      `lasso: the request to the model gateway at ${ctx.base} was refused (${res && "deny" in res ? res.deny : "no answer"}). Nothing was sent to Claude.`,
    )
  }
  if (res.value.status === 0)
    return errorValue(
      503,
      `lasso: the model gateway at ${ctx.base} did not answer. Nothing was sent to Claude.`,
    )
  if (res.value.status === 404) log(`the model gateway at ${ctx.base} has no model ${model}`)
  return handedBack(e, res, send)
}

/**
 * The gateway handed a request back for one of the subscription's models (a
 * fallback in a chain): the session asks Anthropic for it itself, with its
 * own login, which never reaches lasso.
 */
async function handedBack<E extends FetchEvent>(e: E, res: any, send: (e: E) => Promise<any>) {
  const to = res?.value?.status === 409 ? header(res.value.headers, "x-lasso-fallback-to") : null
  if (!to) return res
  const body =
    typeof e.init?.body === "string" ? anthropicBody(withModel(e.init.body, to)) : e.init?.body
  return send({ ...e, init: { ...e.init, body } })
}

/**
 * Anthropic refused one of the subscription's models for a reason lasso's
 * fallbacks walk a chain on, and the model has one: the gateway takes the
 * request from there (`x-lasso-failed`), resting the model and asking the
 * next in its chain. Any other answer is the session's as it came.
 */
async function leaveRefused<E extends FetchEvent>(
  e: E,
  model: string | null,
  answer: any,
  ctx: RouteContext,
  send: (e: E) => Promise<any>,
  path: string,
  log: (m: string) => void,
) {
  const status = answer?.value?.status
  if (!model || !ctx.fallbacks || typeof status !== "number" || status < 400) return answer
  const trigger = triggerOf(status, String(answer.value.text ?? ""))
  if (!trigger) return answer
  const fallbacks = await ctx.fallbacks().catch(() => null)
  if (!fallbacks || fallbacks.triggers[trigger] === false) return answer
  const name = poolName(model, fallbacks.models)
  if (!name || !(fallbacks.chains[name]?.length ?? 0)) return answer
  const body = typeof e.init?.body === "string" ? withModel(e.init.body, name) : null
  if (body === null) return answer
  const { compress: _c, socketPath: _s, auth: _a, ...init } = e.init ?? {}
  const retryAfter = header(answer.value.headers, "retry-after")
  const to = {
    ...e,
    url: `${ctx.base}${path}`,
    init: {
      ...init,
      headers: {
        ...gatewayHeaders(e.init?.headers, ctx.key),
        "x-lasso-can-hand-off": "1",
        "x-lasso-failed": trigger,
        ...(retryAfter ? { "x-lasso-retry-after": retryAfter } : {}),
      },
      body,
    },
  }
  let res: any
  try {
    res = await send(to)
  } catch (err) {
    if (isAbort(err)) throw err
    return answer
  }
  if (!res?.value || res.value.status === 0) return answer
  log(`${model} was refused (${trigger}); lasso's fallbacks for ${name} took the request`)
  return handedBack(e, res, send)
}
