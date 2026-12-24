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
      // Together: session.start waits for them, and every plugin beneath waits for that.
      const add = async (agent: Agent) => {
        const { name, model, description, effort } = agent
        const old = offered.get(name)
        if (old && old.model === model && old.description === description && old.effort === effort)
          return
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
      const settled = await Promise.allSettled(agents.map(add))
      const failed = settled.find((one) => one.status === "rejected")
      if (failed) throw failed.reason
      previous = response.text
    } catch (error) {
      log(`throne: could not refresh subagents: ${(error as Error).message}`)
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
      error: { type: "api_error", message: "Throne's model gateway did not answer." },
    }),
  },
})

/** How a Messages request reaches the gateway: `path` is what follows `/llm`. */
type Send<R> = (
  path: string,
  headers: Record<string, string>,
  body: string,
) => Promise<R & { body?: string }>

type Message = { role: string; content: unknown }
/**
 * The conversations the engine continues by reference, by their last reply's
 * id: each one's messages, and the system prompt and tools it began with (a
 * continued request names neither).
 */
export type Threads = Map<string, { messages: Message[]; system?: unknown; tools?: unknown }>

/** The reply a Messages stream carried, as the message the engine keeps of it; null when it did not finish. */
export function streamedReply(text: string): { id: string; message: Message } | null {
  let id = ""
  let done = false
  const blocks: Array<Record<string, any>> = []
  const partial: string[] = []
  if (text.startsWith("{")) {
    // Not streamed: the message itself.
    try {
      const whole = JSON.parse(text)
      return whole.type === "message" && whole.id && Array.isArray(whole.content)
        ? { id: String(whole.id), message: { role: "assistant", content: whole.content } }
        : null
    } catch {
      return null
    }
  }
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue
    let event
    try {
      event = JSON.parse(line.slice(5))
    } catch {
      continue
    }
    if (event.type === "message_start") id = String(event.message?.id ?? "")
    else if (event.type === "content_block_start") {
      blocks[event.index] = { ...event.content_block }
      partial[event.index] = ""
    } else if (event.type === "content_block_delta") {
      const block = blocks[event.index]
      const delta = event.delta ?? {}
      if (!block) continue
      if (delta.type === "text_delta") block.text = (block.text ?? "") + delta.text
      else if (delta.type === "thinking_delta")
        block.thinking = (block.thinking ?? "") + delta.thinking
      else if (delta.type === "signature_delta") block.signature = delta.signature
      else if (delta.type === "input_json_delta") partial[event.index] += delta.partial_json
    } else if (event.type === "content_block_stop") {
      const block = blocks[event.index]
      if (block?.type === "tool_use" && partial[event.index]) {
        try {
          block.input = JSON.parse(partial[event.index]!)
        } catch {
          return null
        }
      }
    } else if (event.type === "message_stop") done = true
    else if (event.type === "error") return null
  }
  const content = blocks.filter(Boolean)
  return id && done && content.length ? { id, message: { role: "assistant", content } } : null
}

/**
 * The gateway through throne's connector, for a session with no throne on its
 * machine: `call` is one call of the connector's tool, answering its JSON.
 * `get` reads what `refresh` reads over HTTP, and `send` is a Messages request,
 * asked after in short calls until throne has the answer, which comes whole.
 *
 * The engine continues a conversation by reference (`thread`), sending only what
 * is new, and the gateway keeps none. Over HTTP the gateway refuses and the
 * engine sends the whole again; a refusal a hook hands the engine ends the
 * subagent instead. So the whole is kept here, in `threads`, and a continued
 * request leaves with it: its messages after the ones before, under the system
 * prompt and tools the conversation began with.
 */
export function throughConnector(
  call: (tool: string, args: Record<string, unknown>) => Promise<any>,
  threads: Threads = new Map(),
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
      throw new Error("throne's connector gave no answer")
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
      const handOff = headers["x-throne-can-hand-off"] === "1"
      let whole: { messages: Message[]; system?: unknown; tools?: unknown } | undefined
      let sent = body
      let superseded: string | undefined
      try {
        const request = JSON.parse(body)
        const thread = request.thread
        if (thread?.type === "continue") {
          const before = threads.get(thread.previous_message_id)
          if (before) {
            superseded = thread.previous_message_id
            request.messages = [...before.messages, ...(request.messages ?? [])]
            request.tools ??= before.tools
            // A continued request's system prompt is its first block alone.
            const blocks = (system: unknown) => (Array.isArray(system) ? system.length : 0)
            if (blocks(request.system) < blocks(before.system)) request.system = before.system
            request.thread = { type: "create" }
            sent = JSON.stringify(request)
          }
        }
        if (request.thread?.type === "create" && Array.isArray(request.messages)) {
          whole = { messages: request.messages, system: request.system, tools: request.tools }
        }
      } catch {}
      const value = await relay(path, sent, handOff)
      if (whole && value.status === 200 && /^\/v1\/messages(\?|$)/.test(path)) {
        const reply = streamedReply(value.text)
        if (reply) {
          // A conversation continues from its last reply only: one entry each,
          // and the longest untouched go first when there are many.
          if (superseded) threads.delete(superseded)
          threads.set(reply.id, { ...whole, messages: [...whole.messages, reply.message] })
          for (const old of threads.keys()) {
            if (threads.size <= 64) break
            threads.delete(old)
          }
        }
      }
      // `body` is what left: a handoff to the subscription sends that, whole.
      return { value, body: sent }
    },
  }
}

/** Only the engine's Messages requests enter here. Never forward the session's
 * login, proxy settings or compression to the gateway, even on a retry. `gateway`
 * is an address on this machine that serves /llm (`throne llm`, or throne itself),
 * or the way through throne's connector. `fallback`, throne's own address, takes
 * the request instead when the first is down before it is sent. A request is
 * sent once: a failure after sending may follow one the provider took. */
export async function routeModel<
  E extends { url: string; init?: { body?: unknown } },
  R extends { value?: { status: number; headers?: Record<string, string> }; deny?: string },
>(
  gateway: string | Send<R>,
  models: ReadonlySet<string>,
  e: E,
  next: (event: E) => Promise<R>,
  fallback?: { readonly url: string; readonly up: () => Promise<boolean> },
) {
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
    ...(subscription ? { "x-throne-can-hand-off": "1" } : {}),
  }
  const path = `${match[2]}${match[3] ?? ""}`
  let result
  try {
    if (typeof gateway === "string") {
      const ask = (base: string) =>
        next({ ...e, url: `${base}/llm${path}`, init: { method: "POST", headers, body } })
      const target =
        fallback && fallback.url !== gateway && !(await fallback.up()) ? fallback.url : gateway
      result = await ask(target).catch(() => undefined)
    } else {
      const { body: left, ...answer } = await gateway(path, headers, body)
      result = answer as unknown as R
      // A continued conversation left whole: a handoff takes it whole too.
      if (left !== undefined && left !== body) request = JSON.parse(left)
    }
  } catch {
    return unavailable()
  }
  if (!result?.value?.status) return unavailable()
  const target = result.value.headers?.["x-throne-fallback-to"]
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
