import type { GatewayServer } from "@lasso/protocol"
import { RetryError, type Credentials } from "./credentials.ts"
import { NeedsAuth } from "./registry.ts"
import {
  boundedBody,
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
function upstreamError(value: unknown, secrets: string[]) {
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
  version: string
  id: string | null
  headers?: Headers
  info: Fields
}

async function* events(res: Response, limit: number) {
  const body = boundedBody(res, limit)
  if (!res.headers.get("content-type")?.includes("text/event-stream")) {
    yield object(await new Response(body).json())
    return
  }

  let buffer = ""
  const delimiter = /\r?\n\r?\n/g
  const decoder = new TextDecoder()
  for await (const chunk of body) {
    delimiter.lastIndex = Math.max(0, buffer.length - 3)
    buffer += decoder.decode(chunk, { stream: true })
    for (;;) {
      const end = delimiter.exec(buffer)
      if (!end) break
      const data = buffer
        .slice(0, end.index)
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      buffer = buffer.slice(delimiter.lastIndex)
      delimiter.lastIndex = 0
      if (data) yield object(JSON.parse(data))
    }
  }
}

/** What the catalog needs of an upstream, over HTTP (Client) or stdio (StdioClient). */
export interface Upstream {
  connect(signal?: AbortSignal): Promise<{ info: Fields }>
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
        if (extra) for (const [k, v] of extra) headers.set(k, v)
        body = { ...body, params: modernParams(object(body.params)) }
      } else if (session.version) headers.set("MCP-Protocol-Version", session.version)
      if (session.id) headers.set("Mcp-Session-Id", session.id)
      const res = await fetch(this.server.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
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
      if (error) throw upstreamError(error, secrets)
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
  ) {
    const id = crypto.randomUUID()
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
    for await (const msg of events(res, limit)) {
      if (typeof msg.method === "string") {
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
        } else if (msg.method.endsWith("/list_changed")) this.changed()
        else if (
          msg.method === "notifications/progress" &&
          object(msg.params).progressToken === object(params._meta).progressToken
        )
          progress?.(msg)
        continue
      }
      if (msg.id !== id) continue
      if (msg.error) throw upstreamError(msg.error, secrets)
      if (!msg.result || typeof msg.result !== "object") throw new Error()
      return object(msg.result)
    }
    throw new Error()
  }
  private async open(signal: AbortSignal) {
    const session: Session = { version: modern, id: null, info: {} }
    try {
      const info = await this.rpc(
        "server/discover",
        {},
        session,
        AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      )
      if (!Array.isArray(info.supportedVersions)) throw new Error()
      if (!info.supportedVersions.includes(modern)) throw new Error()
      session.info = { ...info, serverInfo: object(info._meta)[prefix + "serverInfo"] ?? identity }
      return session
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
