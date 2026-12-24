// Throne's model gateway: what lets a Claude Code session use a model that is
// not Anthropic's. It takes an Anthropic Messages request for a model named
// `<provider>/<model>`, asks that provider with throne's own key for it, and
// answers in Anthropic's format, streaming. It is mounted on the local
// listener only, and a caller's own credentials never leave throne.
import type { Db } from "@throne/chat-server/pg"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Provider, ProviderModel } from "@throne/protocol"
import {
  errorBody,
  errorResponse,
  type Failure,
  failureFor,
  isObject,
  type Json,
  messagesUrl,
  passThroughBody,
  passThroughHeaders,
  passThroughResponse,
  scrub,
  signatureFor,
  streamFailure,
} from "./anthropic.ts"
import {
  type ChatContext,
  ChatStream,
  estimateTokens,
  fromChatResponse,
  orphanToolResult,
  type StreamEvent,
  toChatRequest,
  type Usage,
  usageFrom,
} from "./openai.ts"
import {
  CodexError,
  type CodexOptions,
  codexHeaders,
  codexInstructions,
  codexProvider,
  codexToken,
} from "./codex.ts"
import { FallbackState, readFallbacks, type Trigger, Triggers, triggerOf } from "./fallbacks.ts"
import { refreshStale, refreshStatus } from "./model-list.ts"
import {
  findModel,
  forgetKeys,
  listProviders,
  providerKey,
  unavailableModels,
} from "./providers.ts"
import { codexFailure, gatherMessage, ResponsesStream, toResponsesRequest } from "./responses.ts"
import { parseSse, type SseEvent, sseFrame, sseHeaders } from "./sse.ts"
import { formerName, headerOf } from "@throne/protocol"

/** Everything here has a default; tests pass them. */
export interface LlmOptions {
  readonly fetch?: typeof fetch
  /** Reads a secret reference. `resolveRef` when not given. */
  readonly resolve?: (ref: string) => Promise<string>
  /** Where an access-log line goes when `THRONE_LLM_LOG=1`. */
  readonly log?: (line: string) => void
  /** A `ping` goes out when a stream has been silent this long. */
  readonly pingMs?: number
  /** The wait before the one retry of a connection that failed. */
  readonly retryMs?: number
  /** How long a provider may take to begin answering. */
  readonly answerMs?: number
  /** How long a provider's stream may say nothing before it is given up on. */
  readonly idleMs?: number
  /** Where Codex's login is, and the backend it is used with; this machine's when not given. */
  readonly codex?: CodexOptions
}

/** What `serveLlm` takes: the options, and the database the providers are kept in (main.ts's). */
export interface ServeOptions extends LlmOptions {
  readonly db: Db
}

const refusal = (status: number, type: string, message: string): Response =>
  errorResponse({ status, type, message })

/**
 * About how many tokens a request is: characters over 3.5 across its system
 * prompt, messages and tools as JSON, rounded up, with each inline image or
 * file counted as 1,500 rather than by its base64 length.
 */
export function estimateRequest(body: Json): number {
  let files = 0
  const text = JSON.stringify(
    { system: body.system, messages: body.messages, tools: body.tools },
    (_key, value: unknown) => {
      if (isObject(value) && value.type === "base64" && typeof value.data === "string") {
        files += 1
        return { type: "base64" }
      }
      return value
    },
  )
  return estimateTokens(text.length) + files * 1500
}

interface Entry {
  readonly provider: string
  readonly model: string
  readonly stream: boolean
  readonly startedMs: number
  /** The name this request's captured files share. */
  readonly capture: string
}

let captured = 0

/**
 * A debugging aid, off unless `THRONE_LLM_CAPTURE` names a folder: each request
 * leaves two files there, the Anthropic body throne received (`.received.json`)
 * and the body it sent the provider (`.sent.json`), readable by the owner
 * only. They hold whole prompts, so the folder is for a short investigation
 * and is deleted after it. No header is written and the key is never in one.
 */
async function capture(entry: Entry, which: "received" | "sent", body: unknown, key = "") {
  const dir = process.env.THRONE_LLM_CAPTURE
  if (!dir) return
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, `${entry.capture}.${which}.json`)
    await writeFile(file, scrub(JSON.stringify(body, null, 2), key), { mode: 0o600 })
    await chmod(file, 0o600)
  } catch {
    // A capture that cannot be written never fails the request.
  }
}

