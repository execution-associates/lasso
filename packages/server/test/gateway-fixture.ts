import { createHash } from "node:crypto"
import { modern, prefix, type Fields } from "../src/gateway/protocol.ts"

export const tool = {
  name: "look_up",
  description: "Look up a record",
  inputSchema: { type: "object", properties: { query: { type: "string" } } },
  annotations: { readOnlyHint: true },
  _meta: { example: true },
}
export const output = {
  content: [{ type: "text", text: "done" }],
  structuredContent: { n: 4 },
  isError: false,
  _meta: { tag: 42 },
}
export const uri = "file:///docs/a%20b?rev=5#start"
export function upstream() {
  const state = {
    requests: 0,
    tool,
    keepRejecting: false,
    retryAfter: "",
    waitForCall: undefined as Promise<void> | undefined,
    calls: 0,
    deletes: 0,
    pongs: 0,
    lists: 0,
    listFailure: false,
    transient: false,
    noResource: false,
    advertised: "/oauth",
    cloudflare: false,
    cimd: false,
    registration: true,
    refusal: "",
    documentId: "",
    cancelled: false,
    failCall: 0,
    operationError: false,
    toolError: false,
    blockCall: false,
    sessions: 0,
    lost: false,
    refreshes: 0,
    challenge: "",
    reject: false,
    fail: false,
    // Runs just before a refresh is refused, as another process refreshing first would.
    onRefuse: (): void | Promise<void> => {},
    expire: false,
    dcr: 0,
    metadata: 0,
    resource: "",
    auth: "",
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { origin, pathname: path } = new URL(req.url)
      if (req.method === "DELETE") {
        state.deletes++
        return new Response(null, { status: 204 })
      }
      const bad = (status = 400) => new Response("private-diagnostic", { status })
      if (
        path ===
        (state.cloudflare
          ? "/.well-known/cloudflare-access-protected-resource/oauth"
          : "/protected")
      ) {
        state.metadata++
        if (state.noResource) return bad(404)
        return Response.json({
          resource: origin + state.advertised,
          authorization_servers: [origin],
        })
      }
      if (path.startsWith("/.well-known/oauth-protected-resource")) return bad(404)
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: origin,
          authorization_endpoint: origin + "/authorize",
          token_endpoint: origin + "/token",
          registration_endpoint: state.registration ? origin + "/register" : undefined,
          client_id_metadata_document_supported: state.cimd,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        })
      if (path === "/register") {
        state.dcr++
        if (state.refusal)
          return Response.json(
            { error: "invalid_client_metadata", error_description: state.refusal },
            { status: 400 },
          )
        return Response.json(
          {
            ...(await req.json()),
            client_id: "registered",
            client_secret: "private-dcr",
            token_endpoint_auth_method: "client_secret_post",
          },
          { status: 201 },
        )
      }
      if (path === "/token") {
        const body = new URLSearchParams(await req.text())
        state.resource = body.get("resource") ?? ""
        if (state.documentId) {
          if (
            body.get("client_id") !== state.documentId ||
            body.has("client_secret") ||
            req.headers.has("authorization")
          )
            return bad()
          const response = await fetch(state.documentId)
          const metadata = await response.json()
          if (
            metadata.client_id !== state.documentId ||
            metadata.token_endpoint_auth_method !== "none" ||
            !metadata.redirect_uris.includes(body.get("redirect_uri"))
          )
            return bad()
        } else if (!["private-dcr", "private-manual"].includes(body.get("client_secret") ?? ""))
          return bad()
        if (body.get("grant_type") === "refresh_token") {
          state.refreshes++
          await Bun.sleep(25)
          if (state.transient)
            return new Response(null, { status: 503, headers: { "retry-after": state.retryAfter } })
          if (state.fail || body.get("refresh_token") !== "private-refresh") {
            await state.onRefuse()
            return Response.json({ error: "invalid_grant" }, { status: 400 })
          }
          state.reject = state.keepRejecting
        } else if (
          body.get("code") !== "good" ||
          createHash("sha256")
            .update(body.get("code_verifier") ?? "")
            .digest("base64url") !== state.challenge
        )
          return bad()
        return Response.json({
          access_token: `private-token-${state.refreshes}`,
          refresh_token: "private-refresh",
          expires_in: state.expire && !state.refreshes ? 1 : 3600,
          token_type: "Bearer",
        })
      }
      if (path === "/hang")
        return new Promise<Response>((resolve) =>
          req.signal.addEventListener("abort", () => resolve(bad())),
        )
      if (path === "/down") return bad(500)
      state.requests++
      state.auth = req.headers.get("authorization") ?? ""
      if (
        path === "/oauth" &&
        (state.reject || state.auth !== `Bearer private-token-${state.refreshes}`)
      )
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": state.cloudflare
              ? `Bearer realm="OAuth", error="invalid_token", resource_metadata="${origin}/.well-known/cloudflare-access-protected-resource/oauth"`
              : `Bearer resource_metadata="${origin}/protected"`,
          },
        })
      if (path === "/bearer" && state.auth !== "Bearer private-typed") return bad(401)
      if (path === "/headers" && req.headers.get("x-key") !== "private-typed") return bad(401)
      const { id, method, params, result } = await req.json()
      if (id === "ping") {
        if (result && Object.keys(result).length === 0) state.pongs++
        return new Response(null, { status: 202 })
      }
      const info = {
        capabilities: { tools: {}, prompts: {}, resources: {} },
        instructions: "Keep the original names",
        serverInfo: { name: "original", version: "1" },
      }
      const reply = (result: Fields, headers?: HeadersInit) => {
        const msg = { jsonrpc: "2.0", id, result }
        if (path === "/sse" && method !== "initialize")
          return new Response(
            `data: {"jsonrpc":"2.0","id":"ping","method":"ping"}\n\n: keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":7,"progress":1}}\r\n\r\ndata: ${JSON.stringify(msg)}\r\n\r\n`,
            { headers: { "Content-Type": "text/event-stream" } },
          )
        return Response.json(msg, headers ? { headers } : undefined)
      }
      if (path === "/modern") {
        if (
          req.headers.get("Mcp-Method") !== method ||
          req.headers.get("Mcp-Protocol-Version") !== modern ||
          !params._meta[prefix + "clientCapabilities"]
        )
          return bad()
        if (method === "server/discover")
          return reply({
            ...info,
            resultType: "complete",
            supportedVersions: [modern],
            _meta: { [prefix + "serverInfo"]: info.serverInfo },
          })
        if (method === "tools/call" && req.headers.get("Mcp-Name") !== params.name) return bad()
      } else {
        if (method === "server/discover") return bad(path === "/sse" ? 500 : 400)
        if (method === "initialize") {
          state.sessions++
          return reply(
            { ...info, protocolVersion: "2025-06-18" },
            { "Mcp-Session-Id": "session" + state.sessions },
          )
        }
        if (state.lost || req.headers.get("Mcp-Session-Id") !== "session" + state.sessions) {
          state.lost = false
          return bad(404)
        }
        if (req.headers.get("Mcp-Protocol-Version") !== "2025-06-18") return bad()
        if (method === "notifications/initialized") return new Response(null, { status: 202 })
      }
      if (state.operationError && ["tools/call", "prompts/get", "resources/read"].includes(method))
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Missing record id", data: { private: true } },
          },
          { status: 400 },
        )
      switch (method) {
        case "tools/list":
          state.lists++
          if (state.listFailure) return bad(500)
          return reply(
            params.cursor
              ? { tools: [{ ...tool, name: "write" }] }
              : { tools: [state.tool], nextCursor: "more" },
          )
        case "tools/call":
          state.calls++
          await state.waitForCall
          if (state.blockCall)
            return new Promise<Response>((resolve) =>
              req.signal.addEventListener("abort", () => {
                state.cancelled = true
                resolve(bad())
              }),
            )
          if (state.failCall) return bad(state.failCall)
          if (state.toolError)
            return reply({ isError: true, content: [{ type: "text", text: "Record not found" }] })
          return params.name === "look_up" ? reply(output) : bad()
        case "prompts/list":
          return reply({ prompts: [{ name: "draft_it" }] })
        case "prompts/get":
          return reply({ messages: [], description: params.name })
        case "resources/list":
          return reply({ resources: [{ uri, name: "doc" }] })
        case "resources/templates/list":
          return reply({
            resourceTemplates: [{ uriTemplate: "file:///docs/{path}", name: "docs" }],
          })
        case "resources/read":
          return params.uri === uri ? reply({ contents: [{ uri, text: "test" }] }) : bad()
        default:
          return bad()
      }
    },
  })
  return { url: server.url.origin, state, stop: () => server.stop(true) }
}
