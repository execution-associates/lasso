import { afterEach, expect, test } from "bun:test"
import type { GatewayInput } from "@lasso/protocol"
import { actionTools, serveAction } from "../src/actions.ts"
import { BotToolTokens } from "../src/bot-tools.ts"
import { gatewayActions } from "../src/gateway/actions.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import { gatewayCaller, gatewayContext, gatewayRoute } from "../src/gateway/http.ts"
import { type Fields, modern, modernParams, mirrors, prefix } from "../src/gateway/protocol.ts"
import { owner, type Caller } from "../src/gateway/registry.ts"
import { serveMcp } from "../src/mcp.ts"
import { openStore } from "../src/store.ts"
import { output, tool, upstream, uri } from "./gateway-fixture.ts"

const clean: Array<() => void> = []
afterEach(() => {
  for (const fn of clean.splice(0)) fn()
})
const local = "http://127.0.0.1:8290"
function world() {
  const db = openStore(":memory:"),
    fake = upstream()
  clean.push(() => {
    void fake.stop()
    db.close()
  })
  const gateway = new Gateway(db, {
    allowLocalHttp: true,
    origins: () => [local, "https://self.example"],
    syncMs: 500,
  })
  const registry = gateway.registry
  const config = (id: string, extra: Partial<GatewayInput> = {}): GatewayInput => ({
    id,
    name: id,
    description: "demo",
    url: fake.url + "/" + id,
    enabled: true,
    auth: "none",
    mode: "shared",
    ...extra,
  })
  const save = (id: string, extra: Partial<GatewayInput> = {}, user = owner.user) =>
    registry.save(config(id, extra), user)
  const request = (
    method: string,
    params: Fields = {},
    path = "/gw/mcp",
    headers: HeadersInit = {},
  ) =>
    new Request(local + path, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  const rpc = async (
    method: string,
    params: Fields = {},
    path = "/gw/mcp",
    caller: Caller = owner,
    headers: HeadersInit = {},
  ) => (await gatewayRoute(request(method, params, path, headers), gateway, caller)).json()
  return { db, fake, gateway, registry, config, save, rpc, request }
}
test("transparent JSON and SSE preserve the catalog and tool output, including pagination and session recovery", async () => {
  const { rpc, save, fake } = world()
  for (const id of ["json", "sse"]) {
    save(id)
    const path = `/gw/s/${id}/mcp`
    expect((await rpc("initialize", { protocolVersion: "2025-03-26" }, path)).result).toMatchObject(
      {
        protocolVersion: "2025-03-26",
        serverInfo: { name: "original" },
        instructions: "Keep the original names",
      },
    )
    expect((await rpc("tools/list", {}, path)).result.tools).toEqual([
      tool,
      { ...tool, name: "write" },
    ])
    fake.state.lost = true
    expect((await rpc("tools/call", { name: tool.name }, path)).result).toEqual(output)
    expect((await rpc("resources/list", {}, path)).result.resources[0].uri).toBe(uri)
    expect((await rpc("prompts/list", {}, path)).result.prompts[0].name).toBe("draft_it")
  }
  expect(fake.state.calls).toBe(2)
  expect(fake.state.sessions).toBe(4)
})
test("aggregate namespaces tools and prompts and round trips opaque URIs and templates", async () => {
  const { rpc, save } = world()
  save("ok")
  save("modern")
  expect((await rpc("tools/list")).result.tools.map((t: Fields) => t.name)).toEqual([
    "modern_look_up",
    "modern_write",
    "ok_look_up",
    "ok_write",
  ])
  expect((await rpc("initialize")).result.instructions).toContain(
    "modern (modern)\nKeep the original names",
  )
  expect((await rpc("tools/call", { name: "modern_look_up" })).result).toEqual(output)
  expect((await rpc("prompts/list")).result.prompts[0].name).toBe("modern_draft_it")
  expect((await rpc("prompts/get", { name: "modern_draft_it" })).result.description).toBe(
    "draft_it",
  )
  expect((await rpc("resources/templates/list")).result.resourceTemplates[0].uriTemplate).toBe(
    "lasso-gw://modern/file:///docs/{path}",
  )
  const wrapped = (await rpc("resources/list")).result.resources[0].uri
  expect(wrapped).toBe(`lasso-gw://modern/${uri}`)
  expect((await rpc("resources/read", { uri: wrapped })).result.contents[0].uri).toBe(wrapped)
})
test("modern discovery and header validation", async () => {
  const { rpc, save } = world()
  save("modern")
  const result = await rpc(
    "server/discover",
    modernParams({}),
    "/gw/mcp",
    owner,
    mirrors("server/discover", {}),
  )
  expect(result.result.resultType).toBe("complete")
  expect(result.result.supportedVersions).toContain(modern)
  expect(
    (await rpc("tools/list", modernParams({}), "/gw/mcp", owner, mirrors("ping", {}))).error.code,
  ).toBe(-32020)
  expect(
    (await rpc("tools/list", { _meta: { [prefix + "protocolVersion"]: "2099" } })).error.code,
  ).toBe(-32022)
})
test("bot and agent grants filter discovery and calls, with explicit grants overriding agent defaults", async () => {
  const { rpc, save, gateway, registry, request, fake } = world()
  save("one")
  save("two")
  const bot = { ...owner, principal: "bot:j" },
    agent = { ...owner, principal: "agent:h/t2" }
  const path = "/gw/s/one/mcp"
  expect((await gatewayRoute(request("tools/list", {}, path), gateway, bot)).status).toBe(404)
  registry.set({ principal: "agents", kind: "server", target: "one", tools: null })
  expect((await rpc("tools/list", {}, "/gw/mcp", bot)).result.tools).toEqual([])
  expect((await rpc("tools/list", {}, path, agent)).result.tools).toHaveLength(2)
  registry.set({ principal: agent.principal, kind: "server", target: "two", tools: [] })
  expect((await rpc("tools/list", {}, "/gw/mcp", agent)).result.tools).toEqual([])
  const grant = registry.set({
    principal: bot.principal,
    kind: "server",
    target: "one",
    tools: [tool.name],
  })
  expect((await rpc("tools/list", {}, path, bot)).result.tools).toEqual([tool])
  expect((await rpc("tools/call", { name: "write" }, path, bot)).error).toBeDefined()
  expect((await rpc("tools/call", { name: "two_look_up" }, "/gw/mcp", bot)).error).toBeDefined()
  expect(fake.state.calls).toBe(0)
  expect((await rpc("tools/list")).result.tools).toHaveLength(4)
  registry.revoke(grant)
  expect((await rpc("tools/list", {}, "/gw/mcp", bot)).result.tools).toEqual([])
})
test("slow, failed, disabled and unauthenticated servers are omitted, healthy catalogs stay cached", async () => {
  const { save, rpc, gateway, fake } = world()
  save("hang")
  save("ok")
  save("off", { enabled: false })
  const down = save("down"),
    bad = save("bearer", { auth: "bearer", bearer: "private-wrong" })
  const start = Date.now()
  expect((await rpc("tools/list")).result.tools).toHaveLength(2)
  expect(Date.now() - start).toBeLessThan(2000)
  expect(gateway.view(down, owner.user).status).toBe("error")
  expect(gateway.view(bad, owner.user).status).toBe("needs_auth")
  await rpc("tools/list")
  expect(fake.state.sessions).toBe(1)
})
test("self routes and insecure URLs are refused, credentials never migrate to another URL or principal", async () => {
  const { save, registry, gateway, db, config } = world()
  for (const url of [
    local + "/mcp",
    "https://self.example/bot-mcp",
    "http://other.example/mcp",
    "https://a:b@example.org/",
    "https://example.org/?key=abc",
  ])
    expect(() => save("bad", { url })).toThrow()
  expect(() => save("bad_id")).toThrow()
  expect(() =>
    new Gateway(db, { origins: () => [] }).registry.save(config("ok"), owner.user),
  ).toThrow()
  const input = { auth: "bearer", bearer: "private-typed", mode: "per_user" } as const
  const s = save("bearer", input)
  expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
  expect((await gateway.refresh(s, "user@example.org")).status).toBe("needs_auth")
  const other = save("headers", { auth: "headers", headers: { "X-Key": "private-typed" } })
  expect((await gateway.refresh(other, owner.user)).status).toBe("connected")
  expect(JSON.stringify(registry.all())).not.toContain("private-")
  const changed = save("bearer", { auth: "bearer", mode: "per_user", url: "https://other.example" })
  expect(gateway.view(changed, owner.user).secretSet).toBe(false)
})
test("listener roles and bot token precedence", () => {
  const { db } = world(),
    tokens = new BotToolTokens(db),
    token = tokens.keep("j")
  const who = (
    role: "access" | "local" | "bots",
    headers: HeadersInit = {},
    email = "ADMIN@example.org",
  ) =>
    gatewayCaller(
      new Request(local, { headers }),
      role,
      { email, commonName: "" },
      ["admin@example.org"],
      (t) => tokens.botOf(t),
    )
  const bot = { authorization: `Bearer ${token}`, "X-Lasso-Terminal": "t4" }
  expect(who("local")).toEqual(owner)
  expect(who("local", { "X-Lasso-Terminal": "h/t7" })?.principal).toBe("agent:h/t7")
  expect(who("local", bot)?.principal).toBe("bot:j")
  expect(who("bots", bot)?.principal).toBe("bot:j")
  expect(who("access", bot)).toBeUndefined()
  expect(who("access")).toEqual({ user: "admin@example.org" })
  expect(who("access", {}, "other")).toBeUndefined()
  expect(who("bots")).toBeUndefined()
  expect(who("local", { authorization: "Bearer lbt_bad" })).toBeUndefined()
})
test("gateway actions over /api and lasso's own MCP redact credentials, refuse non-admins and preserve unrelated tools", async () => {
  const { gateway, request, config } = world(),
    actions = gatewayActions(gateway)
  const put = (caller: Caller, body: unknown) =>
    gatewayContext.run(caller, async () => {
      const url = new URL(local + "/api/gateway/servers/bearer")
      return serveAction(
        new Request(url, { method: "PUT", body: JSON.stringify(body) }),
        url,
        ["gateway", "servers", "bearer"],
        actions,
      )
    })
  const input = config("bearer", { auth: "bearer", bearer: "private-typed" })
  expect((await put({ ...owner, principal: "bot:bee" }, input))?.status).toBe(403)
  expect(
    await (await put(owner, { ...input, bearer: { bad: "private-typed" } }))?.text(),
  ).not.toContain("private-")
  const view = await (await put(owner, input))?.json()
  expect(view.server.secretSet).toBe(true)
  expect(JSON.stringify(view)).not.toContain("private-")
  const call = (method: string, params: Fields = {}) =>
    gatewayContext.run(owner, async () =>
      (
        await serveMcp(request(method, params, "/mcp"), [
          ...actionTools(actions),
          { name: "own", description: "other", inputSchema: {}, run: async () => "original" },
        ])
      ).json(),
    )
  expect((await call("tools/call", { name: "own" })).result.content[0].text).toBe("original")
  expect((await call("tools/list")).result.tools).toHaveLength(10)
  expect(JSON.stringify(await call("tools/call", { name: "list_gateway_servers" }))).not.toContain(
    "private-",
  )
})
for (const manual of [false, true])
  test(`OAuth ${manual ? "manual" : "DCR"}, PKCE, callback state, concurrent refresh and needs-auth`, async () => {
    const { gateway, fake, save, registry } = world()
    fake.state.expire = !manual
    const s = save("oauth", {
      auth: "oauth",
      mode: "per_user",
      scopes: ["read"],
      ...(manual ? { clientId: "manual", clientSecret: "private-manual" } : {}),
    })
    const user = "a@example.org"
    const start = async () => {
      const { authorizationUrl } = await gateway.credentials.start(s, user)
      expect(authorizationUrl).not.toContain("private-")
      const query = new URL(authorizationUrl).searchParams
      expect(query.get("redirect_uri")).toBe(local + "/gw/oauth/callback")
      expect(query.get("resource")).toBe(fake.url + "/oauth")
      expect(query.get("code_challenge_method")).toBe("S256")
      fake.state.challenge = query.get("code_challenge") ?? ""
      return query.get("state")
    }
    const callback = (state: string | null, email = user) =>
      gatewayRoute(new Request(`${local}/gw/oauth/callback?code=good&state=${state}`), gateway, {
        user: email,
      })
    expect((await callback("unknown")).status).toBe(400)
    const wrong = await start()
    expect((await callback(wrong, "other@example.org")).status).toBe(400)
    expect((await callback(wrong)).status).toBe(400)
    const state = await start()
    expect((await callback(state)).status).toBe(200)
    expect((await callback(state)).status).toBe(400)
    expect(fake.state.dcr).toBe(manual ? 0 : 2)
    expect(fake.state.metadata).toBe(2)
    expect(gateway.view(s, owner.user).secretSet).toBe(false)
    if (manual) fake.state.reject = true
    expect((await gateway.refresh(s, user)).status).toBe("connected")
    expect(fake.state.refreshes).toBe(1)
    expect(fake.state.resource).toBe(fake.url + "/oauth")
    fake.state.reject = true
    const all = await Promise.all(
      Array.from({ length: 5 }, () => gateway.callTool({ user }, s.id, tool.name, {})),
    )
    expect(all).toEqual(Array(5).fill(output))
    expect(fake.state.refreshes).toBe(2)
    expect(JSON.stringify(gateway.view(s, user))).not.toContain("private-")
    fake.state.reject = true
    fake.state.fail = true
    expect((await gateway.refresh(s, user)).status).toBe("needs_auth")
    expect(gateway.view(s, user).secretSet).toBe(false)
    const cancelled = await start()
    registry.disconnect(s, user)
    expect((await callback(cancelled)).status).toBe(400)
  })

test("a legacy SSE tool call forwards matching progress before the final result", async () => {
  const { request, gateway, save } = world()
  save("sse")
  const response = await gatewayRoute(
    request("tools/call", { name: tool.name, _meta: { progressToken: 7 } }, "/gw/s/sse/mcp", {
      accept: "application/json, text/event-stream",
    }),
    gateway,
    owner,
  )
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const events = (await response.text())
    .trim()
    .split("\n\n")
    .map((line) => JSON.parse(line.slice(6)))
  expect(events[0].method).toBe("notifications/progress")
  expect(events[1].result).toEqual(output)
})

test("header references resolve at use and server deletion clears grants and credentials", async () => {
  const { save, gateway, registry, db } = world()
  const s = save("headers", {
    auth: "headers",
    headers: { "X-Key": "env:LASSO_TEST_GATEWAY_ROTATION" },
  })
  registry.set({ principal: "agents", kind: "server", target: s.id, tools: null })
  try {
    process.env.LASSO_TEST_GATEWAY_ROTATION = "private-old"
    expect((await gateway.refresh(s, owner.user)).status).toBe("needs_auth")
    process.env.LASSO_TEST_GATEWAY_ROTATION = "private-typed"
    expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
    expect(JSON.stringify(gateway.view(s, owner.user))).not.toContain("LASSO_TEST_GATEWAY_ROTATION")
    registry.remove(s.id)
    expect(registry.grants()).toEqual([])
    expect(db.query("SELECT name FROM secrets WHERE name GLOB 'gateway:*'").all()).toEqual([])
  } finally {
    delete process.env.LASSO_TEST_GATEWAY_ROTATION
  }
})

test("one person's OAuth callback and disconnect leave another pending connection intact", async () => {
  const { fake, save, gateway, registry } = world()
  const s = save("oauth", { auth: "oauth", mode: "per_user" })
  const alice = "first@example.org",
    bob = "second@example.org"
  const connections = await Promise.all(
    [alice, bob].map(
      async (user) =>
        new URL((await gateway.credentials.start(s, user)).authorizationUrl).searchParams,
    ),
  )
  async function complete(index: number, user: string) {
    const query = connections[index]!
    fake.state.challenge = query.get("code_challenge") ?? ""
    return gateway.credentials.callback(
      new URLSearchParams({ code: "good", state: query.get("state") ?? "" }),
      user,
    )
  }
  expect(await complete(0, alice)).toBe(true)
  registry.disconnect(s, alice)
  expect(await complete(1, bob)).toBe(true)
  expect(gateway.view(s, alice).secretSet).toBe(false)
  expect(gateway.view(s, bob).secretSet).toBe(true)
})