const shown = (value: number | undefined): string => (value === undefined ? "-" : String(value))

const logLine = (
  options: LlmOptions,
  entry: Entry,
  status: number | string,
  usage?: Usage | undefined,
): void => {
  if (process.env.THRONE_LLM_LOG !== "1") return
  ;(options.log ?? console.log)(
    `llm provider=${entry.provider} model=${entry.model} status=${status} ms=${Date.now() - entry.startedMs} stream=${entry.stream ? 1 : 0} in=${shown(usage?.input_tokens)} out=${shown(usage?.output_tokens)} cached=${shown(usage?.cache_read_input_tokens)}`,
  )
}

class CallFailed extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message)
  }
}

/**
 * Asks a provider. A connection that fails before anything came back is tried
 * once more after a pause; nothing is retried once the provider has answered,
 * whatever it answered. The returned `abort` stops the answer's stream.
 */
async function call(
  provider: Provider,
  url: string,
  headers: Headers,
  body: string,
  caller: AbortSignal,
  options: LlmOptions,
): Promise<{ response: Response; abort: AbortController }> {
  const send = options.fetch ?? fetch
  for (let attempt = 0; ; attempt += 1) {
    const abort = new AbortController()
    const gone = () => abort.abort()
    caller.addEventListener("abort", gone, { once: true })
    let late = false
    const timer = setTimeout(() => {
      late = true
      abort.abort()
    }, options.answerMs ?? 300_000)
    try {
      const response = await send(url, {
        method: "POST",
        headers,
        body,
        signal: abort.signal,
        // A redirect could carry the key to another host.
        redirect: "manual",
      })
      return { response, abort }
    } catch {
      caller.removeEventListener("abort", gone)
      if (caller.aborted) {
        throw new CallFailed({ status: 499, type: "api_error", message: "the caller went away" })
      }
      if (late) {
        throw new CallFailed({
          status: 529,
          type: "overloaded_error",
          message: `${provider.name} did not answer in time`,
        })
      }
      if (attempt >= 1) {
        throw new CallFailed({
          status: 529,
          type: "overloaded_error",
          message: `${provider.name} could not be reached`,
        })
      }
      await Bun.sleep(options.retryMs ?? 500)
    } finally {
      clearTimeout(timer)
    }
  }
}

/** A provider's refusal as the caller reads it. A refused key is read afresh next time. */
async function refused(provider: Provider, key: string, response: Response): Promise<Failure> {
  const text = scrub(await response.text().catch(() => ""), key)
  if (response.status === 401 || response.status === 403) forgetKeys(provider.name)
  const failure = failureFor(
    provider.name,
    response.status,
    text,
    response.headers.get("retry-after"),
  )
  return failure
}

const statusOf: Readonly<Record<string, number>> = {
  invalid_request_error: 400,
  rate_limit_error: 429,
  overloaded_error: 529,
}

async function viaOpenAi(
  request: Request,
  body: Json,
  provider: Provider,
  model: ProviderModel,
  key: string,
  entry: Entry,
  options: LlmOptions,
): Promise<Response> {
  const context: ChatContext = {
    model: `${provider.name}/${model.id}`,
    signature: signatureFor(`${provider.name}/${model.id}`),
    inputEstimate: estimateRequest(body),
  }
  const headers = new Headers(provider.headers ?? {})
  headers.set("content-type", "application/json")
  headers.set("authorization", `Bearer ${key}`)
  if (entry.stream) headers.set("accept", "text/event-stream")
  const chat = toChatRequest(body, model, context.signature)
  await capture(entry, "sent", chat, key)
  const { response, abort } = await call(
    provider,
    `${provider.baseUrl}/chat/completions`,
    headers,
    JSON.stringify(chat),
    request.signal,
    options,
  )
  if (!response.ok) throw new CallFailed(await refused(provider, key, response))

  if (!entry.stream) {
    let answer: unknown
    try {
      answer = await response.json()
    } catch {
      answer = undefined
    }
    if (!isObject(answer)) {
      throw new CallFailed({
        status: 529,
        type: "overloaded_error",
        message: `${provider.name} sent an answer throne could not read`,
      })
    }
    if (answer.error !== undefined && answer.error !== null) {
      const failure = streamFailure(provider.name, answer.error)
      throw new CallFailed({
        status: statusOf[failure.type] ?? 529,
        type: failure.type,
        message: scrub(failure.message, key),
      })
    }
    const message = fromChatResponse(answer, context)
    logLine(options, entry, 200, usageFrom(answer.usage))
    return new Response(scrub(JSON.stringify(message), key), {
      headers: { "content-type": "application/json" },
    })
  }

  const translator = new ChatStream(context, provider.name)
  return relay(
    response,
    abort,
    {
      start: () => translator.start(),
      feed: (event) => {
        if (event.data === "[DONE]") return "done"
        let chunk: unknown
        try {
          chunk = JSON.parse(event.data)
        } catch {
          return []
        }
        if (event.event === "error" && isObject(chunk) && chunk.error === undefined) {
          chunk = { error: chunk }
        }
        return translator.push(chunk)
      },
      end: (complete) => translator.end(complete),
      fail: (type, message) => translator.fail(type, message),
      failed: () => translator.failed,
      usage: () => translator.usage,
    },
    provider.name,
    key,
    entry,
    options,
  )
}

