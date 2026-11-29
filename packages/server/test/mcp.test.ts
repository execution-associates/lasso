import { expect, test } from "bun:test"
import { handleRpc, mcpAdmitted, serveMcp, type Tool } from "../src/mcp.ts"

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

test("initialize, tools/list, ping, a notification and an unknown method", async () => {
  const init = await handleRpc(
    { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    tools,
  )
  expect(init).toMatchObject({
    result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } },
  })
  const listed = await handleRpc({ id: 2, method: "tools/list" }, tools)
  expect((listed as { result: { tools: Array<{ name: string }> } }).result.tools).toEqual([
    { name: "echo", description: "Says it back.", inputSchema: tools[0]?.inputSchema },
  ])
  expect(await handleRpc({ id: 3, method: "ping" }, tools)).toMatchObject({ result: {} })
  expect(await handleRpc({ method: "notifications/initialized" }, tools)).toBeUndefined()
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

test("over HTTP: a request, a notification, a batch, bad JSON and GET", async () => {
  const post = (body: string) =>
    serveMcp(new Request("http://localhost/mcp", { method: "POST", body }), tools)
  expect(await (await post('{"jsonrpc":"2.0","id":1,"method":"ping"}')).json()).toMatchObject({
    id: 1,
  })
  expect((await post('{"jsonrpc":"2.0","method":"notifications/initialized"}')).status).toBe(202)
  const batch = await (
    await post('[{"id":1,"method":"ping"},{"method":"x"},{"id":2,"method":"ping"}]')
  ).json()
  expect((batch as Array<unknown>).length).toBe(2)
  expect((await post("{nope")).status).toBe(400)
  expect((await serveMcp(new Request("http://localhost/mcp"), tools)).status).toBe(405)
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
