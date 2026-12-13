import type { EngineInterface } from "claude-code"

type Agent = {
  name: string
  model: string
  description?: string
  effort?: "low" | "medium" | "high" | "xhigh" | "max"
}

/** Removed types stay registered in Claude Code until reload. Hide them, but keep
 * routing their model for children still finishing an earlier turn. */
export function subagents() {
  const offered = new Map<string, Agent>()
  const models = new Set<string>()
  let previous = ""
  async function refresh(
    get: (path: string) => Promise<{ status: number; text: string }>,
    register: (spec: Parameters<EngineInterface["agent"]["register"]>[0]) => Promise<unknown>,
    log: (message: string) => void,
  ) {
    try {
      const response = await get("/api/subagents")
      if (response.status !== 200 || response.text === previous) return
      const { subagents: agents } = JSON.parse(response.text) as { subagents: Agent[] }
      if (!Array.isArray(agents)) return
      const windows = new Map<string, number>()
      if (agents.length) {
        const catalog = await get("/llm/v1/models").catch(() => null)
        if (catalog?.status === 200) {
          for (const model of JSON.parse(catalog.text).data ?? []) {
            if (model.context_window) windows.set(model.id, model.context_window)
          }
        }
      }
      const names = new Set(agents.map((agent) => agent.name))
      for (const name of offered.keys()) if (!names.has(name)) offered.delete(name)
      for (const agent of agents) {
        const { name, model, description, effort } = agent
        const old = offered.get(name)
        if (old && old.model === model && old.description === description && old.effort === effort)
          continue
        const window = windows.get(model)
        await register({
          name,
          model,
          description: description || `A general-purpose worker on ${model}.`,
          prompt:
            "Complete the assigned task using the available tools. Return concise findings and verification to the caller.",
          ...(effort ? { effort } : {}),
          ...(window && window < 1_000_000 ? { autoCompactWindow: Math.max(100_000, window) } : {}),
        })
        offered.set(name, agent)
        models.add(model)
      }
      previous = response.text
    } catch (error) {
      log(`lasso: could not refresh subagents: ${(error as Error).message}`)
    }
  }
  return { refresh, offered, models }
}

const unavailable = () => ({
  value: {
    status: 503,
    ok: false,
    headers: { "content-type": "application/json", "x-should-retry": "false" },
    text: JSON.stringify({
      type: "error",
      error: { type: "api_error", message: "Lasso's model gateway did not answer." },
    }),
  },
})

/** How a Messages request reaches the gateway: `path` is what follows `/llm`. */
type Send<R> = (path: string, headers: Record<string, string>, body: string) => Promise<R>

/**
 * The gateway through lasso's connector, for a session with no lasso on its
 * machine: `call` is one call of the connector's tool, answering its JSON.
 * `get` reads what `refresh` reads over HTTP, and `send` is a Messages request,
 * asked after in short calls until lasso has the answer, which comes whole.
 */
export function throughConnector(
  call: (tool: string, args: Record<string, unknown>) => Promise<any>,
) {
  async function relay(path: string, body?: string, handOff = false) {
    let got = await call("model_gateway", {
      path,
      ...(body === undefined ? {} : { body }),
      ...(handOff ? { hand_off: true } : {}),
      wait_seconds: 20,
    })
    while (got?.done === false && typeof got.id === "string") {
      got = await call("model_gateway", { id: got.id, wait_seconds: 20 })
    }
    if (got?.done !== true || typeof got.status !== "number") {
      throw new Error("lasso's connector gave no answer")
    }
    return {
      status: got.status as number,
      ok: got.status >= 200 && got.status < 300,
      headers: (got.headers ?? {}) as Record<string, string>,
      text: String(got.text ?? ""),
    }
  }
  return {
    async get(path: string) {
      if (path === "/api/subagents") {
        return { status: 200, text: JSON.stringify(await call("list_subagents", {})) }
      }
      const got = await relay(path.replace(/^\/llm/, ""))
      return { status: got.status, text: got.text }
    },
    async send(path: string, headers: Record<string, string>, body: string) {
      return { value: await relay(path, body, headers["x-lasso-can-hand-off"] === "1") }
    },
  }
}

/** Only the engine's Messages requests enter here. Never forward the session's
 * login, proxy settings or compression to the gateway, even on a retry. `gateway`
 * is a lasso's address on this machine, or the way through its connector. */
export async function routeModel<
  E extends { url: string; init?: { body?: unknown } },
  R extends { value?: { status: number; headers?: Record<string, string> }; deny?: string },
>(gateway: string | Send<R>, models: ReadonlySet<string>, e: E, next: (event: E) => Promise<R>) {
  const body = e.init?.body
  if (!models.size || typeof body !== "string") return next(e)
  const match = /^(https?:\/\/[^/]+)(?:\/[^?]*)?(\/v1\/messages(?:\/count_tokens)?)(\?.*)?$/.exec(
    e.url,
  )
  if (!match) return next(e)
  if (!/"model"\s*:\s*"[^"]*\//.test(body)) return next(e)
  let request
  try {
    request = JSON.parse(body)
  } catch {
    return next(e)
  }
  if (!models.has(request?.model)) return next(e)
  const subscription = match[1] === "https://api.anthropic.com"
  const headers = {
    "content-type": "application/json",
    ...(subscription ? { "x-lasso-can-hand-off": "1" } : {}),
  }
  const path = `${match[2]}${match[3] ?? ""}`
  let result
  try {
    result =
      typeof gateway === "string"
        ? await next({
            ...e,
            url: `${gateway}/llm${path}`,
            init: { method: "POST", headers, body },
          })
        : await gateway(path, headers, body)
  } catch {
    return unavailable()
  }
  if (!result?.value?.status) return unavailable()
  const target = result.value.headers?.["x-lasso-fallback-to"]
  if (!subscription || result.value.status !== 409 || !/^claude-[a-z0-9-]+$/.test(target))
    return result
  request.model = target
  for (const message of request.messages ?? []) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue
    message.content = message.content.filter(
      (block: { type: string; signature?: string }) =>
        !(block.type === "thinking" && block.signature?.startsWith("lasso-llm:")),
    )
    if (!message.content.length) message.content.push({ type: "text", text: "(no content)" })
  }
  return next({ ...e, init: { ...e.init, body: JSON.stringify(request) } })
}