/** One provider's stream as Anthropic's, whatever the provider speaks. */
interface Translator {
  readonly start: () => ReadonlyArray<StreamEvent>
  /** The events for one of the provider's; "done" when it says it has finished. */
  readonly feed: (event: SseEvent) => ReadonlyArray<StreamEvent> | "done"
  readonly end: (complete: boolean) => ReadonlyArray<StreamEvent>
  readonly fail: (type: string, message: string) => ReadonlyArray<StreamEvent>
  readonly failed: () => string | undefined
  readonly usage: () => Usage | undefined
}

/**
 * Streams a provider's answer to the caller through a translator: a `ping`
 * when nothing was sent for a while, given up on when the provider says
 * nothing for too long, stopped when the caller goes away. `key` is scrubbed
 * from every frame.
 */
function relay(
  response: Response,
  abort: AbortController,
  translator: Translator,
  providerName: string,
  key: string,
  entry: Entry,
  options: LlmOptions,
): Response {
  const encoder = new TextEncoder()
  const pingMs = options.pingMs ?? 15_000
  const idleMs = options.idleMs ?? 300_000
  let timer: ReturnType<typeof setInterval> | undefined
  // Set once nobody is reading: the caller left, or the stream was closed.
  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let lastOut = Date.now()
      let lastIn = Date.now()
      let idle = false
      const write = (events: ReadonlyArray<StreamEvent>) => {
        if (closed || events.length === 0) return
        try {
          for (const one of events) {
            controller.enqueue(encoder.encode(scrub(sseFrame(one.event, one.data), key)))
          }
        } catch {
          closed = true
        }
        lastOut = Date.now()
      }
      write(translator.start())
      timer = setInterval(
        () => {
          const now = Date.now()
          if (now - lastIn >= idleMs) {
            idle = true
            abort.abort()
          } else if (now - lastOut >= pingMs) {
            write([{ event: "ping", data: { type: "ping" } }])
          }
        },
        Math.max(5, Math.floor(pingMs / 5)),
      )
      void (async () => {
        let complete = false
        try {
          if (response.body) {
            for await (const event of parseSse(response.body)) {
              lastIn = Date.now()
              const events = translator.feed(event)
              if (events === "done") {
                complete = true
                break
              }
              write(events)
              if (translator.failed() !== undefined) break
            }
          }
          write(translator.end(complete))
        } catch {
          write(
            translator.fail(
              "overloaded_error",
              idle ? `${providerName} stopped answering` : `${providerName}'s answer broke off`,
            ),
          )
        } finally {
          clearInterval(timer)
          logLine(options, entry, translator.failed() ?? 200, translator.usage())
          if (!closed) {
            closed = true
            try {
              controller.close()
            } catch {
              // The caller had already gone.
            }
          }
        }
      })()
    },
    cancel() {
      closed = true
      clearInterval(timer)
      abort.abort()
    },
  })
  return new Response(stream, { headers: sseHeaders })
}

/**
 * The `codex` provider: Codex's login, Codex's instructions for the model,
 * and the Responses API, always streamed. A caller that asked for one whole
 * message gets the stream gathered into it.
 */
