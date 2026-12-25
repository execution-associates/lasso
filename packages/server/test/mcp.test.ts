import { expect, test } from "bun:test"
import { mcpAdmitted, serveMcp, type Tool } from "../src/mcp.ts"
import { handleRpc, mcpRequest } from "./mcp-client.ts"

const tools: ReadonlyArray<Tool> = [
  {
    name: "echo",
    description: "Says it back.",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
    run: async (args) => {
      if (args.text === "fail") throw new Error("it failed")
      return String(args.text)
    },
  },
]

test("discovery and listing stand alone without a session", async () => {
  const discover = mcpRequest("http://localhost/mcp", { id: 1, method: "server/discover" })
  const response = await serveMcp(discover, tools, () => " Current grants.")
  expect(response.headers.has("Mcp-Session-Id")).toBe(false)
  expect(await response.json()).toMatchObject({
    result: {
      supportedVersions: ["2026-07-28"],
      capabilities: { tools: { listChanged: false } },
      instructions: expect.stringContaining("Current grants."),
    },
  })
  const listed = await handleRpc({ id: 2, method: "tools/list" }, tools)
  expect(listed.result.tools).toEqual([
    { name: "echo", description: "Says it back.", inputSchema: tools[0]?.inputSchema },
  ])
  expect(await handleRpc({ id: 4, method: "nope" }, tools)).toMatchObject({
    error: { code: -32601 },
  })
})

test("a call answers text, a thrown error is a tool error, an unknown tool a protocol one", async () => {
  const call = (name: string, text: string) =>
    handleRpc({ id: 1, method: "tools/call", params: { name, arguments: { text } } }, tools)
  expect(await call("echo", "hi")).toMatchObject({ result: { content: [{ text: "hi" }] } })
  expect(await call("echo", "fail")).toMatchObject({
    result: { content: [{ text: "it failed" }], isError: true },
  })
  expect(await call("nope", "")).toMatchObject({ error: { code: -32602 } })
})

test("legacy handshake and headerless calls coexist with strict modern requests", async () => {
  const url = "http://localhost/mcp"
  const call = mcpRequest(url, { id: 1, method: "tools/call", params: { name: "echo" } })
  call.headers.set("Mcp-Name", "other")
  expect((await serveMcp(call, tools)).status).toBe(400)
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  }
  const post = (body: string) =>
    serveMcp(new Request(url, { method: "POST", headers, body }), tools)
  const legacy = await post(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    }),
  )
  expect(await legacy.json()).toMatchObject({ result: { protocolVersion: "2025-11-25" } })
  // As a page of Claude's calls a connector: the method in a header, and no version.
  const named = await serveMcp(
    new Request(url, {
      method: "POST",
      headers: { ...headers, "Mcp-Method": "initialize" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    }),
    tools,
  )
  expect(await named.json()).toMatchObject({ result: { protocolVersion: "2025-11-25" } })
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "echo", arguments: { text: "ok" } },
  })
  expect(await (await post(body)).json()).toMatchObject({ result: { content: [{ text: "ok" }] } })
  const modern = new Request(url, {
    method: "POST",
    headers: {
      ...headers,
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "echo",
    },
    body,
  })
  expect((await serveMcp(modern, tools)).status).toBe(400)
  expect(await (await post("{nope")).json()).toMatchObject({ error: { code: -32700 } })
  expect((await serveMcp(new Request(url), tools)).status).toBe(405)
})

test("behind Access, /mcp is the admin's verified identity only", () => {
  const admin = { email: "Admin@Example.com", commonName: "" }
  const emails = ["admin@example.com"]
  expect(mcpAdmitted(admin, emails, null)).toBe(true)
  // No list of admins means nobody, a service token is nobody, and so is anyone else.
  expect(mcpAdmitted(admin, [], null)).toBe(false)
  expect(mcpAdmitted({ email: "", commonName: "svc.access" }, emails, null)).toBe(false)
  expect(mcpAdmitted({ email: "client@example.com", commonName: "" }, emails, null)).toBe(false)
  expect(mcpAdmitted(undefined, emails, null)).toBe(false)
  // A bot's token is never an admin here, whoever's assertion carried it.
  expect(mcpAdmitted(admin, emails, "Bearer pb_abc")).toBe(false)
})

test("a view is listed and read only by a caller given it, and a result's _meta passes through", async () => {
  const views = [
    {
      uri: "ui://throne/app.html",
      name: "throne",
      description: "Throne.",
      html: async () => "<!doctype html>hi",
      _meta: { ui: { preferredDisplayMode: "fullscreen" } },
    },
  ]
  const opens: ReadonlyArray<Tool> = [
    {
      name: "open",
      description: "Opens it.",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://throne/app.html" } },
      run: async () => "",
      answer: async () => ({ content: [{ type: "text", text: "open" }], _meta: { "a/b": "c" } }),
    },
  ]
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  }
  // As claude.ai's connector asks: the older handshake, then plain POSTs.
  const ask = async (method: string, params: object, given?: typeof views) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    const request = new Request("http://localhost/mcp", { method: "POST", headers, body })
    return (await serveMcp(request, opens, undefined, given)).json()
  }
  const hello = { protocolVersion: "2025-11-25" }
  expect((await ask("initialize", hello, views)).result.capabilities).toMatchObject({
    resources: {},
    extensions: { "io.modelcontextprotocol/ui": {} },
  })
  expect((await ask("initialize", hello)).result.capabilities.resources).toBeUndefined()
  expect((await ask("tools/list", {}, views)).result.tools[0]._meta).toEqual(opens[0]!._meta!)
  expect((await ask("tools/call", { name: "open" }, views)).result._meta).toMatchObject({
    "a/b": "c",
  })
  const uri = "ui://throne/app.html"
  expect((await ask("resources/list", {}, views)).result.resources).toMatchObject([
    { uri, mimeType: "text/html;profile=mcp-app" },
  ])
  expect((await ask("resources/read", { uri }, views)).result.contents).toEqual([
    {
      uri,
      mimeType: "text/html;profile=mcp-app",
      text: "<!doctype html>hi",
      _meta: { ui: { preferredDisplayMode: "fullscreen" } },
    },
  ])
  expect((await ask("resources/read", { uri })).error).toBeDefined()
})
