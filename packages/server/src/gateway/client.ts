import type { GatewayServer } from "@throne/protocol"
import { RetryError, type Credentials } from "./credentials.ts"
import { NeedsAuth } from "./registry.ts"
import {
  boundedBody,
  eventsExtension,
  maxResponseBytes,
  type Fields,
  type Progress,
  identity,
  legacy,
  mirrors,
  modern,
  modernParams,
  object,
  prefix,
  RpcError,
} from "./protocol.ts"

class SessionLost extends Error {}

export type EventFrame = (method: string, params: Fields) => Promise<void>

export function discovery(info: Fields) {
  if (!Array.isArray(info.supportedVersions) || !info.supportedVersions.includes(modern))
    throw new Error("Unsupported protocol version")
  const settings = object(object(info.capabilities).extensions)[eventsExtension]
  return {
    info: { ...info, serverInfo: object(info._meta)[prefix + "serverInfo"] ?? identity },
    events: settings !== null && typeof settings === "object" && !Array.isArray(settings),
  }
}

export function eventParams(events: boolean, params: Fields) {
  if (!events) throw new RpcError(-32601, "Events not supported")
  if (!("_meta" in params)) return params
  const clean = { ...params }
  delete clean._meta
  return clean
}

// Never relay peer error text or arbitrary data: it may include callback credentials.
export function eventError(value: unknown) {
  const { code, data } = object(value)
  const { kind, feature, reason, value: mode, max, limit } = object(data)
  let safe: Fields | undefined
  if (code === -32023 && (kind === "event" || kind === "subscription")) safe = { kind }
  if (code === -32025 && (limit === "subscriptions" || limit === "registrations"))
    safe = Number.isSafeInteger(max) ? { limit, max } : { limit }
  if (code === -32026) {
    if (feature === "deliveryMode" && (mode === "push" || mode === "poll" || mode === "webhook"))
      safe = { feature, value: mode }
    if ((feature === "inputSchema" || feature === "payloadSchema") && reason === "schema_changed")
      safe = { feature, reason }
  }
  if (
    code === -32027 &&
    typeof reason === "string" &&
    [
      "connection_refused",
      "timeout",
      "tls_error",
      "http_4xx",
      "http_5xx",
      "challenge_failed",
    ].includes(reason)
  )
    safe = { reason }
  return new RpcError(
    typeof code === "number" ? code : -32603,
    "Upstream event request failed",
    safe,
  )
}