async function viaCodex(
  request: Request,
  body: Json,
  provider: Provider,
  model: ProviderModel,
  entry: Entry,
  options: LlmOptions,
): Promise<Response> {
  const codex = options.codex ?? {}
  let login: { token: string; account: string }
  try {
    login = await codexToken(codex)
  } catch (error) {
    throw new CallFailed(
      error instanceof CodexError
        ? { status: error.status, type: error.type, message: error.message }
        : {
            status: 502,
            type: "authentication_error",
            message: "throne could not read Codex's login",
          },
    )
  }
  const key = login.token
  try {
    const translated = toResponsesRequest(body, model, await codexInstructions(model.id, codex))
    await capture(entry, "sent", translated.body, key)
    const { response, abort } = await call(
      provider,
      `${provider.baseUrl}/responses`,
      await codexHeaders(key, login.account, translated.cacheKey, codex),
      JSON.stringify(translated.body),
      request.signal,
      codex.fetch ? { ...options, fetch: codex.fetch } : options,
    )
    if (!response.ok) {
      const text = scrub(await response.text().catch(() => ""), key)
      throw new CallFailed(codexFailure(response.status, text, response.headers.get("retry-after")))
    }
    const translator = new ResponsesStream({
      model: `${provider.name}/${model.id}`,
      backendModel: model.id,
      inputEstimate: estimateRequest(body),
      names: translated.names,
    })
    const feed = (event: SseEvent): ReadonlyArray<StreamEvent> | "done" => {
      if (event.data === "[DONE]") return "done"
      let chunk: unknown
      try {
        chunk = JSON.parse(event.data)
      } catch {
        return []
      }
      return translator.push(event.event, chunk)
    }
    if (!entry.stream) {
      const events = [...translator.start()]
      try {
        if (response.body) {
          for await (const event of parseSse(response.body)) {
            const more = feed(event)
            if (more === "done") break
            events.push(...more)
            if (translator.failed !== undefined) break
          }
        }
        events.push(...translator.end())
      } catch {
        events.push(...translator.fail("overloaded_error", "codex's answer broke off"))
      } finally {
        abort.abort()
      }
      const message = gatherMessage(events)
      if ("error" in message && isObject(message.error)) {
        const type = String(message.error.type ?? "overloaded_error")
        throw new CallFailed({
          status: statusOf[type] ?? (type === "permission_error" ? 403 : 529),
          type,
          message: scrub(String(message.error.message ?? "codex failed"), key),
        })
      }
      logLine(options, entry, 200, translator.usage)
      return new Response(scrub(JSON.stringify(message), key), {
        headers: { "content-type": "application/json" },
      })
    }
    return relay(
      response,
      abort,
      {
        start: () => translator.start(),
        feed,
        // The Responses stream says it is finished with response.completed, not [DONE].
        end: () => translator.end(),
        fail: (type, message) => translator.fail(type, message),
        failed: () => translator.failed,
        usage: () => translator.usage,
      },
      provider.name,
      key,
      entry,
      options,
    )
  } catch (error) {
    if (error instanceof CallFailed) {
      throw new CallFailed({ ...error.failure, message: scrub(error.failure.message, key) })
    }
    throw error
  }
}

/** Reads the usage out of an Anthropic answer, whole or streamed, for the access log. */
const anthropicUsage = (into: { usage?: Usage }, value: unknown): void => {
  if (!isObject(value)) return
  const usage = isObject(value.usage)
    ? value.usage
    : isObject(value.message) && isObject(value.message.usage)
      ? value.message.usage
      : undefined
  if (!usage) return
  const count = (name: string, fallback: number) =>
    typeof usage[name] === "number" ? usage[name] : fallback
  into.usage = {
    input_tokens: count("input_tokens", into.usage?.input_tokens ?? 0),
    output_tokens: count("output_tokens", into.usage?.output_tokens ?? 0),
    cache_read_input_tokens: count(
      "cache_read_input_tokens",
      into.usage?.cache_read_input_tokens ?? 0,
    ),
    cache_creation_input_tokens: 0,
  }
}

