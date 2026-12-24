// Anthropic's side of the gateway: the error shapes every answer uses, the
// mark on thinking blocks the gateway made itself, and the pass-through for a
// provider that already speaks the Messages API (swap the key, rewrite the
// model id, stream the answer through).
import type { Provider } from "@throne/protocol"

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const list = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : [])

/**
 * A translated model's reasoning has no Anthropic signature, so its thinking
 * blocks carry this mark and the model that wrote them. It is how they are
 * recognised when a client sends them back: returned to that model, dropped
 * for any other, and never sent to an Anthropic-format provider.
 */
const signaturePrefix = "lasso-llm:"
export const signatureFor = (modelId: string): string => `${signaturePrefix}${modelId}`
export const isOwnSignature = (value: unknown): boolean =>
  typeof value === "string" && value.startsWith(signaturePrefix)

/** What went wrong, in Anthropic's vocabulary. */
export interface Failure {
  readonly status: number
  readonly type: string
  readonly message: string
  readonly retryAfter?: string
}

export const errorBody = (type: string, message: string): Json => ({
  type: "error",
  error: { type, message },
})

export function errorResponse(failure: Failure): Response {
  return Response.json(errorBody(failure.type, failure.message), {
    status: failure.status,
    headers: failure.retryAfter === undefined ? {} : { "retry-after": failure.retryAfter },
  })
}

/** Removes a key from text a provider wrote, should it ever quote one back. */
export const scrub = (text: string, key: string): string =>
  key === "" ? text : text.replaceAll(key, "[key]")

/** The provider's own words for an error, out of whichever shape it used. */
export function providerMessage(body: unknown): string {
  let value: unknown = body
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      // Plain text is its own message.
    }
  }
  let message: unknown = value
  if (isObject(value)) {
    const error = value.error
    message = isObject(error)
      ? (error.message ?? error.code ?? error.type)
      : (error ?? value.message ?? value.detail)
  }
  const text =
    typeof message === "string" ? message : message == null ? "" : JSON.stringify(message)
  return text.replace(/\s+/g, " ").trim().slice(0, 400)
}

const tooLong =
  /prompt is too long|context[ _-]?(length|window|size)|maximum context|too many (input )?tokens|reduce the length/i
const rateLimited = /rate[ _-]?limit|too many requests|quota/i

/**
 * A provider's failure as Claude Code and a fallback layer expect to read it.
 * A refused key is throne's fault, not the caller's, so it answers 502.
 */
export function failureFor(
  provider: string,
  status: number,
  body: unknown,
  retryAfter?: string | null,
): Failure {
  const said = providerMessage(body)
  const detail = said === "" ? "" : `: ${said}`
  if (status === 401 || status === 403) {
    return {
      status: 502,
      type: "authentication_error",
      message: `${provider} refused throne's key for it`,
    }
  }
  if (status === 429) {
    return {
      status: 429,
      type: "rate_limit_error",
      message: `${provider} is rate limiting throne${detail}`,
      ...(retryAfter ? { retryAfter } : {}),
    }
  }
  if (status === 402) {
    return { status: 402, type: "billing_error", message: `${provider} wants payment${detail}` }
  }
  // A redirect is not followed, so it is no answer either.
  if (status === 408 || status >= 500 || status < 400) {
    return {
      status: 529,
      type: "overloaded_error",
      message: `${provider} could not answer (${status})${detail}`,
    }
  }
  if (tooLong.test(said)) {
    return { status: 400, type: "invalid_request_error", message: `prompt is too long${detail}` }
  }
  if (status === 404) {
    return {
      status: 404,
      type: "not_found_error",
      message: `${provider} has no such model${detail}`,
    }
  }
  return {
    status: 400,
    type: "invalid_request_error",
    message: `${provider} refused the request (${status})${detail}`,
  }
}

/** An error a provider sent inside a stream that had already begun. */
export function streamFailure(provider: string, error: unknown): { type: string; message: string } {
  const said = providerMessage({ error })
  const code = isObject(error) ? `${String(error.code ?? "")} ${String(error.type ?? "")}` : ""
  const detail = said === "" ? "" : `: ${said}`
  if (tooLong.test(said))
    return { type: "invalid_request_error", message: `prompt is too long${detail}` }
  if (/\b429\b/.test(code) || rateLimited.test(`${code} ${said}`)) {
    return { type: "rate_limit_error", message: `${provider} is rate limiting throne${detail}` }
  }
  return { type: "overloaded_error", message: `${provider} failed while answering${detail}` }
}

/** Where a provider's Messages API is, whether or not its base URL ends in `/v1`. */
export const messagesUrl = (baseUrl: string): string =>
  baseUrl.endsWith("/v1") ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`

/**
 * The request a pass-through provider gets: its own model id, and none of the
 * thinking blocks the gateway made for another provider's model.
 */
export function passThroughBody(body: Json, modelId: string): Json {
  const messages = list(body.messages).flatMap((message) => {
    if (!isObject(message) || !Array.isArray(message.content)) return [message]
    const content = message.content.filter(
      (block) => !(isObject(block) && block.type === "thinking" && isOwnSignature(block.signature)),
    )
    if (content.length === message.content.length) return [message]
    // A turn that was nothing but such thinking is left out whole.
    return content.length === 0 ? [] : [{ ...message, content }]
  })
  // A thread is Anthropic's own; `create` asks nothing of a provider that keeps none.
  const { thread: _thread, ...rest } = body
  return { ...rest, model: modelId, messages }
}

/**
 * Headers for a pass-through provider. Of the caller's, only the API version
 * and beta names go on; its credentials never do.
 */
export function passThroughHeaders(provider: Provider, key: string, caller: Headers): Headers {
  const headers = new Headers(provider.headers ?? {})
  headers.set("content-type", "application/json")
  headers.set("x-api-key", key)
  headers.set("anthropic-version", caller.get("anthropic-version") ?? "2023-06-01")
  const beta = caller.get("anthropic-beta")
  if (beta !== null) headers.set("anthropic-beta", beta)
  return headers
}

/** The provider's answer, body untouched, with only the headers a client needs. */
export function passThroughResponse(upstream: Response, body: BodyInit | null): Response {
  const headers = new Headers()
  for (const name of ["content-type", "request-id", "retry-after"]) {
    const value = upstream.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  if (!headers.has("cache-control")) headers.set("cache-control", "no-cache")
  return new Response(body, { status: upstream.status, headers })
}