function upstreamError(value: unknown, secrets: string[], method: string) {
  if (method.startsWith("events/")) return eventError(value)
  const { code, message } = object(value)
  const sensitive =
    /(?:bearer|basic)\s+\S+|(?:authorization|api[_-]?key|token|password|secret)["']?\s*[:=]|op:\/\//i
  const text =
    typeof message === "string" &&
    !sensitive.test(message) &&
    !secrets.some((v) => v && message.includes(v))
      ? message
      : "Upstream request failed"
  return new RpcError(typeof code === "number" ? code : -32603, text)
}
interface Session {
  events: boolean
  version: string
  id: string | null
  headers?: Headers
  info: Fields
}

async function* events(res: Response, limit: number, stream: boolean) {
  if (!res.headers.get("content-type")?.includes("text/event-stream")) {
    yield object(await new Response(boundedBody(res, limit)).json())
    return
  }
  const body = stream ? res.body : boundedBody(res, limit)
  if (!body) throw new Error("Missing upstream response")
  const decoder = new TextDecoder()
  let line = ""
  let data = ""
  let bytes = 0
  for await (const chunk of body) {
    for (let start = 0; start < chunk.length;) {
      const end = chunk.indexOf(10, start)
      const next = end < 0 ? chunk.length : end + 1
      bytes += next - start
      if (bytes > limit) throw new Error("Upstream frame too large")
      line += decoder.decode(chunk.subarray(start, end < 0 ? next : end), { stream: end < 0 })
      start = next
      if (end < 0) break
      if (line.endsWith("\r")) line = line.slice(0, -1)
      if (!line) {
        if (data) yield object(JSON.parse(data))
        data = ""
        bytes = 0
      } else if (line.startsWith("data:")) data += line.slice(5).trimStart() + "\n"
      line = ""
    }
  }
}

/** What the catalog needs of an upstream, over HTTP (Client) or stdio (StdioClient). */
export interface Upstream {
  connect(signal?: AbortSignal): Promise<{ info: Fields; events: boolean }>
  stream(params: Fields, signal: AbortSignal, headers: Headers, onFrame: EventFrame): Promise<void>
  call(
    method: string,
    params: Fields,
    signal: AbortSignal,
    extra?: Headers,
    progress?: Progress,
    limit?: number,
  ): Promise<Fields>
  close(): void
  rediscover(): void
  /** Why it last failed, when it can say more than "Upstream unavailable". */
  problem?(): string | undefined
}

export class Client implements Upstream {
  private session: Promise<Session> | undefined
  private calls = new Map<Promise<Session>, number>()
  private lifetime = new AbortController()
  constructor(
    private server: GatewayServer,
    private user: string,
    private credentials: Credentials,
    private changed: () => void,
  ) {}
  close() {
    this.lifetime.abort()
    this.rediscover()
  }
  private release(session: Session) {
    if (!session.id || !session.headers) return
    const headers = new Headers(session.headers)
    headers.set("Mcp-Session-Id", session.id)
    headers.set("MCP-Protocol-Version", session.version)
    void fetch(this.server.url, {
      method: "DELETE",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    })
      .then((r) => r.body?.cancel())
      .catch(() => {})
  }
  rediscover() {
    const previous = this.session
    this.session = undefined
    if (previous && !this.calls.has(previous)) this.retire(previous)
  }
  private retire(previous: Promise<Session>) {
    void previous.then(
      (s) => this.release(s),
      () => {},
    )
  }
  private async post(body: Fields, session: Session, signal: AbortSignal, extra?: Headers) {
    const method = String(body.method)
    const send = async (rejected?: string) => {
      const headers = await this.credentials.headers(this.server, this.user, rejected)
      const secrets = Array.from(headers.values(), (v) => v.replace(/^Bearer /i, ""))
      if (method === "initialize") session.headers = new Headers(headers)
      headers.set("Content-Type", "application/json")
      headers.set("Accept", "application/json, text/event-stream")
      if (session.version === modern) {
        for (const [k, v] of mirrors(method, object(body.params))) headers.set(k, v)
        if (extra)
          for (const [k, v] of extra)
            if (!method.startsWith("events/") || k.toLowerCase().startsWith("mcp-param-"))
              headers.set(k, v)
      } else if (session.version) headers.set("MCP-Protocol-Version", session.version)
      if (session.id) headers.set("Mcp-Session-Id", session.id)
      const res = await fetch(this.server.url, {
        method: "POST",
        headers,
        body: JSON.stringify(
          session.version === modern
            ? { ...body, params: modernParams(object(body.params)) }
            : body,
        ),
        signal: AbortSignal.any([this.lifetime.signal, signal]),
        redirect: "error",
      })
      return { res, token: headers.get("authorization"), secrets }
    }
    let { res, token, secrets } = await send()
    if (res.status === 401 || res.status === 403) this.credentials.forgetRefs(this.server.id)
    if (res.status === 401 && token && this.server.auth === "oauth") {
      await res.body?.cancel()
      const retry = await send(token)
      if (retry.res.status === 401)
        await this.credentials.reject(this.server, this.user, retry.token)
      res = retry.res
      secrets = retry.secrets
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel()
      this.credentials.forgetRefs(this.server.id)
      throw new NeedsAuth()
    }
    if (res.status === 404 && session.id) {
      await res.body?.cancel()
      throw new SessionLost()
    }
    if (!res.ok && (res.status === 429 || res.headers.has("retry-after"))) {
      await res.body?.cancel()
      throw new RetryError(res.headers.get("retry-after"))
    }
    if (!res.ok) {
      const error = object(await new Response(boundedBody(res)).json().catch(() => null)).error
      if (error) throw upstreamError(error, secrets, method)
      throw new Error()
    }
    return { res, secrets }
  }
  private async rpc(
    method: string,
    params: Fields,
    session: Session,
    signal: AbortSignal,
    extra?: Headers,
    progress?: Progress,
    limit = maxResponseBytes,
    onFrame?: EventFrame,
  ) {
    const id = crypto.randomUUID()
    if (method.startsWith("events/")) params = eventParams(session.events, params)
    if (session.version !== modern && params._meta) {
      const meta = { ...object(params._meta) }
      for (const key of ["protocolVersion", "clientInfo", "clientCapabilities"])
        delete meta[prefix + key]
      params = { ...params, _meta: meta }
    }
    const { res, secrets } = await this.post(
      { jsonrpc: "2.0", id, method, params },
      session,
      signal,
      extra,
    )
    if (method === "initialize") session.id = res.headers.get("Mcp-Session-Id")
    const sse = res.headers.get("content-type")?.includes("text/event-stream")
    for await (const msg of events(res, limit, !!onFrame)) {
      signal.throwIfAborted()
      if (typeof msg.method === "string") {
        if (onFrame) {
          const frame = object(msg.params)
          if (
            !sse ||
            msg.jsonrpc !== "2.0" ||
            msg.id !== undefined ||
            !msg.method.startsWith("notifications/events/") ||
            object(frame._meta)[prefix + "subscriptionId"] !== id
          )
            throw new Error("Unexpected stream message")
          await onFrame(msg.method, frame)
          if (msg.method === "notifications/events/terminated") return {}
          continue
        }
        if (msg.id !== undefined && session.version !== modern) {
          const declined = await this.post(
            msg.method === "ping"
              ? { jsonrpc: "2.0", id: msg.id, result: {} }
              : {
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32601, message: "Unsupported request" },
                },
            session,
            signal,
          )
          await declined.res.body?.cancel()
        } else if (
          msg.method.endsWith("/list_changed") &&
          msg.method !== "notifications/events/list_changed"
        )
          this.changed()
        else if (
          msg.method === "notifications/progress" &&
          object(msg.params).progressToken === object(params._meta).progressToken
        )
          progress?.(msg)
        continue
      }
      if (msg.id !== id) continue
      if (msg.error) throw upstreamError(msg.error, secrets, method)
      if (onFrame) throw new Error("Stream ended without termination")
      if (!msg.result || typeof msg.result !== "object") throw new Error()
      return object(msg.result)
    }
    throw new Error()
  }
  private async open(signal: AbortSignal) {
    const session: Session = { version: modern, id: null, info: {}, events: false }
    try {
      const info = await this.rpc(
        "server/discover",
        {},
        session,
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      )
      return { ...session, ...discovery(info) }
    } catch (e) {
      if (e instanceof NeedsAuth || e instanceof RetryError || signal.aborted) throw e
    }
    session.version = ""
    try {
      const init = await this.rpc(
        "initialize",
        { clientInfo: identity, capabilities: {}, protocolVersion: legacy[0] },
        session,
        signal,
      )
      if (typeof init.protocolVersion !== "string" || !legacy.includes(init.protocolVersion))
        throw new Error()
      session.info = init
      session.version = init.protocolVersion
      const ack = await this.post(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        session,
        signal,
      )
      await ack.res.body?.cancel()
      return session
    } catch (e) {
      this.release(session)
      throw e
    }
  }
  connect(signal: AbortSignal = AbortSignal.timeout(20000)) {
    if (!this.session) {
      const opening = this.open(signal)
      this.session = opening
      void opening.catch(() => {
        if (this.session === opening) this.session = undefined
      })
    }
    return this.session
  }
  async stream(params: Fields, signal: AbortSignal, headers: Headers, onFrame: EventFrame) {
    const connecting = this.connect(signal)
    const session = await connecting
    const controller = new AbortController()
    try {
      await this.rpc(
        "events/stream",
        params,
        session,
        AbortSignal.any([signal, controller.signal]),
        headers,
        undefined,
        maxResponseBytes,
        onFrame,
      )
    } catch (error) {
      // A replacement HTTP peer must advertise Events before the next stream opens.
      if (this.session === connecting && !signal.aborted) this.rediscover()
      throw error
    } finally {
      controller.abort()
    }
  }
  async call(
    method: string,
    params: Fields,
    signal: AbortSignal,
    extra?: Headers,
    progress?: Progress,
    limit = maxResponseBytes,
  ) {
    for (let attempt = 0; ; attempt++) {
      const connecting = this.connect(signal)
      this.calls.set(connecting, (this.calls.get(connecting) ?? 0) + 1)
      try {
        return await this.rpc(method, params, await connecting, signal, extra, progress, limit)
      } catch (e) {
        if (attempt || !(e instanceof SessionLost || (e instanceof RpcError && e.code === -32022)))
          throw e
        if (this.session === connecting) this.rediscover()
      } finally {
        const left = this.calls.get(connecting)! - 1
        if (left) this.calls.set(connecting, left)
        else {
          this.calls.delete(connecting)
          if (this.session !== connecting) this.retire(connecting)
        }
      }
    }
  }
}