async function viaAnthropic(
  request: Request,
  body: Json,
  provider: Provider,
  model: ProviderModel,
  key: string,
  entry: Entry,
  options: LlmOptions,
): Promise<Response> {
  const passed = passThroughBody(body, model.id)
  await capture(entry, "sent", passed, key)
  const { response } = await call(
    provider,
    messagesUrl(provider.baseUrl),
    passThroughHeaders(provider, key, request.headers),
    JSON.stringify(passed),
    request.signal,
    options,
  )
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status < 400) {
      throw new CallFailed(await refused(provider, key, response))
    }
    // Already in Anthropic's shape and status: passed on, minus any echo of the key.
    const text = scrub(await response.text().catch(() => ""), key)
    logLine(options, entry, response.status)
    return passThroughResponse(response, text)
  }
  if (process.env.THRONE_LLM_LOG !== "1" || !response.body) {
    return passThroughResponse(response, response.body)
  }
  const seen: { usage?: Usage } = {}
  if (!entry.stream) {
    const text = await response.text()
    try {
      anthropicUsage(seen, JSON.parse(text))
    } catch {
      // Logged without counts.
    }
    logLine(options, entry, response.status, seen.usage)
    return passThroughResponse(response, text)
  }
  const [out, watched] = response.body.tee()
  void (async () => {
    try {
      for await (const event of parseSse(watched)) {
        try {
          anthropicUsage(seen, JSON.parse(event.data))
        } catch {
          // Not an event with counts.
        }
      }
    } catch {
      // The stream broke; the caller saw the same.
    }
    logLine(options, entry, response.status, seen.usage)
  })()
  return passThroughResponse(response, out)
}

/** Anthropic's model shape, with the two limits throne knows beside it. */
const modelEntry = (id: string, model: ProviderModel): Json => ({
  type: "model",
  id,
  display_name: id,
  created_at: "1970-01-01T00:00:00Z",
  ...(model.contextWindow === undefined ? {} : { context_window: model.contextWindow }),
  ...(model.maxOutputTokens === undefined ? {} : { max_output_tokens: model.maxOutputTokens }),
})

/**
 * Claude Code's Message Threads: after `thread: {type: "create"}` it sends
 * only what is new, with `thread: {type: "continue", previous_message_id}`,
 * and expects the server to hold the rest. The gateway holds nothing, so a
 * continue is refused in the words Claude Code reads as "threads are not
 * kept here" (`thread_unsupported_request`): it sends the turn again whole
 * and stays whole on that model for the session. Answering a continue as if
 * it were a conversation would give the model a tool result and no question.
 */
const threadRefusal = (): Response =>
  Response.json(
    {
      type: "error",
      error: {
        type: "invalid_request_error",
        message:
          "thread: throne's model gateway keeps no message threads (thread_unsupported_request); send the whole conversation",
        details: { error_code: "thread_unsupported_request" },
      },
    },
    { status: 400 },
  )

/**
 * The subscription's models by their name in the pool (`claude/opus`), as
 * Anthropic's API names them. The gateway never holds the subscription's
 * login: a session with the throne mod sends these to Anthropic itself.
 */
export const claudeModels: Readonly<Record<string, string>> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
}

export const claudeModelOf = (id: string): string | undefined =>
  id.startsWith("claude/") ? claudeModels[id.slice("claude/".length)] : undefined

/**
 * Every provider the gateway serves: those saved, then the `codex` provider
 * when this machine has a ChatGPT login for Codex. A saved provider of that
 * name is never made, so the name is the detected one's.
 */
export async function gatewayProviders(db: Db, options: LlmOptions = {}): Promise<Array<Provider>> {
  const off = await unavailableModels(db)
  return (await everyProvider(db, options)).map((provider) => ({
    ...provider,
    // A model its provider stopped offering is served to no one.
    models: provider.models.filter(
      (model) => !off.has(`${provider.name}/${model.id}`) && model.gone !== true,
    ),
  }))
}

async function everyProvider(db: Db, options: LlmOptions): Promise<Array<Provider>> {
  const saved = await listProviders(db)
  const codex = await codexProvider(options.codex).catch(() => undefined)
  return codex ? [...saved.filter((one) => one.name !== codex.name), codex] : saved
}

/** The Claude Code subscription's models, as the pool lists them: asked of Anthropic by the session itself. */
export const subscriptionProvider: Provider = {
  name: "claude",
  baseUrl: "https://api.anthropic.com",
  api: "subscription",
  key: "",
  detected: true,
  models: Object.keys(claudeModels).map((id) => ({ id })),
}

/**
 * Every model in the pool, for Settings and the pickers: the subscription's,
 * the providers saved, and the Codex login's, each model marked available or
 * not. The gateway serves the available ones of all but the subscription's.
 */
