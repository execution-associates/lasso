import { expect, test } from "bun:test"
import { type AgentOps, agentTools, handleRpc, serveMcp } from "../src/mcp.ts"

const calls: Array<string> = []
const ops: AgentOps = {
  list: () => [{ address: "t1", project: "lasso", status: "working" }],
  projects: async () => [
    { name: "exa/lasso", path: "/p/exa/lasso" },
    { name: "exa/gate", path: "/p/exa/gate" },
    { name: "ocai/gate", path: "/p/ocai/gate" },
  ],
  create: async (input) => {
    calls.push(`create ${input.cwd} ${input.checkout}`)
    return { address: "t9", checkout: input.cwd }
  },
  send: async (terminal, message) => `sent ${terminal}: ${message}`,
  read: async (terminal, lines) => `read ${terminal} ${lines}`,
  wait: async (terminal, seconds) => `waited ${terminal} ${seconds}`,
  close: async (terminal) => `closed ${terminal}`,
}
const tools = agentTools(ops)
const call = (name: string, args: Record<string, unknown>) =>
  handleRpc(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    tools,
  )
const textOf = (answer: unknown) =>
  (answer as { result: { content: Array<{ text: string }>; isError?: boolean } }).result

test("initialize, tools/list, ping, a notification and an unknown method", async () => {
  const init = await handleRpc(
    { id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
    tools,
  )
  expect(init).toMatchObject({
    result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } },
  })
  const listed = await handleRpc({ id: 2, method: "tools/list" }, tools)
  expect(
    (listed as { result: { tools: Array<{ name: string }> } }).result.tools.map(
      (tool) => tool.name,
    ),
  ).toEqual([
    "list_agents",
    "list_projects",
    "create_agent",
    "send_agent",
    "read_agent",
    "wait_agent",
    "close_agent",
  ])
  expect(await handleRpc({ id: 3, method: "ping" }, tools)).toMatchObject({ result: {} })
  expect(await handleRpc({ method: "notifications/initialized" }, tools)).toBeUndefined()
  expect(await handleRpc({ id: 4, method: "nope" }, tools)).toMatchObject({
    error: { code: -32601 },
  })
})

test("create_agent resolves a project by name, defaults to a worktree, and refuses a vague name", async () => {
  expect(
    textOf(await call("create_agent", { project: "lasso", prompt: "fix it" })).content[0]?.text,
  ).toBe('{"address":"t9","checkout":"/p/exa/lasso"}')
  await call("create_agent", { project: "/abs/path", prompt: "x", checkout: "none" })
  expect(calls).toEqual(["create /p/exa/lasso worktree", "create /abs/path none"])
  const vague = textOf(await call("create_agent", { project: "gate", prompt: "x" }))
  expect(vague.isError).toBe(true)
  expect(vague.content[0]?.text).toContain("names 2 projects")
  expect(textOf(await call("create_agent", { project: "missing", prompt: "x" })).isError).toBe(true)
  expect(textOf(await call("create_agent", { project: "lasso" })).content[0]?.text).toBe(
    "prompt is required",
  )
})

test("the other tools pass their arguments, with bounds", async () => {
  expect(textOf(await call("send_agent", { agent: "t1", message: "hi" })).content[0]?.text).toBe(
    "sent t1: hi",
  )
  expect(textOf(await call("read_agent", { agent: "t1", lines: 9999 })).content[0]?.text).toBe(
    "read t1 400",
  )
  expect(textOf(await call("wait_agent", { agent: "t1" })).content[0]?.text).toBe("waited t1 120")
  expect(textOf(await call("close_agent", { agent: "t1" })).content[0]?.text).toBe("closed t1")
  expect(await call("nope", {})).toMatchObject({ error: { code: -32602 } })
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
