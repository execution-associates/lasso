import type { GatewayServer } from "@lasso/protocol"
import type { Credentials } from "./credentials.ts"
import { NeedsAuth } from "./registry.ts"
import {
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
class LegacyOnly extends Error {}
interface Session {
  version: string
  id: string | null
  info: Fields
}

async function* events(res: Response) {
  if (!res.headers.get("content-type")?.includes("text/event-stream")) {
    yield object(await res.json())
    return
  }
  if (!res.body) throw new Error()
  let buffer = ""
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk
    for (;;) {
      const end = /\r?\n\r?\n/.exec(buffer)
      if (!end) break
      const data = buffer
        .slice(0, end.index)
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      buffer = buffer.slice(end.index + end[0].length)
      if (data) yield object(JSON.parse(data))
    }
  }
}

export class Client {
  private session: Promise<Session> | undefined
  private lifetime = new AbortController()
  constructor(
    private server: GatewayServer,
    private user: string,
    private credentials: Credentials,
    private changed: () => void,
  ) {}
  close() {
    this.lifetime.abort()
  }
  // Refresh instructions and capabilities as well as list pages. Existing calls
  // retain their session until their own response stream ends.
  rediscover() {
    this.session = undefined
  }
  private async post(body: Fields, session: Session, signal: AbortSignal, extra?: Headers) {
    const method = String(body.method)
    const send = async (rejected?: string) => {
      const headers = await this.credentials.headers(this.server, this.user, rejected)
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
      return { res, token: headers.get("authorization") }
    }
    let { res, token } = await send()
    if (res.status === 401 && token && this.server.auth === "oauth") {
      await res.body?.cancel()
      res = (await send(token)).res
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel()
      throw new NeedsAuth()
    }
    if (res.status === 404 && session.id) {
      await res.body?.cancel()
      throw new SessionLost()
    }
    if (method === "server/discover" && res.status === 400) {
      const error = object(object(await res.json().catch(() => null)).error)
      const supported = object(error.data).supported
      if (
        error.code === -32020 ||
        error.code === -32021 ||
        (error.code === -32022 &&
          (!Array.isArray(supported) || !legacy.some((v) => supported.includes(v))))
      )
        throw new Error()
      throw new LegacyOnly()
    }
    if (res.status === 400) {
      const error = object(object(await res.json().catch(() => null)).error)
      if (error.code === -32602) throw new RpcError(-32602, "Invalid upstream parameters")
      throw new Error()
    }
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error()
    }
    return res
  }
  private async rpc(
    method: string,
    params: Fields,
    session: Session,
    signal: AbortSignal,
    extra?: Headers,
    progress?: Progress,
  ) {
    const id = crypto.randomUUID()
    if (session.version !== modern && params._meta) {
      const meta = { ...object(params._meta) }
      for (const key of ["protocolVersion", "clientInfo", "clientCapabilities"])
        delete meta[prefix + key]
      params = { ...params, _meta: meta }
    }
    const res = await this.post({ jsonrpc: "2.0", id, method, params }, session, signal, extra)
    if (method === "initialize") session.id = res.headers.get("Mcp-Session-Id")
    for await (const msg of events(res)) {
      if (typeof msg.method === "string") {
        if (msg.id !== undefined && session.version !== modern) {
          const declined = await this.post(
            { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Unsupported request" } },
            session,
            signal,
          )
          await declined.body?.cancel()
        } else if (msg.method.endsWith("/list_changed")) this.changed()
        else if (
          msg.method === "notifications/progress" &&
          object(msg.params).progressToken === object(params._meta).progressToken
        )
          progress?.(msg)
        continue
      }
      if (msg.id !== id) continue
      if (msg.error) {
        const code = object(msg.error).code
        if (method === "server/discover" && (code === -32601 || code === -32600 || code === -32002))
          throw new LegacyOnly()
        throw new RpcError(typeof code === "number" ? code : -32603, "Upstream request failed")
      }
      if (!msg.result || typeof msg.result !== "object") throw new Error()
      return object(msg.result)
    }
    throw new Error()
  }
  private async open(signal: AbortSignal) {
    const session: Session = { version: modern, id: null, info: {} }
    try {
      const info = await this.rpc("server/discover", {}, session, signal)
      if (!Array.isArray(info.supportedVersions)) throw new LegacyOnly()
      if (!info.supportedVersions.includes(modern)) throw new Error()
      session.info = { ...info, serverInfo: object(info._meta)[prefix + "serverInfo"] ?? identity }
      return session
    } catch (e) {
      if (!(e instanceof LegacyOnly)) throw e
    }
    session.version = ""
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
    await ack.body?.cancel()
    return session
  }
  connect(signal: AbortSignal) {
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
  ) {
    const connecting = this.connect(signal)
    try {
      return await this.rpc(method, params, await connecting, signal, extra, progress)
    } catch (e) {
      if (!(e instanceof SessionLost)) throw e
      if (this.session === connecting) this.session = undefined
      return this.rpc(method, params, await this.connect(signal), signal, extra, progress)
    }
  }
}