export async function listedProviders(db: Db, options: LlmOptions = {}): Promise<Array<Provider>> {
  const off = await unavailableModels(db)
  // Lists older than an hour are read again, in the background, while throne is in use.
  if (options.fetch === undefined) await refreshStale(db)
  const status = await refreshStatus(db)
  return [subscriptionProvider, ...(await everyProvider(db, options))].map((provider) => ({
    ...provider,
    ...(provider.detected !== true && status[provider.name]
      ? { refreshed: status[provider.name] }
      : {}),
    models: provider.models.map((model) => ({
      ...model,
      available: !off.has(`${provider.name}/${model.id}`),
    })),
  }))
}

/**
 * The gateway's one entry point. `path` is what follows `/llm` in the URL:
 * `POST /v1/messages`, `POST /v1/messages/count_tokens`, `GET /v1/models`
 * and `GET /v1/models/<provider>/<model>`. It always answers, never throws,
 * and every failure is in Anthropic's error shape.
 */
export async function serveLlm(
  request: Request,
  path: string,
  options: ServeOptions,
): Promise<Response> {
  // A browser has no business here, whatever page it is on.
  if (request.headers.has("origin")) {
    return refusal(403, "permission_error", "the model gateway does not answer browsers")
  }
  const route = (path.split("?")[0] ?? "").replace(/\/+$/, "")
  const { db } = options

  if (route === "/v1/fallbacks") {
    if (request.method !== "GET")
      return refusal(405, "invalid_request_error", "fallbacks are read with GET")
    // What a session with the throne mod needs to leave a subscription model it was refused on.
    const { chains, policy } = await readFallbacks(db)
    return Response.json({ chains, triggers: policy.triggers, models: claudeModels })
  }
  if (route === "/v1/models" || route.startsWith("/v1/models/")) {
    if (request.method !== "GET")
      return refusal(405, "invalid_request_error", "models are read with GET")
    const entries = (await gatewayProviders(db, options)).flatMap((provider) =>
      provider.models.map((model) => modelEntry(`${provider.name}/${model.id}`, model)),
    )
    if (route === "/v1/models") {
      return Response.json({
        data: entries,
        has_more: false,
        first_id: entries[0]?.id ?? null,
        last_id: entries.at(-1)?.id ?? null,
      })
    }
    const id = decodeURIComponent(route.slice("/v1/models/".length))
    const entry = entries.find((one) => one.id === id)
    return entry
      ? Response.json(entry)
      : refusal(404, "not_found_error", `throne's model gateway has no model ${id.slice(0, 200)}`)
  }

  const counting = route === "/v1/messages/count_tokens"
  if (route !== "/v1/messages" && !counting) {
    return refusal(404, "not_found_error", "the model gateway has no such path")
  }
  if (request.method !== "POST") {
    return refusal(405, "invalid_request_error", "messages are sent with POST")
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (!isObject(body) || typeof body.model !== "string" || !Array.isArray(body.messages)) {
    return refusal(400, "invalid_request_error", "a request is JSON with a model and messages")
  }
  if (isObject(body.thread) && body.thread.type === "continue") return threadRefusal()
  const orphan = orphanToolResult(body)
  if (orphan !== undefined) {
    return refusal(
      400,
      "invalid_request_error",
      `messages: the tool_result for ${orphan.slice(0, 80)} has no tool_use before it; send the whole conversation`,
    )
  }
  const providers = await gatewayProviders(db, options)
  const requested = body.model
  const subscription = claudeModelOf(requested)
  if (!findModel(providers, requested) && subscription === undefined) {
    return refusal(
      404,
      "not_found_error",
      `throne's model gateway has no model ${requested.slice(0, 200)}`,
    )
  }
  if (counting) {
    return Response.json(
      { input_tokens: estimateRequest(body) },
      { headers: { "x-throne-token-count": "estimate" } },
    )
  }
  return answerWithFallbacks(request, body, requested, providers, db, options)
}

type Tried = { readonly ok: Response } | { readonly failure: Failure }

const failureOf = async (response: Response): Promise<Failure> => {
  const text = await response.text().catch(() => "")
  let type = "api_error"
  let message = `the model failed (${response.status})`
  try {
    const parsed = JSON.parse(text) as { error?: { type?: unknown; message?: unknown } }
    if (typeof parsed.error?.type === "string") type = parsed.error.type
    if (typeof parsed.error?.message === "string") message = parsed.error.message
  } catch {
    // Not Anthropic's shape; the status says enough.
  }
  const retryAfter = response.headers.get("retry-after")
  return { status: response.status, type, message, ...(retryAfter ? { retryAfter } : {}) }
}

const passing = new Set([
  "content_block_start",
  "content_block_delta",
  "message_delta",
  "message_stop",
])

/**
 * Holds a streamed answer until it is clearly passing: its first content, or
 * its end. An error before that is a failure the next model may take instead,
 * since the caller has seen nothing; after it, the answer is the caller's.
 */
async function holdUntilPassing(response: Response): Promise<Tried> {
  if (!response.body) return { ok: response }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const held: Array<Uint8Array> = []
  let text = ""
  for (;;) {
    let read: Awaited<ReturnType<typeof reader.read>>
    try {
      read = await reader.read()
    } catch {
      return { failure: { status: 529, type: "overloaded_error", message: "the answer broke off" } }
    }
    if (read.done) {
      return {
        failure: {
          status: 529,
          type: "overloaded_error",
          message: "the answer broke off before it began",
        },
      }
    }
    held.push(read.value)
    text += decoder.decode(read.value, { stream: true })
    let verdict: Tried | "pass" | undefined
    for (const frame of text.split("\n\n").slice(0, -1)) {
      const event = /^event: *(.+)$/m.exec(frame)?.[1]?.trim()
      if (event === undefined) continue
      if (passing.has(event)) {
        verdict = "pass"
        break
      }
      if (event === "error") {
        const data = /^data: *(.+)$/m.exec(frame)?.[1] ?? "{}"
        let type = "overloaded_error"
        let message = "the model failed while answering"
        try {
          const parsed = JSON.parse(data) as { error?: { type?: unknown; message?: unknown } }
          if (typeof parsed.error?.type === "string") type = parsed.error.type
          if (typeof parsed.error?.message === "string") message = parsed.error.message
        } catch {
          // The event's name says enough.
        }
        void reader.cancel().catch(() => undefined)
        verdict = { failure: { status: statusOf[type] ?? 529, type, message } }
        break
      }
    }
    if (verdict === "pass") break
    if (verdict !== undefined) return verdict
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const one of held) controller.enqueue(one)
    },
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      } catch {
        controller.close()
      }
    },
    cancel() {
      void reader.cancel().catch(() => undefined)
    },
  })
  return { ok: new Response(stream, { status: response.status, headers: response.headers }) }
}

