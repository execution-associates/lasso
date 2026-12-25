import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gateAccess, Health } from "../src/healthz.ts"
import { checkClientMetadata } from "../src/gateway/metadata.ts"
import { boundedBody } from "../src/gateway/protocol.ts"
import { handoff } from "../src/gateway-handoff.ts"
import { sandbox } from "../src/gateway/codemode.ts"
import { afterEach, expect, spyOn, test } from "bun:test"
import { type GatewayInput, mcpHeaders } from "@throne/protocol"
import { actionTools, serveAction } from "../src/actions.ts"
import { BotToolTokens } from "../src/bot-tools.ts"
import { gatewayActions, gatewayInstructions } from "../src/gateway/actions.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import { gatewayCaller, gatewayContext, gatewayRoute } from "../src/gateway/http.ts"
import { type Fields, modern, modernParams, prefix } from "../src/gateway/protocol.ts"
import { keyOf, owner, type Caller } from "../src/gateway/registry.ts"
import { readSecret, writeSecret } from "../src/secrets.ts"
import { serveMcp } from "../src/mcp.ts"
import { memoryStore } from "../src/store.ts"
import { output, tool, upstream, uri as fixtureUri } from "./gateway-fixture.ts"

const clean: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of clean.splice(0)) await fn()
})
const local = "http://127.0.0.1:8290"
const completeOutput = { resultType: "complete", ...output }
async function world(codeTimeoutMs = 60000) {
  const db = await memoryStore(),
    fake = upstream()
  clean.push(async () => {
    void fake.stop()
    await db.close()
  })
  const gateway = await Gateway.open(db, {
    allowLocalHttp: true,
    origins: () => [local, "https://self.example"],
    syncMs: 500,
    codeTimeoutMs,
    stateDir: temporary(),
    home: "/state/signed-in",
  })
  const registry = gateway.registry
  // Bots start restricted here, so each test says what one is given.
  await registry.saveSettings({ botsDefault: "custom" })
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
  const request = (method: string, params: Fields = {}, path = "/gw/mcp") =>
    new Request(local + path, {
      method: "POST",
      headers: mcpHeaders(method, params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: modernParams(params) }),
    })
  const rpc = async (
    method: string,
    params: Fields = {},
    path = "/gw/mcp",
    caller: Caller = owner,
  ) => (await gatewayRoute(request(method, params, path), gateway, caller)).json()
  return {
    db,
    fake,
    gateway,
    registry,
    config,
    save,
    rpc,
    request,
  }
}
test("transparent JSON and SSE preserve the catalog and tool output, including pagination and session recovery", async () => {
  const { rpc, save, fake } = await world()
  for (const id of ["json", "sse"]) {
    await save(id)
    const path = `/gw/s/${id}/mcp`
    expect((await rpc("server/discover", {}, path)).result).toMatchObject({
      supportedVersions: [modern],
      _meta: { [prefix + "serverInfo"]: { name: "original" } },
      instructions: "Keep the original names",
    })
    expect((await rpc("tools/list", {}, path)).result.tools).toEqual([
      tool,
      { ...tool, name: "write" },
    ])
    fake.state.lost = true
    expect((await rpc("tools/call", { name: tool.name }, path)).result).toEqual(completeOutput)
    expect((await rpc("resources/list", {}, path)).result.resources[0].uri).toBe(fixtureUri)
    expect((await rpc("prompts/list", {}, path)).result.prompts[0].name).toBe("draft_it")
  }
  expect(fake.state.calls).toBe(2)
  expect(fake.state.sessions).toBe(4)
  expect(fake.state.pongs).toBeGreaterThan(0)
  expect(fake.state.deletes).toBeGreaterThan(0)
})
test("aggregate namespaces tools and prompts and round trips opaque URIs and templates", async () => {
  const { rpc, save } = await world()
  await save("ok")
  await save("modern")
  expect((await rpc("tools/list")).result.tools.map((t: Fields) => t.name)).toEqual([
    "modern_look_up",
    "modern_write",
    "ok_look_up",
    "ok_write",
  ])
  expect((await rpc("server/discover")).result.instructions).toContain(
    "modern (modern)\nKeep the original names",
  )
  expect((await rpc("tools/call", { name: "modern_look_up" })).result).toEqual(completeOutput)
  expect((await rpc("prompts/list")).result.prompts[0].name).toBe("modern_draft_it")
  expect((await rpc("prompts/get", { name: "modern_draft_it" })).result.description).toBe(
    "draft_it",
  )
  expect((await rpc("resources/templates/list")).result.resourceTemplates[0].uriTemplate).toBe(
    "throne-gw://modern/file:///docs/{path}",
  )
  const wrapped = (await rpc("resources/list")).result.resources[0].uri
  expect(wrapped).toBe(`throne-gw://modern/${fixtureUri}`)
  expect((await rpc("resources/read", { uri: wrapped })).result.contents[0].uri).toBe(wrapped)
})
test("only modern requests reach discovery and dispatch", async () => {
  const { rpc, request, save, gateway, fake } = await world()
  await save("modern")
  for (const method of ["initialize", "tools/list", "notifications/initialized"]) {
    const response = await gatewayRoute(
      new Request(local + "/gw/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: method === "notifications/initialized" ? undefined : 1,
          method,
          params: { protocolVersion: "2025-11-25" },
        }),
      }),
      gateway,
      owner,
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatchObject({
      code: -32022,
      data: { supported: [modern], requested: "2025-11-25" },
    })
  }
  expect((await rpc("initialize")).error.code).toBe(-32601)
  const bare = new Request(local + "/gw/mcp", {
    method: "POST",
    headers: mcpHeaders("tools/list", {}),
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  })
  expect((await gatewayRoute(bare, gateway, owner)).status).toBe(400)
  const jsonOnly = request("tools/list")
  jsonOnly.headers.set("Accept", "application/json")
  expect((await gatewayRoute(jsonOnly, gateway, owner)).status).toBe(406)
  const plain = request("tools/list")
  plain.headers.set("Content-Type", "text/plain")
  expect((await gatewayRoute(plain, gateway, owner)).status).toBe(415)
  const mismatch = request("tools/list")
  mismatch.headers.set("Mcp-Method", "tools/call")
  const response = await gatewayRoute(mismatch, gateway, owner)
  expect(response.status).toBe(400)
  expect((await response.json()).error.code).toBe(-32020)
  expect(fake.state.requests).toBe(0)
  const { result } = await rpc("server/discover")
  expect(result.resultType).toBe("complete")
  expect(result.supportedVersions).toEqual([modern])
})
test("bot and agent grants filter discovery and calls, with explicit grants overriding agent defaults", async () => {
  const { rpc, save, gateway, registry, request, fake } = await world()
  await registry.saveSettings({ agentsDefault: "custom" })
  await save("one")
  await save("two")
  const bot = { ...owner, principal: "bot:j" },
    agent = { ...owner, principal: "agent:h/t2" }
  const path = "/gw/s/one/mcp"
  expect((await gatewayRoute(request("tools/list", {}, path), gateway, bot)).status).toBe(404)
  await registry.set({ principal: "agents", kind: "server", target: "one", tools: null })
  expect((await rpc("tools/list", {}, "/gw/mcp", bot)).result.tools).toEqual([])
  expect((await rpc("tools/list", {}, path, agent)).result.tools).toHaveLength(2)
  await registry.set({ principal: agent.principal, kind: "server", target: "two", tools: [] })
  expect((await rpc("tools/list", {}, "/gw/mcp", agent)).result.tools).toEqual([])
  const grant = await registry.set({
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
  await registry.revoke(grant)
  expect((await rpc("tools/list", {}, "/gw/mcp", bot)).result.tools).toEqual([])
})
test("slow, failed, disabled and unauthenticated servers are omitted, healthy catalogs stay cached", async () => {
  const { save, rpc, gateway, fake } = await world()
  await save("hang")
  await save("ok")
  await save("off", { enabled: false })
  const down = await save("down"),
    bad = await save("bearer", { auth: "bearer", bearer: "private-wrong" })
  const start = Date.now()
  expect((await rpc("tools/list")).result.tools).toHaveLength(2)
  expect(Date.now() - start).toBeLessThan(2000)
  expect(gateway.view(down, owner.user).status).toBe("error")
  expect(gateway.view(bad, owner.user).status).toBe("needs_auth")
  await rpc("tools/list")
  expect(fake.state.sessions).toBe(1)
})
test("self routes and insecure URLs are refused, credentials never migrate to another URL or principal", async () => {
  const { save, registry, gateway, db, config } = await world()
  for (const url of [
    local + "/mcp",
    "https://localhost:8290/gw/mcp",
    "https://self.example.:9999/",
    "https://self.example/bot-mcp",
    "http://other.example/mcp",
    "https://a:b@example.org/",
    "https://example.org/?key=abc",
  ])
    await expect(save("bad", { url })).rejects.toThrow()
  for (const id of ["bad_id", "skills", "_local"]) await expect(save(id)).rejects.toThrow()
  await expect(
    (await Gateway.open(db, { origins: () => [] })).registry.save(config("ok"), owner.user),
  ).rejects.toThrow()
  const input = { auth: "bearer", bearer: "private-typed", mode: "per_user" } as const
  const s = await save("bearer", input)
  expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
  expect((await gateway.refresh(s, "user@example.org")).status).toBe("needs_auth")
  const other = await save("headers", { auth: "headers", headers: { "X-Key": "private-typed" } })
  expect((await gateway.refresh(other, owner.user)).status).toBe("connected")
  expect(JSON.stringify(registry.all())).not.toContain("private-")
  const changed = await save("bearer", {
    auth: "bearer",
    mode: "per_user",
    url: "https://other.example",
  })
  expect(gateway.view(changed, owner.user).secretSet).toBe(false)
})
test("listener roles and bot token precedence", async () => {
  const { db } = await world()
  const tokens = new BotToolTokens(db)
  const token = await tokens.keep("j")
  // The listener reads a bot's token from the database before it decides (main.ts).
  const named = await tokens.botOf(token)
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
      (t) => (t === token ? named : undefined),
    )
  const bot = { authorization: `Bearer ${token}`, "X-Throne-Terminal": "t4" }
  expect(who("local")).toEqual(owner)
  expect(who("access", { "X-Throne-Client": "Duet" })).toEqual({
    ...owner,
    access: true,
    email: "admin@example.org",
    client: "Duet",
  })
  expect(who("local", { ...bot, "X-Throne-Client": "Duet" })).toEqual({
    ...owner,
    principal: "bot:j",
    credential: await tokens.generation("j"),
  })
  expect(who("local", { "X-Throne-Terminal": "h/t7" })?.principal).toBe("agent:h/t7")
  expect(who("local", bot)?.principal).toBe("bot:j")
  expect(who("bots", bot)?.principal).toBe("bot:j")
  expect(who("access", bot)).toBeUndefined()
  expect(who("access")).toEqual({ ...owner, access: true, email: "admin@example.org" })
  expect(who("access", {}, "other")).toBeUndefined()
  expect(who("bots")).toBeUndefined()
  expect(who("local", { authorization: "Bearer lbt_bad" })).toBeUndefined()
})
test("gateway actions over /api and throne's own MCP redact credentials, refuse non-admins and preserve unrelated tools", async () => {
  const { gateway, request, config } = await world(),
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
  const access = gatewayCaller(
    new Request(local),
    "access",
    { email: "admin@example.org", commonName: "" },
    ["admin@example.org"],
    () => undefined,
  )!
  for (const extra of [
    { auth: "bearer", bearer: "env:TEST" },
    { auth: "headers", headers: { "X-Api-Key": "op://fixture/key" } },
    { auth: "oauth", clientId: "id", clientSecret: "env:TEST" },
  ]) {
    const refusal = await put(access, config("bearer", extra as Partial<GatewayInput>))
    expect(refusal?.status).toBe(403)
    expect(await refusal?.text()).toContain("local listener")
  }
  const view = await (await put(access, { ...input, mode: "per_user" }))?.json()
  expect(
    await gateway.callTool({ ...owner, principal: "agent:t7" }, "bearer", tool.name, {}),
  ).toEqual(output)
  expect(view.server.secretSet).toBe(true)
  expect(JSON.stringify(view)).not.toContain("private-")
  const call = (method: string, params: Fields = {}) =>
    gatewayContext.run(owner, async () =>
      (
        await serveMcp(request(method, params, "/mcp"), [
          ...actionTools(actions),
          {
            name: "own",
            description: "other",
            inputSchema: { type: "object" },
            run: async () => "original",
          },
        ])
      ).json(),
    )
  expect((await call("tools/call", { name: "own" })).result.content[0].text).toBe("original")
  expect((await call("tools/list")).result.tools).toHaveLength(23)
  expect(JSON.stringify(await call("tools/call", { name: "list_gateway_servers" }))).not.toContain(
    "private-",
  )
})
test("the admin reaches an upstream's tools, resources and prompts through throne's own actions", async () => {
  const { gateway, save, request, fake } = await world()
  await save("docs")
  await save("off", { enabled: false })
  const actions = gatewayActions(gateway)
  const answer = (name: string, args: Fields, caller: Caller = owner) =>
    gatewayContext.run(caller, async () => {
      const body = await (
        await serveMcp(
          request("tools/call", { name, arguments: args }, "/mcp"),
          actionTools(actions),
        )
      ).json()
      return body.result
    })
  const call = async (name: string, args: Fields, caller: Caller = owner) => {
    const result = await answer(name, args, caller)
    return { isError: result.isError === true, value: result.content[0].text as string }
  }
  const json = async (name: string, args: Fields) => {
    const { isError, value } = await call(name, args)
    expect(isError).toBe(false)
    return JSON.parse(value)
  }
  // The model learns each enabled server's name from /mcp's instructions, so it never needs telling.
  await save("keyed", { auth: "bearer" })
  const discover = (caller: Caller) =>
    gatewayContext.run(caller, async () => {
      const body = await (
        await serveMcp(request("server/discover", {}, "/mcp"), actionTools(actions), () =>
          gatewayInstructions(gateway),
        )
      ).json()
      return body.result.instructions as string
    })
  const instructions = await discover(owner)
  expect(instructions).toContain("\n- keyed (demo) [needs its credential in throne's Settings]")
  // An agent on the local /mcp is told none of them.
  expect(await discover({ ...owner, principal: "agent:t7" })).not.toContain("docs")
  expect(instructions).toStartWith("Throne runs coding agents")
  expect(instructions).toContain("call_gateway_tool")
  expect(instructions).toContain("\n- docs (demo)")
  expect(instructions).not.toContain("- off")
  const listed = await json("list_gateway_tools", { id: "docs" })
  expect(listed.tools).toEqual([tool, { ...tool, name: "write" }])
  expect(listed.prompts[0].name).toBe("draft_it")
  expect(listed.resources[0].uri).toBe(fixtureUri)
  expect(listed.resourceTemplates[0].name).toBe("docs")
  // The upstream's answer is passed on whole over MCP, and its own error stays one.
  expect(
    await answer("call_gateway_tool", { id: "docs", tool: tool.name, arguments: { query: "x" } }),
  ).toMatchObject({ ...output, resultType: "complete" })
  fake.state.toolError = true
  expect(await answer("call_gateway_tool", { id: "docs", tool: tool.name })).toMatchObject({
    isError: true,
    content: [{ type: "text", text: "Record not found" }],
  })
  fake.state.toolError = false
  fake.state.failCall = 500
  expect(await call("call_gateway_tool", { id: "docs", tool: tool.name })).toEqual({
    isError: true,
    value: "Upstream unavailable",
  })
  fake.state.failCall = 0
  expect(fake.state.calls).toBe(3)
  expect(await json("read_gateway_resource", { id: "docs", uri: fixtureUri })).toEqual({
    contents: [{ uri: fixtureUri, text: "test" }],
  })
  expect(
    await json("get_gateway_prompt", { id: "docs", prompt: "draft_it", arguments: { a: "b" } }),
  ).toEqual({ messages: [], description: "draft_it" })
  // A disabled upstream and a caller who is not the administrator are refused here;
  // an unknown tool is the upstream's to refuse.
  expect((await call("call_gateway_tool", { id: "off", tool: tool.name })).isError).toBe(true)
  expect((await call("list_gateway_tools", { id: "off" })).isError).toBe(true)
  expect((await call("call_gateway_tool", { id: "docs", tool: "nope" })).isError).toBe(true)
  const agent = await call(
    "call_gateway_tool",
    { id: "docs", tool: tool.name },
    { ...owner, principal: "agent:t7" },
  )
  expect(agent).toEqual({ isError: true, value: "Gateway administrator required" })
  expect(fake.state.calls).toBe(4)
  // The same action over /api, with its path parameters.
  const url = new URL(local + "/api/gateway/servers/docs/tools/look_up")
  const response = await gatewayContext.run(owner, () =>
    serveAction(
      new Request(url, { method: "POST", body: JSON.stringify({ arguments: {} }) }),
      url,
      ["gateway", "servers", "docs", "tools", "look_up"],
      actions,
    ),
  )
  expect(await response?.json()).toEqual(output)
})
for (const manual of [false, true])
  test(`OAuth ${manual ? "manual" : "DCR"}, PKCE, callback state, concurrent refresh and needs-auth`, async () => {
    const { gateway, fake, save, registry, db } = await world()
    let clock = Date.now()
    registry.options.now = () => clock
    fake.state.expire = !manual
    const s = await save("oauth", {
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
    expect(fake.state.dcr).toBe(manual ? 0 : 1)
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
    fake.state.transient = true
    expect((await gateway.refresh(s, user)).status).toBe("error")
    expect(gateway.view(s, user).secretSet).toBe(true)
    fake.state.transient = false
    expect((await gateway.refresh(s, user)).status).toBe("connected")
    fake.state.reject = true
    fake.state.fail = true
    // A refusal is retried before the sign-in ends, and ending it keeps the credential.
    const key = keyOf(s, user)
    const tries = fake.state.refreshes
    const refused = await gateway.refresh(s, user)
    expect(refused.status).toBe("error")
    expect(refused.message).toContain("Sign-in server refused a refresh, retrying at")
    // Inside the wait a call does not ask the server again.
    await gateway.callTool({ user }, s.id, tool.name, {}).catch(() => {})
    expect(fake.state.refreshes).toBe(tries + 1)
    clock += 6000
    await gateway.callTool({ user }, s.id, tool.name, {}).catch(() => {})
    expect(fake.state.refreshes).toBe(tries + 2)
    clock += 12000
    await gateway.callTool({ user }, s.id, tool.name, {}).catch(() => {})
    expect(fake.state.refreshes).toBe(tries + 3)
    const ended = gateway.view(s, user)
    expect(ended.status).toBe("needs_auth")
    expect(ended.message).toContain("invalid_grant")
    expect(ended.secretSet).toBe(true)
    expect(JSON.parse((await readSecret(db, key))!).ended).toBe(ended.message)
    // An ended sign-in is not refreshed again, even by a new throne on the same database.
    registry.invalidate(s.id)
    clock += 60000
    await gateway.callTool({ user }, s.id, tool.name, {}).catch(() => {})
    expect(fake.state.refreshes).toBe(tries + 3)
    expect(gateway.view(s, user).message).toContain("invalid_grant")
    // Refresh in Settings retries it.
    fake.state.fail = false
    expect((await gateway.refresh(s, user)).status).toBe("connected")
    expect(gateway.view(s, user).message).toBe("connected")
    expect(JSON.parse((await readSecret(db, key))!).ended).toBeUndefined()
    const cancelled = await start()
    await registry.disconnect(s, user)
    expect((await callback(cancelled)).status).toBe(400)
  })

test("parameter mirror errors precede progress stream admission", async () => {
  const { request, gateway, fake, save } = await world()
  const query = { type: "string", "x-mcp-header": "Query" }
  fake.state.tool = { ...tool, inputSchema: { type: "object", properties: { query } } }
  await save("sse")
  const call = request("tools/call", {
    name: "sse_look_up",
    arguments: { query: "hello" },
    _meta: { progressToken: 7 },
  })
  const response = await gatewayRoute(call, gateway, owner)
  expect(response.status).toBe(400)
  expect((await response.json()).error.code).toBe(-32020)
  expect(fake.state.calls).toBe(0)
})

test("a modern tool call streams matching legacy upstream progress before its result", async () => {
  const { request, gateway, save } = await world()
  await save("sse")
  const response = await gatewayRoute(
    request("tools/call", { name: tool.name, _meta: { progressToken: 7 } }, "/gw/s/sse/mcp"),
    gateway,
    owner,
  )
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const events = (await response.text())
    .trim()
    .split("\n\n")
    .map((line) => JSON.parse(line.slice(6)))
  expect(events[0].method).toBe("notifications/progress")
  expect(events[1].result).toEqual(completeOutput)
})

test("header references resolve at use and server deletion clears grants and credentials", async () => {
  const { save, gateway, registry, db } = await world()
  const s = await save("headers", {
    auth: "headers",
    headers: { "X-Key": "env:THRONE_TEST_GATEWAY_ROTATION" },
  })
  await registry.set({ principal: "agents", kind: "server", target: s.id, tools: null })
  try {
    process.env.THRONE_TEST_GATEWAY_ROTATION = "private-old"
    expect((await gateway.refresh(s, owner.user)).status).toBe("needs_auth")
    process.env.THRONE_TEST_GATEWAY_ROTATION = "private-typed"
    expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
    expect(JSON.stringify(gateway.view(s, owner.user))).not.toContain(
      "THRONE_TEST_GATEWAY_ROTATION",
    )
    process.env.THRONE_TEST_GATEWAY_ROTATION = "private-replaced"
    expect(await gateway.callTool(owner, s.id, "look_up", {})).toEqual(output)
    const changed = await save("headers", { auth: "headers" })
    expect((await gateway.refresh(changed, owner.user)).status).toBe("needs_auth")
    await registry.remove(s.id)
    expect(registry.grants()).toEqual([])
    expect(await db.all("SELECT name FROM secrets WHERE name LIKE 'gateway:%'")).toEqual([])
  } finally {
    delete process.env.THRONE_TEST_GATEWAY_ROTATION
  }
})

test("one person's OAuth callback and disconnect leave another pending connection intact", async () => {
  const { fake, save, gateway, registry } = await world()
  const s = await save("oauth", { auth: "oauth", mode: "per_user" })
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
  await registry.disconnect(s, alice)
  expect(await complete(1, bob)).toBe(true)
  expect(gateway.view(s, alice).secretSet).toBe(false)
  expect(gateway.view(s, bob).secretSet).toBe(true)
})

test("a pending OAuth sign-in outlives a restart and the old five minutes, and a failed callback says why", async () => {
  const { fake, save, gateway, db } = await world()
  const s = await save("oauth", { auth: "oauth", mode: "shared" })
  const begin = async () => {
    const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
      .searchParams
    fake.state.challenge = query.get("code_challenge") ?? ""
    return query.get("state") ?? ""
  }
  const page = async (target: Gateway, query: Record<string, string>) => {
    const response = await gatewayRoute(
      new Request(`${local}/gw/oauth/callback?${new URLSearchParams(query)}`),
      target,
      owner,
    )
    return { status: response.status, text: await response.text() }
  }
  // A bad code: the page names the refusal and quotes nothing the server sent back.
  const refused = await page(gateway, { state: await begin(), code: "bad" })
  expect(refused.status).toBe(400)
  expect(refused.text).toContain("refused the authorization code (server_error)")
  expect(refused.text).not.toContain("private-")
  expect((await page(gateway, { state: "unknown", code: "good" })).text).toContain(
    "unknown, was already used",
  )
  const denied = await page(gateway, {
    state: await begin(),
    error: "access_denied",
    error_description: "The user denied the request",
  })
  expect(denied.text).toContain("did not approve the connection (access_denied: The user denied")
  // A change to the server in Throne cancels a sign-in that began before it.
  const before = await begin()
  await save("oauth", { auth: "oauth", mode: "shared", scopes: ["read"] })
  expect((await page(gateway, { state: before, code: "good" })).text).toContain(
    "unknown, was already used, or was cancelled",
  )
  // Approved an hour later, by a throne that restarted in between.
  const state = await begin()
  const restarted = await Gateway.open(db, {
    allowLocalHttp: true,
    origins: () => [local, "https://self.example"],
    syncMs: 500,
    codeTimeoutMs: 60000,
    stateDir: temporary(),
    home: "/state/signed-in",
  })
  const now = Date.now()
  const later = spyOn(Date, "now").mockImplementation(() => now + 60 * 60 * 1000)
  try {
    expect(await page(restarted, { state, code: "good" })).toEqual({
      status: 200,
      text: "Connected. You can close this window.",
    })
    expect((await page(restarted, { state, code: "good" })).text).toContain("already used")
    // A day later the link has expired, and the page says so.
    const stale = await begin()
    later.mockImplementation(() => now + 26 * 60 * 60 * 1000)
    expect((await page(restarted, { state: stale, code: "good" })).text).toContain("expired")
  } finally {
    later.mockRestore()
  }
  expect(restarted.view(s, owner.user).secretSet).toBe(true)
})

test("an administrator finishes a sign-in with complete_gateway_server", async () => {
  const { fake, save, gateway, request } = await world()
  const s = await save("oauth", { auth: "oauth", mode: "shared" })
  await save("other", { auth: "oauth" })
  const actions = gatewayActions(gateway)
  const begin = async (user = owner.user) => {
    const query = new URL((await gateway.credentials.start(s, user)).authorizationUrl).searchParams
    fake.state.challenge = query.get("code_challenge") ?? ""
    return query.get("state") ?? ""
  }
  // Over throne's own /mcp, the caller read from the request's headers as the listener does.
  const finish = async (args: Fields, headers: HeadersInit = {}) => {
    const call = request("tools/call", { name: "complete_gateway_server", arguments: args }, "/mcp")
    for (const [name, value] of new Headers(headers)) call.headers.set(name, value)
    const caller = gatewayCaller(call, "local", undefined, [], () => "bee")
    return gatewayContext.run(caller, async () => {
      const body = await (await serveMcp(call, actionTools(actions))).json()
      return body.result.content[0].text as string
    })
  }
  const callbackUrl = (state: string) => `${local}/gw/oauth/callback?code=good&state=${state}`
  const state = await begin()
  for (const headers of [{ authorization: "Bearer lbt_bee" }, { "x-throne-terminal": "t7" }])
    expect(await finish({ id: "oauth", code: "good", state }, headers)).toBe(
      "Gateway administrator required",
    )
  expect(await finish({ id: "oauth", code: { private: 1 }, state })).toBe(
    "invalid sign-in callback arguments",
  )
  // Neither an incomplete call nor a misnamed field uses the sign-in up.
  for (const args of [{ state }, { authorization_code: "good", state }])
    expect(await finish({ id: "oauth", ...args })).toMatch(/redirect URL|invalid sign-in/)
  // Naming the wrong server leaves the sign-in waiting.
  expect(await finish({ id: "other", code: "good", state })).toContain("unknown")
  expect(await finish({ id: "oauth", callbackUrl: callbackUrl(state) })).toContain(
    '"status": "connected"',
  )
  expect(await finish({ id: "oauth", callbackUrl: callbackUrl(state) })).toContain("already used")
  const theirs = await begin("a@example.org")
  expect(await finish({ id: "oauth", code: "good", state: theirs })).toContain(
    "started by another person",
  )
  const stale = await begin()
  const now = Date.now()
  const later = spyOn(Date, "now").mockImplementation(() => now + 25 * 60 * 60 * 1000)
  try {
    expect(await finish({ id: "oauth", code: "good", state: stale })).toContain("expired")
  } finally {
    later.mockRestore()
  }
})

function temporary(parent = tmpdir()) {
  const root = mkdtempSync(join(parent, "gateway-"))
  clean.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function skill(root: string, name: string, declared = name) {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${declared}\ndescription: Example\nmetadata:\n  version: "1"\ncustom: [one, 2]\n---\nHello café\n`,
  )
  return dir
}
const skillsPath = "/gw/skills/mcp",
  extension = "io.modelcontextprotocol/skills",
  complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" }
const bot = { ...owner, principal: "bot:j" },
  agent = { ...owner, principal: "agent:t1" }
test("skills discovery, direct get, byte digests, directories, traversal and grants", async () => {
  const { gateway, registry, rpc, save } = await world()
  const root = (await gateway.skills.list()).roots[0]!,
    dir = skill(root, "demo")
  mkdirSync(join(dir, "refs", "empty"), { recursive: true })
  writeFileSync(join(dir, "refs", "a b.txt"), "héllo\r\n")
  await gateway.skills.setRoots([root])
  await save("ok")
  const capabilities = { resources: {}, extensions: { [extension]: { directoryRead: true } } }
  expect((await rpc("server/discover", {}, skillsPath)).result.capabilities).toEqual(capabilities)
  expect((await rpc("tools/call", { name: "ok_look_up" }, skillsPath)).error.code).toBe(-32601)
  const uri = "skill://demo/SKILL.md"
  const got = (await rpc("skills/get", { uri }, skillsPath)).result
  expect(got).toEqual({
    ...complete,
    skill: {
      uri,
      frontmatter: {
        name: "demo",
        description: "Example",
        metadata: { version: "1" },
        custom: ["one", 2],
      },
      resources: expect.any(Array),
    },
  })
  expect(got.skill.resources).toHaveLength(2)
  expect((await rpc("skills/list")).result).toEqual({ ...complete, skills: [got.skill] })
  for (const file of got.skill.resources) {
    const result = (await rpc("resources/read", { uri: file.uri }, skillsPath)).result
    const content = result.contents[0]
    expect(result).toEqual({
      ...complete,
      contents: [
        {
          uri: file.uri,
          mimeType: file.uri === uri ? "text/markdown" : "text/plain",
          text: expect.any(String),
        },
      ],
    })
    expect(file).toEqual({
      uri: content.uri,
      size: Buffer.byteLength(content.text),
      digest: "sha256:" + createHash("sha256").update(content.text).digest("hex"),
    })
  }
  const rootDir = (await rpc("resources/directory/read", { uri: "skill://demo" })).result
  expect(rootDir.resources).toHaveLength(2)
  expect(rootDir.resources).toContainEqual({
    name: "refs",
    uri: "skill://demo/refs",
    mimeType: "inode/directory",
  })
  expect(
    (await rpc("resources/directory/read", { uri: "skill://demo/refs/empty" })).result,
  ).toEqual({ ...complete, resources: [] })
  for (const path of [
    "skill://demo/",
    "skill://demo/%2e%2e/passwd",
    "skill://demo/../passwd",
    "skill://other/SKILL.md",
    "skill://demo/refs%2Fa%20b.txt",
  ])
    for (const method of ["skills/get", "resources/read", "resources/directory/read"])
      expect((await rpc(method, { uri: path })).error.code).toBe(-32602)
  expect((await rpc("skills/list", {}, skillsPath, bot)).result.skills).toEqual([])
  await registry.set({ principal: "agents", kind: "skill", target: "demo", tools: null })
  expect(gateway.skills.granted(agent.principal)).toEqual([
    { name: "demo", description: "Example", dir },
  ])
  await registry.set({ principal: agent.principal, kind: "server", target: "ok", tools: null })
  expect((await rpc("skills/get", { uri }, skillsPath, agent)).error.code).toBe(-32602)
  expect((await rpc("resources/read", { uri }, skillsPath, bot)).error.code).toBe(-32602)
  const grant = await registry.set({
    principal: bot.principal,
    kind: "skill",
    target: "demo",
    tools: null,
  })
  expect((await rpc("skills/get", { uri }, skillsPath, bot)).result).toEqual(got)
  await registry.revoke(grant)
  expect(gateway.skills.granted(bot.principal)).toEqual([])
})
test("local skill pages are atomic, Claude compatibility problems stay visible and links are refused", async () => {
  const { gateway, rpc } = await world(),
    root = temporary(),
    other = temporary()
  for (let n = 0; n < 101; n++) skill(root, `example-${n}`)
  skill(other, "example-0")
  skill(other, "mismatch", "other")
  skill(other, "bad--name")
  symlinkSync(root, join(skill(other, "linked"), "link"))
  writeFileSync(join(skill(other, "binary"), "blob"), Buffer.from([0, 255]))
  writeFileSync(join(skill(other, "large"), "text"), "a".repeat(100001))
  const total = skill(other, "total")
  for (let i = 0; i < 4; i++) writeFileSync(join(total, String(i)), "x".repeat(100000))
  const { skills } = await gateway.skills.setRoots([root, other])
  expect(skills.filter((s) => s.problem)).toHaveLength(8)
  for (const problem of [
    "100 skills",
    "Shadowed",
    "mismatch",
    "Symlinks",
    "text files",
    "100 KB",
    "400 KB",
  ])
    expect(skills.some((s) => s.problem.includes(problem))).toBe(true)
  expect(gateway.skills.granted(undefined)).toHaveLength(100)
  expect(
    (await rpc("resources/read", { uri: "skill://linked/link/example-0/SKILL.md" })).error.code,
  ).toBe(-32602)
  const seen = new Set<string>()
  let cursor
  do {
    const result = (await rpc("skills/list", { cursor }, skillsPath)).result
    for (const item of result.skills) {
      expect(item.resources.some((r: Fields) => r.uri === item.uri)).toBe(true)
      seen.add(item.uri)
    }
    cursor = result.nextCursor
  } while (cursor)
  expect(seen.size).toBe(104)
})
test("skills upstream passes through directly and aggregate rebuilds digests with prefixes", async () => {
  const { gateway: remote } = await world(),
    root = temporary()
  skill(root, "demo")
  await remote.skills.setRoots([root])
  let reads = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const response = await gatewayRoute(req, remote, owner),
        body = await response.json()
      if (body.result?.contents) reads++
      for (const entry of body.result?.skills ?? (body.result?.skill ? [body.result.skill] : []))
        entry.resources[0].digest = "sha256:" + "0".repeat(64)
      return Response.json(body, { status: response.status })
    },
  })
  clean.push(() => void server.stop(true))
  const { rpc, save, registry } = await world()
  await save("source", { url: server.url.origin + skillsPath })
  const direct = "/gw/s/source/mcp",
    original = "skill://demo/SKILL.md",
    uri = "skill://source/demo/SKILL.md"
  expect(
    (await rpc("server/discover", {}, direct)).result.capabilities.extensions[extension]
      .directoryRead,
  ).toBe(true)
  expect((await rpc("skills/list", {}, direct)).result.skills[0].uri).toBe(original)
  expect(
    (await rpc("skills/get", { uri: original }, direct)).result.skill.resources[0].digest,
  ).toBe("sha256:" + "0".repeat(64))
  expect(
    (await rpc("resources/directory/read", { uri: "skill://demo" }, direct)).result.resources[0]
      .uri,
  ).toBe(original)
  const text = (await rpc("resources/read", { uri: original }, direct)).result.contents[0].text
  const entry = (await rpc("skills/get", { uri })).result.skill
  expect(entry.resources).toEqual([
    {
      uri,
      digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
      size: Buffer.byteLength(text),
    },
  ])
  expect((await rpc("skills/list")).result.skills).toEqual([entry])
  const before = reads
  expect((await rpc("skills/list")).result.skills).toEqual([entry])
  expect(reads).toBe(before)
  expect((await rpc("skills/list", {}, "/gw/mcp", bot)).result.skills).toEqual([])
  expect((await rpc("resources/read", { uri })).result.contents[0]).toMatchObject({ uri, text })
  expect(
    (await rpc("resources/directory/read", { uri: "skill://source/demo" })).result.resources[0].uri,
  ).toBe(uri)
  expect((await rpc("skills/list", {}, skillsPath)).result.skills).toEqual([])
  expect((await rpc("skills/get", { uri }, "/gw/mcp", bot)).error.code).toBe(-32602)
  await registry.set({ principal: bot.principal, kind: "server", target: "source", tools: [] })
  expect((await rpc("skills/get", { uri }, "/gw/mcp", bot)).result.skill).toEqual(entry)
})
test("code mode activation and cached details, persisted OAuth origin", async () => {
  const { gateway, db, registry, save, rpc } = await world()
  await save("modern")
  expect(registry.settings()).toEqual({
    agentsDefault: "all",
    botsDefault: "custom",
    codeMode: "opt_in",
    redirectBase: "",
    clientMetadataUrl: "",
    cimd: false,
    callbackUrl: local + "/gw/oauth/callback",
  })
  for (const [codeMode, expected] of [
    ["off", [false, false, false]],
    ["opt_in", [false, true, false]],
    ["default_on", [true, true, false]],
    ["enforced", [true, true, true]],
  ] as const) {
    await registry.saveSettings({ codeMode })
    for (const [i, query] of ["", "?codemode=search_and_execute", "?codemode=off"].entries()) {
      const names = (await rpc("tools/list", {}, "/gw/mcp" + query)).result.tools.map(
        (t: Fields) => t.name,
      )
      expect(names).toEqual(
        expected[i]
          ? ["portal_codemode_search", "portal_codemode_execute"]
          : ["modern_look_up", "modern_write"],
      )
    }
    expect(
      (await rpc("tools/list", {}, "/gw/s/modern/mcp?codemode=search_and_execute")).result.tools[0],
    ).toEqual(tool)
  }
  expect(gateway.detail("modern", owner.user)).toMatchObject({
    instructions: "Keep the original names",
    tools: [
      { name: "look_up", description: tool.description },
      { name: "write", description: tool.description },
    ],
    prompts: [{ name: "draft_it", description: "" }],
  })
  await registry.saveSettings({ redirectBase: "https://example.org/" })
  expect((await Gateway.open(db, { origins: () => [local] })).registry.settings()).toEqual({
    agentsDefault: "all",
    botsDefault: "custom",
    codeMode: "enforced",
    redirectBase: "https://example.org",
    clientMetadataUrl: "",
    cimd: false,
    callbackUrl: "https://example.org/gw/oauth/callback",
  })
  const oauth = await save("oauth", { auth: "oauth" })
  expect(
    new URL((await gateway.credentials.start(oauth, owner.user)).authorizationUrl).searchParams.get(
      "redirect_uri",
    ),
  ).toBe("https://example.org/gw/oauth/callback")
})
test("code search and parallel calls respect grants and contain no host APIs", async () => {
  const { save, rpc, registry, fake } = await world()
  await save("1-demo")
  await registry.set({
    principal: bot.principal,
    kind: "server",
    target: "1-demo",
    tools: ["look_up"],
  })
  const path = "/gw/mcp?codemode=search_and_execute"
  const call = async (kind: string, code: string) => {
    const result = (
      await rpc("tools/call", { name: "portal_codemode_" + kind, arguments: { code } }, path, bot)
    ).result
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
    return result.structuredContent
  }
  const found = await call(
    "search",
    'async () => [codemode.tools(),codemode.search("record"),codemode.describe("_1_demo_look_up")]',
  )
  expect(found.result[0]).toEqual([
    {
      name: "_1_demo_look_up",
      server: "1-demo",
      originalName: "look_up",
      description: tool.description,
      inputSchema: tool.inputSchema,
    },
  ])
  expect(found.result[1]).toEqual({ tools: found.result[0], total: 1, truncated: false })
  expect(found.result[2]).toContain('"query"?: string')
  expect(
    await call(
      "execute",
      '```js\nasync () => {console.log("hello");console.warn(2); console.error("3"); return Promise.all([codemode._1_demo_look_up({}),codemode._1_demo_look_up({})])}\n```',
    ),
  ).toEqual({ status: "completed", result: [{ n: 4 }, { n: 4 }], logs: ["hello", "2", "3"] })
  expect((await call("execute", "return codemode._1_demo_write({})")).status).toBe("error")
  expect(
    (
      await call(
        "execute",
        "return [typeof Bun,typeof process,typeof fetch,typeof require,typeof setTimeout]",
      )
    ).result,
  ).toEqual(Array(5).fill("undefined"))
  expect(fake.state.calls).toBe(2)
})
test("sandbox bounds CPU, memory, logs, output and pending network calls", async () => {
  expect(await sandbox("while(true){}", [], undefined, 30)).toMatchObject({
    status: "error",
    error: "Sandbox timeout",
  })
  expect(await sandbox("return new ArrayBuffer(64000000)", [])).toMatchObject({
    status: "error",
    error: expect.stringContaining("memory"),
  })
  // Many small buffers get past QuickJS's own limit, so the WebAssembly memory is what stops them.
  const before = process.memoryUsage().rss
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5)
  const hoard = await sandbox("const a=[];for(;;)a.push(new Uint8Array(1000000))", [])
  clearInterval(watch)
  expect(hoard).toMatchObject({ status: "error" })
  expect((peak - before) / 1024 / 1024).toBeLessThan(400)
  expect((await sandbox('console.log("x".repeat(100000));return 1', [])).logs[0]).toHaveLength(8192)
  expect((await sandbox('return "x".repeat(2000000)', [])).status).toBe("error")
  expect(
    await sandbox(
      "return codemode.foo()",
      [{ name: "foo", originalName: "foo", server: "a", description: "", inputSchema: {} }],
      () => new Promise(() => {}),
      30,
    ),
  ).toMatchObject({ status: "error", error: "Sandbox timeout" })
})
test("compiled Bun executable embeds the code mode WASM runtime", async () => {
  const dir = temporary(process.cwd()),
    src = join(dir, "main.ts"),
    worker = join(dir, "gateway", "codemode-worker.ts"),
    out = join(dir, "probe")
  mkdirSync(join(dir, "gateway"))
  writeFileSync(
    worker,
    `import ${JSON.stringify(join(import.meta.dir, "../src/gateway/codemode-worker.ts"))}`,
  )
  writeFileSync(
    src,
    `import {sandbox} from ${JSON.stringify(join(import.meta.dir, "../src/gateway/codemode.ts"))}; console.log(JSON.stringify(await sandbox('console.log(6);return await codemode.demo({x:6})',[{name:'demo'}],async (_,args)=>args.x*7)))`,
  )
  const built = Bun.spawnSync([
    process.execPath,
    "build",
    "--compile",
    "--minify",
    src,
    worker,
    "--outfile",
    out,
  ])
  expect(built.exitCode, built.stderr.toString()).toBe(0)
  rmSync(join(dir, "gateway"), { recursive: true })
  rmSync(src)
  const run = Bun.spawnSync([out], { cwd: dir })
  expect(run.exitCode, run.stderr.toString()).toBe(0)
  expect(JSON.parse(run.stdout.toString())).toMatchObject({
    status: "completed",
    result: 42,
    logs: ["6"],
  })
}, 30000)

test("admin actions expose settings, roots and cached server details only to administrators", async () => {
  const { gateway, save, rpc } = await world(),
    actions = gatewayActions(gateway),
    root = temporary()
  skill(root, "docs")
  await save("docs")
  await rpc("tools/list")
  const invoke = async (method: string, path: string, input?: Fields, caller: Caller = owner) => {
    const url = new URL(`${local}/api/gateway/${path}`)
    const req = new Request(url, { method, ...(input ? { body: JSON.stringify(input) } : {}) })
    const response = await gatewayContext.run(caller, () =>
      serveAction(req, url, ["gateway", ...path.split("/")], actions),
    )
    return { code: response?.status, result: await response?.json() }
  }
  const args = { principal: agent.principal, mode: "custom" }
  expect((await invoke("PUT", "principals", args, bot)).code).toBe(403)
  expect((await invoke("PUT", "principals", args)).result).toEqual(args)
  expect((await invoke("GET", "grants")).result).toEqual({ grants: [], custom: [args.principal] })
  const url = new URL(local + "/api/gateway/access?principal=" + args.principal)
  const access = await gatewayContext.run(owner, () =>
    serveAction(new Request(url), url, ["gateway", "access"], actions),
  )
  expect(await access?.json()).toEqual({ mode: "custom", all: false, servers: [], skills: [] })
  const roots = await invoke("PUT", "skill-roots", { roots: [root] })
  expect(roots.result.skills[0]).toMatchObject({
    name: "docs",
    description: "Example",
    root,
    files: 1,
    problem: "",
  })
  expect((await invoke("GET", "skills")).result).toEqual(roots.result)
  expect((await invoke("GET", "servers/docs")).result.tools[0]).toEqual({
    name: tool.name,
    description: tool.description,
  })
  expect(
    (await invoke("PUT", "settings", { codeMode: "off", redirectBase: "https://example.org" }))
      .result,
  ).toEqual((await invoke("GET", "settings")).result)
  expect((await invoke("GET", "settings", undefined, bot)).code).toBe(403)
  expect((await invoke("POST", "settings/check-client-metadata", undefined, bot)).code).toBe(403)
  for (const clientMetadataUrl of [
    "https://example.org",
    "https://example.org/client#x",
    "https://example.org/../client",
    "http://example.org/client",
  ])
    expect((await invoke("PUT", "settings", { clientMetadataUrl })).code).toBe(400)
  expect((await invoke("PUT", "skill-roots", { roots: [] }, agent)).code).toBe(403)
  expect((await invoke("PUT", "settings", { redirectBase: "http://example.org" })).code).toBe(400)
  expect(
    (
      await invoke("PUT", "grants", {
        principal: "agents",
        target: "docs",
        kind: "skill",
        tools: [],
      })
    ).code,
  ).toBe(400)
  const listed = (await rpc("skills/list")).result.skills[0]
  expect(listed.uri).toBe("skill://_local/docs/SKILL.md")
  expect((await rpc("resources/read", { uri: listed.uri })).result.contents[0].uri).toBe(listed.uri)
  expect((await rpc("skills/get", { uri: listed.uri })).result.skill).toEqual(listed)
})
test("sandbox search caps ranked matches, execution caps calls and contexts are fresh", async () => {
  const definitions = Array.from({ length: 60 }, (_, i) => ({
    name: `a_${i}`,
    server: "a",
    originalName: String(i),
    description: "record",
    inputSchema: { $ref: "unsupported" },
  }))
  const found = await sandbox(
    'globalThis.extra = 1; return [codemode.search("record"),codemode.describe("a_0")]',
    definitions,
  )
  expect(found.result[0]).toMatchObject({ total: 60, truncated: true })
  expect(found.result[0].tools).toHaveLength(50)
  expect(found.result[1]).toContain("args: unknown")
  expect((await sandbox("return typeof extra", [])).result).toBe("undefined")
  let calls = 0
  const over = await sandbox(
    "for(let i=0;i<33;i++)await codemode.a_0({})",
    definitions,
    async () => ++calls,
  )
  expect(calls).toBe(32)
  expect(over.status).toBe("error")
})

test("busy guest times out while an unrelated gateway request completes", async () => {
  const { rpc, save, fake } = await world(1500)
  await save("modern")
  const start = performance.now()
  const pending = rpc(
    "tools/call",
    {
      name: "portal_codemode_execute",
      arguments: { code: "await codemode.modern_look_up({}); while(true){}" },
    },
    "/gw/mcp?codemode=search_and_execute",
  )
  while (!fake.state.calls && performance.now() - start < 1100) await Bun.sleep(10)
  expect(fake.state.calls).toBe(1)
  await Bun.sleep(100)
  expect((await rpc("prompts/list")).result.prompts[0].name).toBe("modern_draft_it")
  expect(performance.now() - start).toBeLessThan(1300)
  expect((await pending).result.structuredContent).toMatchObject({
    status: "error",
    error: "Sandbox timeout",
  })
})

async function until(predicate: () => boolean) {
  const deadline = Date.now() + 2000
  while (!predicate() && Date.now() < deadline) await Bun.sleep(10)
  expect(predicate()).toBe(true)
}
test("defaults for bots and agents, persisted empty overrides and reset", async () => {
  const { registry, gateway, save, db } = await world()
  await registry.saveSettings({ botsDefault: "all" })
  const root = temporary()
  skill(root, "demo")
  await gateway.skills.setRoots([root])
  await save("modern")
  await save("disabled", { enabled: false })
  const all = { all: true, servers: [{ id: "modern", tools: null }], skills: ["demo"] }
  expect(gateway.access(bot.principal)).toEqual({ ...all, mode: "default" })
  expect(gateway.effective(agent.principal)).toEqual(all)
  await registry.saveSettings({ botsDefault: "custom" })
  expect(gateway.access(bot.principal)).toEqual({
    mode: "default",
    all: false,
    servers: [],
    skills: [],
  })
  expect(gateway.skills.granted(bot.principal)).toEqual([])
  const every = await registry.set({
    principal: "bots",
    kind: "skill",
    target: "demo",
    tools: null,
  })
  expect(registry.custom()).toEqual([])
  expect(gateway.skills.granted(bot.principal).map((s) => s.name)).toEqual(["demo"])
  await registry.revoke(every)
  const grant = await registry.set({
    principal: bot.principal,
    kind: "server",
    target: "modern",
    tools: ["write"],
  })
  expect(gateway.effective(bot.principal).servers).toEqual([{ id: "modern", tools: ["write"] }])
  await registry.revoke(grant)
  await registry.saveSettings({ botsDefault: "all" })
  expect((await Gateway.open(db, registry.options)).registry.policy(bot.principal).mode).toBe(
    "custom",
  )
  expect(gateway.effective(bot.principal).servers).toEqual([])
  await registry.setPrincipal(bot.principal, "default")
  expect(gateway.effective(bot.principal)).toEqual(all)
  // Access of its own starts from what it had: taking one thing away keeps the rest.
  await registry.own(bot.principal)
  await registry.revoke({ principal: bot.principal, kind: "skill", target: "demo" })
  expect(gateway.effective(bot.principal)).toEqual({
    all: false,
    servers: [{ id: "modern", tools: null }],
    skills: [],
  })
  await registry.setPrincipal(bot.principal, "default")
  // A row saved under the setting's earlier name keeps its value.
  await registry.storeSetting("portal", { privateBotsDefault: "custom" })
  expect(registry.settings().botsDefault).toBe("custom")
  await registry.saveSettings({ botsDefault: "all" })
  await registry.saveSettings({ agentsDefault: "custom", botsDefault: "custom" })
  await registry.set({ ...grant, principal: "agents" })
  expect(gateway.effective(bot.principal).servers).toEqual([])
  expect(gateway.effective(agent.principal).servers).toEqual([{ id: "modern", tools: ["write"] }])
  await registry.revoke({ ...grant, principal: agent.principal })
  expect(gateway.effective(agent.principal).servers).toEqual([])
  await registry.set({ ...grant, principal: agent.principal, tools: null })
  await registry.setPrincipal(agent.principal, "default")
  expect(registry.grants().map((g) => g.principal)).toEqual(["agents"])
})
test("background sync, stale lists and operation failures preserve healthy catalogs", async () => {
  const { gateway, registry, save, rpc, fake } = await world()
  registry.options.ttlMs = 1
  const server = await save("ok"),
    view = () => gateway.view(server, owner.user)
  expect(view().status).toBe("syncing")
  await until(() => view().status === "connected")
  const healthy = view()
  for (const status of [500, 403, 400]) {
    fake.state.failCall = status
    expect((await rpc("tools/call", { name: "ok_look_up" })).error).toBeDefined()
    expect(view()).toEqual(healthy)
  }
  fake.state.failCall = 0
  fake.state.listFailure = true
  expect((await rpc("tools/call", { name: "ok_look_up" })).result).toEqual(completeOutput)
  expect((await rpc("tools/list")).result.tools).toHaveLength(2)
  await until(() => view().status === "error")
  expect((await rpc("tools/list")).result.tools).toHaveLength(2)
  expect(fake.state.sessions).toBe(1)
  expect(fake.state.lists).toBeGreaterThan(2)
})
test("upstream errors retain RPC codes and messages in JSON and SSE", async () => {
  const { gateway, save, request, fake } = await world()
  await save("ok")
  fake.state.operationError = true
  for (const [method, params] of [
    ["tools/call", { name: "look_up" }],
    ["prompts/get", { name: "draft_it" }],
    ["resources/read", { uri: fixtureUri }],
  ] as const) {
    const response = await gatewayRoute(request(method, params, "/gw/s/ok/mcp"), gateway, owner)
    expect(response.status).toBe(200)
    expect((await response.json()).error).toEqual({ code: -32602, message: "Missing record id" })
  }
  const stream = await gatewayRoute(
    request("tools/call", { name: "ok_look_up", _meta: { progressToken: 7 } }),
    gateway,
    owner,
  )
  expect(JSON.parse((await stream.text()).slice(6)).error).toEqual({
    code: -32602,
    message: "Missing record id",
  })
  expect((await gatewayRoute(request("tools/call"), gateway, owner)).status).toBe(200)
  const missing = request("tools/list")
  missing.headers.delete("Mcp-Method")
  expect((await gatewayRoute(missing, gateway, owner)).status).toBe(400)
})
test("cancellation and disconnect abort the matching upstream call", async () => {
  const { gateway, save, request, fake } = await world()
  await save("modern")
  fake.state.blockCall = true
  for (const kind of ["cancel", "abort"]) {
    fake.state.cancelled = false
    const controller = new AbortController(),
      before = fake.state.calls
    const pending = gatewayRoute(
      new Request(request("tools/call", { name: "modern_look_up" }), { signal: controller.signal }),
      gateway,
      owner,
    )
    await until(() => fake.state.calls > before)
    if (kind === "abort") controller.abort()
    else
      await gatewayRoute(
        new Request(local + "/gw/mcp", {
          method: "POST",
          headers: mcpHeaders("notifications/cancelled", {}),
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: modernParams({ requestId: 1 }),
          }),
        }),
        gateway,
        owner,
      )
    await until(() => fake.state.cancelled)
    expect((await (await pending).json()).error).toBeDefined()
  }
})
test("stream size limit applies to chunked JSON and SSE before parsing", async () => {
  for (const type of ["application/json", "text/event-stream"]) {
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(6))
        c.enqueue(new Uint8Array(6))
        c.close()
      },
    })
    const limited = boundedBody(new Response(body, { headers: { "content-type": type } }), 10)
    await expect(new Response(limited).text()).rejects.toThrow("too large")
  }
})
test("OAuth skips resource without metadata and keeps client references out of token storage", async () => {
  const { gateway, save, fake, db } = await world()
  fake.state.noResource = true
  process.env.GATEWAY_FIXTURE_CLIENT = "private-manual"
  try {
    const s = await save("oauth", {
      auth: "oauth",
      clientId: "manual",
      clientSecret: "env:GATEWAY_FIXTURE_CLIENT",
      authParams: { access_type: "offline", prompt: "consent" },
    })
    const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
      .searchParams
    expect(query.has("resource")).toBe(false)
    expect(query.get("access_type")).toBe("offline")
    expect(query.get("prompt")).toBe("consent")
    expect(fake.state.dcr).toBe(0)
    fake.state.challenge = query.get("code_challenge")!
    expect(
      await gateway.credentials.callback(
        new URLSearchParams({ state: query.get("state")!, code: "good" }),
      ),
    ).toBe(true)
    expect(fake.state.resource).toBe("")
    expect(JSON.stringify(await db.all("SELECT * FROM secrets"))).not.toContain("private-manual")
  } finally {
    delete process.env.GATEWAY_FIXTURE_CLIENT
  }
})
test("incremental skill snapshots reuse unchanged bytes, detect edits and report linked directories", async () => {
  const { gateway } = await world(),
    root = temporary(),
    dir = skill(root, "demo")
  symlinkSync(dir, join(root, "alias"))
  const result = await gateway.skills.setRoots([root])
  expect(result.skills.find((s) => s.name === "alias")?.problem).toContain("Symlink")
  const file = () => gateway.skills.visible(undefined)[0]?.files.get("skill://demo/SKILL.md")
  const first = file()
  expect(first).toBeDefined()
  await gateway.skills.list(true)
  expect(file()).toBe(first)
  writeFileSync(join(dir, "SKILL.md"), "---\nname: demo\ndescription: Changed\n---\nupdated")
  await gateway.skills.list(true)
  expect(file()).not.toBe(first)
  expect(gateway.skills.granted(undefined)[0]?.description).toBe("Changed")
})
test("sandbox isolates prototype changes, malformed arguments and synchronous dispatch failures", async () => {
  const tools = [
    { name: "demo", server: "demo", originalName: "demo", inputSchema: {}, description: "" },
  ]
  for (const code of [
    "Array.prototype.splice=()=>[null];await new Promise(()=>{})",
    "return codemode.demo(null)",
    "return codemode.demo({})",
  ]) {
    expect(
      (
        await sandbox(code, tools, () => {
          throw new Error()
        })
      ).status,
    ).toBe("error")
  }
  const pending = Array.from({ length: 4 }, () => sandbox("while(true){}", [], undefined, 100))
  expect(await sandbox("return 1", [])).toMatchObject({ status: "error", error: "busy" })
  await Promise.all(pending)
  const { rpc, save, fake } = await world()
  await save("modern")
  fake.state.toolError = true
  const result = await rpc(
    "tools/call",
    { name: "portal_codemode_execute", arguments: { code: "return codemode.modern_look_up({})" } },
    "/gw/mcp?codemode=search_and_execute",
  )
  expect(result.result.structuredContent.error).toContain("Record not found")
})
test("code mode indexes 2,000 full definitions without a single oversized message", async () => {
  const tools = Array.from({ length: 2000 }, (_, i) => ({
    name: `demo_${i}`,
    server: "demo",
    originalName: String(i),
    description: "record " + "x".repeat(1500),
    inputSchema: tool.inputSchema,
  }))
  const result = await sandbox(
    'return [codemode.tools().length,codemode.search("demo_1999").tools[0].name,codemode.describe("demo_1999")]',
    tools,
  )
  expect(result).toMatchObject({
    status: "completed",
    result: [2000, "demo_1999", expect.stringContaining("query")],
  })
})

test("updated listener origins also block existing upstreams", async () => {
  const { registry, save, fake, gateway } = await world()
  const s = await save("modern")
  await gateway.catalog(s, owner.user)
  registry.options.origins = () => [
    local,
    "https://primary.example",
    "https://secondary.example",
    fake.url,
  ]
  await expect(save("blocked", { url: "https://secondary.example/mcp" })).rejects.toThrow()
  await expect(gateway.callTool(owner, s.id, "look_up", {})).rejects.toThrow("outside throne")
  expect(fake.state.calls).toBe(0)
})

test("OAuth honors Cloudflare challenges, slash and segment boundaries, and registration policy", async () => {
  const { save, gateway, fake } = await world()
  const s = await save("oauth", { auth: "oauth" })
  const start = () => gateway.credentials.start(s, owner.user)
  fake.state.cloudflare = true
  fake.state.advertised = "/oauth/"
  fake.state.refusal = "redirect_uri is not allowed by the account configuration"
  await expect(start()).rejects.toMatchObject({ reason: "registration_refused", status: 409 })
  expect(gateway.view(s, owner.user).message).toContain(fake.state.refusal)
  fake.state.refusal = "Bearer private-secret"
  await expect(start()).rejects.toMatchObject({ reason: "registration_refused" })
  expect(gateway.view(s, owner.user).message).not.toContain("private-secret")
  fake.state.refusal = ""
  const query = new URL((await start()).authorizationUrl).searchParams
  expect(query.get("resource")).toBe(fake.url + "/oauth/")
  expect(fake.state.metadata).toBe(3)
  fake.state.challenge = query.get("code_challenge")!
  expect(
    await gateway.credentials.callback(
      new URLSearchParams({ state: query.get("state")!, code: "good" }),
    ),
  ).toBe(true)
  expect(fake.state.resource).toBe(fake.url + "/oauth/")
  fake.state.advertised = "/oau"
  await expect(start()).rejects.toMatchObject({ reason: "resource_mismatch" })
  fake.state.advertised = "/"
  expect(new URL((await start()).authorizationUrl).searchParams.get("resource")).toBe(
    fake.url + "/",
  )
  await expect(save("oauth", { auth: "oauth", authParams: { state: "override" } })).rejects.toThrow(
    "reserved",
  )
})
test("OAuth explains unavailable registration over HTTP and on the server row", async () => {
  const { save, gateway, fake } = await world()
  const s = await save("oauth", { auth: "oauth" })
  fake.state.registration = false
  const url = new URL(local + "/api/gateway/servers/oauth/connect")
  const response = await gatewayContext.run(owner, () =>
    serveAction(
      new Request(url, { method: "POST" }),
      url,
      ["gateway", "servers", "oauth", "connect"],
      gatewayActions(gateway),
    ),
  )
  expect(response?.status).toBe(409)
  expect(await response?.json()).toEqual({
    reason: "no_registration",
    error: gateway.view(s, owner.user).message,
  })
  fake.state.cimd = true
  await expect(gateway.credentials.start(s, owner.user)).rejects.toMatchObject({
    reason: "needs_client_metadata",
  })
})
test("CIMD is public only at its exact GET/HEAD path and takes priority over registration", async () => {
  const { save, registry, gateway, fake } = await world()
  const health = new Health(async () => true)
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const answer = await gateAccess(
        req,
        new URL(req.url),
        async () => undefined,
        health,
        "assertion",
        registry,
      )
      return answer instanceof Response ? answer : new Response(null, { status: 500 })
    },
  })
  clean.push(() => {
    void listener.stop(true)
  })
  const base = listener.url.origin
  const id = base + "/gw/oauth/client-metadata.json"
  await registry.saveSettings({ redirectBase: base, cimd: true })
  const response = await fetch(id)
  expect(response.headers.get("cache-control")).toContain("public")
  expect(await response.json()).toEqual({
    client_id: id,
    client_name: "Throne MCP gateway",
    redirect_uris: [base + "/gw/oauth/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  })
  expect((await fetch(id, { method: "HEAD" })).status).toBe(200)
  expect((await fetch(id, { method: "POST" })).status).toBe(403)
  expect((await fetch(id + "/")).status).toBe(403)
  expect((await fetch(base + "/gw/oauth/callback")).status).toBe(403)
  expect(await checkClientMetadata(registry)).toEqual({ ok: true, status: 200, problem: "" })
  const s = await save("oauth", { auth: "oauth" })
  fake.state.registration = false
  fake.state.cimd = true
  fake.state.documentId = id
  const start = async () =>
    new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl).searchParams
  const query = await start()
  expect(query.get("client_id")).toBe(id)
  fake.state.challenge = query.get("code_challenge")!
  expect(
    await gateway.credentials.callback(
      new URLSearchParams({ state: query.get("state")!, code: "good" }),
    ),
  ).toBe(true)
  fake.state.registration = true
  await registry.saveSettings({ clientMetadataUrl: base + "/external" })
  expect(await checkClientMetadata(registry)).toMatchObject({ ok: false, status: 403 })
  expect((await start()).get("client_id")).toBe(base + "/external")
  const manual = await save("oauth", { auth: "oauth", clientId: "manual" })
  expect(
    new URL(
      (await gateway.credentials.start(manual, owner.user)).authorizationUrl,
    ).searchParams.get("client_id"),
  ).toBe("manual")
  expect(fake.state.dcr).toBe(0)
})

test("oversized code mode definitions omit their schema and leave neighboring search results usable", async () => {
  const base = { name: "a", server: "a", originalName: "a", description: "demo", inputSchema: {} }
  const answer = await sandbox('return codemode.search("demo").tools', [
    { ...base, inputSchema: { large: "x".repeat(1024 * 1024) } },
    { ...base, name: "b" },
  ])
  expect(answer).toMatchObject({
    status: "completed",
    result: [{ name: "a", schemaOmitted: true }, { name: "b" }],
    logs: [expect.stringContaining("schema omitted")],
  })
})

test("a stalled initial skill scan doesn't block startup and provisioning reads an empty snapshot", async () => {
  const { gateway } = await world()
  const list = gateway.skills.list.bind(gateway.skills)
  const gate = Promise.withResolvers<void>()
  gateway.skills.list = async () => {
    await gate.promise
    return list()
  }
  await gateway.skills.warm(5)
  expect(gateway.effective("agents").skills).toEqual([])
  await gateway.registry.set({
    principal: "agent:t1",
    kind: "skill",
    target: "sample",
    tools: null,
  })
  expect(handoff(gateway, "agent:t1").hasSkills).toBe(false)
  gate.resolve()
  const root = temporary()
  skill(root, "sample")
  await gateway.skills.setRoots([root])
  expect(gateway.effective("agents").skills).toEqual(["sample"])
  expect(handoff(gateway, "agent:t1").hasSkills).toBe(true)
})

test("forced discovery drains active calls before deleting the old session", async () => {
  const { gateway, save, fake } = await world()
  const server = await save("ok")
  await gateway.catalog(server, owner.user)
  const gate = Promise.withResolvers<void>()
  fake.state.waitForCall = gate.promise
  const pending = gateway.callTool(owner, "ok", tool.name, {})
  await until(() => fake.state.calls === 1)
  expect((await gateway.refresh(server, owner.user)).status).toBe("connected")
  expect(fake.state.sessions).toBe(2)
  expect(fake.state.deletes).toBe(0)
  gate.resolve()
  expect(await pending).toEqual(output)
  await until(() => fake.state.deletes === 1)
})

for (const scenario of ["oauth-rejected", "oauth-temporary", "revoked-key", "op-failure"] as const)
  test(`two hours of background sync: ${scenario}`, async () => {
    const { gateway, registry, save, fake } = await world()
    let now = Date.now(),
      reads = 0
    registry.options.now = () => now
    registry.options.resolve = async () => {
      reads++
      if (scenario === "op-failure" && reads > 1) throw new Error("unavailable")
      return scenario === "revoked-key" ? "bad" : "private-typed"
    }
    const oauth = scenario.startsWith("oauth")
    const s = oauth
      ? await save("oauth", { auth: "oauth" })
      : await save("bearer", { auth: "bearer", bearer: "op://demo/item/key" })
    if (oauth) {
      const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
        .searchParams
      fake.state.challenge = query.get("code_challenge")!
      expect(
        await gateway.credentials.callback(
          new URLSearchParams({ state: query.get("state")!, code: "good" }),
        ),
      ).toBe(true)
      fake.state.reject = true
      fake.state.keepRejecting = scenario === "oauth-rejected"
      fake.state.transient = scenario === "oauth-temporary"
      fake.state.retryAfter = "180"
    }
    if (scenario === "op-failure") expect((await gateway.refresh(s, owner.user)).toolCount).toBe(2)
    const before = fake.state.requests
    const first = await gateway.refresh(s, owner.user)
    const tick = async () => {
      now += 10000
      await gateway.warm(s.id).catch(() => {})
    }
    for (let i = 0; i < 17; i++) await tick()
    if (scenario === "oauth-temporary") {
      expect(first.message).toContain("Sign-in server unavailable, retrying at")
      expect(fake.state.refreshes).toBe(1)
      fake.state.retryAfter = ""
    }
    for (let i = 17; i < 720; i++) await tick()
    if (scenario === "oauth-rejected" || scenario === "revoked-key") {
      expect(first.status).toBe("needs_auth")
      expect(fake.state.requests - before).toBe(oauth ? 2 : 1)
      expect(fake.state.refreshes).toBe(oauth ? 1 : 0)
      expect(reads).toBe(oauth ? 0 : 1)
      if (oauth) expect(first.secretSet).toBe(true)
    } else {
      expect(first.status).toBe("error")
      const attempts = oauth ? fake.state.refreshes : reads
      expect(attempts).toBeGreaterThan(10)
      expect(attempts).toBeLessThan(25)
      expect(fake.state.requests - before).toBe(oauth ? attempts : 0)
      if (!oauth) expect(gateway.view(s, owner.user).toolCount).toBe(2)
      fake.state.transient = false
      registry.options.resolve = async () => "private-typed"
      expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
    }
  })

test("a copy of the database never refreshes the sign-in it holds", async () => {
  const { gateway, fake, save, registry, db } = await world()
  // A sign-in asks for a sync in the background a moment later, which would
  // refresh this one-second token before the database is made a copy's.
  gateway.warm = async () => {}
  fake.state.expire = true
  const s = await save("oauth", { auth: "oauth" })
  const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
    .searchParams
  fake.state.challenge = query.get("code_challenge")!
  expect(
    await gateway.credentials.callback(
      new URLSearchParams({ state: query.get("state")!, code: "good" }),
    ),
  ).toBe(true)
  // Before the sync a sign-in starts has read it: that sync is the copy's too.
  registry.options.home = "/elsewhere/copy"
  const key = keyOf(s, owner.user)
  const stored = JSON.parse((await readSecret(db, key))!)
  expect(stored.home).toBe("/state/signed-in")
  await Bun.sleep(1100)
  const copy = await gateway.refresh(s, owner.user)
  expect(copy.status).toBe("needs_auth")
  expect(copy.message).toContain("another throne")
  expect(fake.state.refreshes).toBe(0)
  expect(await readSecret(db, key)).toBe(JSON.stringify(stored))
  registry.options.home = "/state/signed-in"
  gateway.credentials.invalidate(s.id, key)
  expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
  expect(fake.state.refreshes).toBe(1)
})

test("a sign-in that names no throne is never refreshed, not even by a forced refresh", async () => {
  const { gateway, registry, fake, save, db } = await world()
  // Its sync ends by what it finds: on a busy machine, half a second would end it first.
  registry.options.syncMs = 10_000
  // A sign-in asks for a sync in the background a moment later, which would
  // refresh this one-second token before its stored home is taken away.
  gateway.warm = async () => {}
  fake.state.expire = true
  const s = await save("oauth", { auth: "oauth" })
  const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
    .searchParams
  fake.state.challenge = query.get("code_challenge")!
  expect(
    await gateway.credentials.callback(
      new URLSearchParams({ state: query.get("state")!, code: "good" }),
    ),
  ).toBe(true)
  // As stored before throne kept its home, and as every copy of such a database holds it.
  const key = keyOf(s, owner.user)
  const { home: _, ...legacy } = JSON.parse((await readSecret(db, key))!)
  await writeSecret(db, key, JSON.stringify(legacy))
  gateway.credentials.invalidate(s.id, key)
  await Bun.sleep(1100)
  await gateway.catalog(s, owner.user).catch(() => undefined)
  expect(gateway.view(s, owner.user).status).toBe("needs_auth")
  expect(gateway.view(s, owner.user).message).toContain("Sign in again")
  // "Refresh" and "Refresh all" force a sync: they must not claim it either.
  expect((await gateway.refresh(s, owner.user)).status).toBe("needs_auth")
  expect(fake.state.refreshes).toBe(0)
  expect(await readSecret(db, key)).toBe(JSON.stringify(legacy))
})

test("a refusal after another process refreshed uses the token it stored", async () => {
  const { gateway, fake, save, db } = await world()
  fake.state.expire = true
  const s = await save("oauth", { auth: "oauth" })
  const key = keyOf(s, owner.user)
  fake.state.fail = true
  fake.state.onRefuse = async () => {
    const before = JSON.parse((await readSecret(db, key))!)
    fake.state.refreshes = 7
    await writeSecret(
      db,
      key,
      JSON.stringify({
        ...before,
        tokens: {
          ...before.tokens,
          access_token: "private-token-7",
          refresh_token: "private-next",
        },
        expires: Date.now() + 3600000,
      }),
    )
  }
  const query = new URL((await gateway.credentials.start(s, owner.user)).authorizationUrl)
    .searchParams
  fake.state.challenge = query.get("code_challenge")!
  await gateway.credentials.callback(
    new URLSearchParams({ state: query.get("state")!, code: "good" }),
  )
  expect((await gateway.refresh(s, owner.user)).status).toBe("connected")
  expect(fake.state.auth).toBe("Bearer private-token-7")
  expect(gateway.view(s, owner.user).message).toBe("connected")
})