/** Asks one model once: its answer, held until passing when streamed, or why it failed. */
async function tryModel(
  request: Request,
  body: Json,
  found: { provider: Provider; model: ProviderModel },
  options: LlmOptions,
  hold: boolean,
): Promise<Tried> {
  const { provider, model } = found
  const entry: Entry = {
    provider: provider.name,
    model: model.id,
    stream: body.stream === true,
    startedMs: Date.now(),
    capture: `${new Date().toISOString().replace(/[:.]/g, "-")}-${String((captured += 1)).padStart(4, "0")}`,
  }
  const asked = { ...body, model: `${provider.name}/${model.id}` }
  let key = ""
  let response: Response
  try {
    if (provider.api === "codex") {
      await capture(entry, "received", asked)
      response = await viaCodex(request, asked, provider, model, entry, options)
    } else {
      try {
        key = await providerKey(provider, Date.now(), options.resolve)
      } catch {
        // The reason could name the reference; the provider's name is enough.
        logLine(options, entry, 502)
        return {
          failure: {
            status: 502,
            type: "authentication_error",
            message: `throne could not read its key for ${provider.name}`,
          },
        }
      }
      await capture(entry, "received", asked, key)
      response =
        provider.api === "anthropic"
          ? await viaAnthropic(request, asked, provider, model, key, entry, options)
          : await viaOpenAi(request, asked, provider, model, key, entry, options)
    }
  } catch (error) {
    const failure: Failure =
      error instanceof CallFailed
        ? { ...error.failure, message: scrub(error.failure.message, key) }
        : { status: 500, type: "api_error", message: "the model gateway failed" }
    logLine(options, entry, failure.status)
    return { failure }
  }
  if (!hold) return { ok: response }
  if (response.status >= 400) return { failure: await failureOf(response) }
  return entry.stream ? holdUntilPassing(response) : { ok: response }
}

const failedResponse = (failure: Failure): Response =>
  new Response(JSON.stringify(errorBody(failure.type, failure.message)), {
    status: failure.status,
    headers: {
      "content-type": "application/json",
      ...(failure.retryAfter === undefined ? {} : { "retry-after": failure.retryAfter }),
    },
  })

/** The answer a session can take to Anthropic itself, with its own login: a subscription model. */
const handOff = (id: string, anthropicId: string): Response =>
  new Response(
    JSON.stringify(
      errorBody(
        "invalid_request_error",
        `throne: ${id} is the subscription's; the session asks Anthropic for it itself`,
      ),
    ),
    {
      status: 409,
      headers: {
        "content-type": "application/json",
        "x-throne-fallback-to": anthropicId,
        // A session started before reads it by its former name.
        [formerName("x-throne-fallback-to")]: anthropicId,
      },
    },
  )

/**
 * The gateway's fallbacks: the models to try (the one asked for, then its
 * chain, resting ones left out), each tried again on a failure that may pass,
 * then left for the next one when the policy names the failure. A
 * subscription model in a chain is handed back to a session that can take it
 * there (the throne mod says so in `x-throne-can-hand-off`), and skipped for one
 * that cannot. A session whose subscription model already failed says so in
 * `x-throne-failed` (its trigger), and its chain starts there.
 */
async function answerWithFallbacks(
  request: Request,
  body: Json,
  requested: string,
  providers: ReadonlyArray<Provider>,
  db: Db,
  options: LlmOptions,
): Promise<Response> {
  const state = new FallbackState(db)
  const { policy, chains } = await state.settings()
  const canHandOff = headerOf(request.headers, "x-throne-can-hand-off") === "1"
  let first: { failed: string; reason: Trigger } | undefined
  let last: Failure | undefined
  const said = headerOf(request.headers, "x-throne-failed")
  if (said !== null && claudeModelOf(requested) !== undefined) {
    const reason = (Triggers as ReadonlyArray<string>).includes(said)
      ? (said as Trigger)
      : "overloaded"
    const failure: Failure = {
      status: 429,
      type: "rate_limit_error",
      message: `${requested} failed`,
    }
    const retryAfter = headerOf(request.headers, "x-throne-retry-after")
    await state.rest(requested, reason, retryAfter ? { ...failure, retryAfter } : failure, policy)
    first = { failed: requested, reason }
    last = failure
  }
  const plan = (await state.plan(requested)).filter((one) => !(first && one === first.failed))
  // A model with nowhere to fall back to is asked as it always was: once, its
  // answer streamed as it comes, and Claude Code's own retries left to work.
  const chained = (chains[requested]?.length ?? 0) > 0
  const done = async (answered: string | null): Promise<void> => {
    if (first) {
      await state.record({ requested, failed: first.failed, reason: first.reason, answered })
    }
    if (answered !== null) {
      await state.answered(answered)
      if (answered !== requested && policy.afterwards === "stay") {
        await state.stay(requested, answered)
      }
    }
  }
  for (const candidate of plan) {
    const anthropicId = claudeModelOf(candidate)
    if (anthropicId !== undefined) {
      if (!canHandOff) continue
      await done(candidate)
      return handOff(candidate, anthropicId)
    }
    const found = findModel(providers, candidate)
    if (!found) continue
    for (let attempt = 0; ; attempt += 1) {
      const tried = await tryModel(request, body, found, options, chained)
      if ("ok" in tried) {
        await done(candidate)
        return tried.ok
      }
      last = tried.failure
      if (request.signal.aborted) return failedResponse(tried.failure)
      const reason = triggerOf(tried.failure)
      const waitMs = (options.retryMs ?? 500) * 2 ** attempt
      const told = Number(tried.failure.retryAfter)
      const mayPass =
        (reason === "rateLimit" || reason === "overloaded" || reason === "stalled") &&
        !(Number.isFinite(told) && told > 10)
      if (!chained) return failedResponse(tried.failure)
      if (mayPass && attempt < policy.retries) {
        await Bun.sleep(Math.min(waitMs, 8000))
        continue
      }
      if (reason === null || !policy.triggers[reason]) {
        // Not a failure the policy walks the chain for: the caller reads it as it is.
        if (first) await done(null)
        return failedResponse(tried.failure)
      }
      await state.rest(candidate, reason, tried.failure, policy)
      first ??= { failed: candidate, reason }
      break
    }
  }
  await done(null)
  return failedResponse(
    last ?? {
      status: 529,
      type: "overloaded_error",
      message: `no model could answer for ${requested.slice(0, 200)}`,
    },
  )
}
