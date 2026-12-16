import { afterEach, expect, test } from "bun:test"
import { DOC_TOOLS, docRequest } from "../../../mod/hooks/docs.ts"
import { apiSegments, actionTools, serveAction } from "../src/actions.ts"
import { docActions } from "../src/api-docs.ts"
import { ownerAccess, type DocLevel } from "../src/doc-access.ts"
import { DocStore } from "../src/docs.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { serveMcp } from "../src/mcp.ts"
import { memoryStore } from "../src/store.ts"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean()
})
async function setup(writer = true) {
  const db = await memoryStore()
  const docs = new DocStore(db, { writer })
  cleanups.push(async () => {
    await docs.close()
    await db.close()
  })
  let level: DocLevel = "manage"
  const actions = docActions({ docs, access: { ...ownerAccess, levelOf: () => level } })
  const tools = actionTools(actions)
  async function call(method: string, path: string, body?: object) {
    const url = new URL(`http://localhost/api/docs${path}`)
    const request = new Request(url, { method, body: JSON.stringify(body) })
    const response = await serveAction(request, url, apiSegments(url.pathname)!, actions)
    if (!response) throw new Error(`missing route ${method} ${path}`)
    return { status: response.status, body: await response.json() }
  }
  return {
    db,
    call,
    tools,
    as: (next: DocLevel) => {
      level = next
    },
  }
}

test("Doc actions search all words, archive without losing access, restore and delete", async () => {
  const { call, tools } = await setup()
  expect(tools.map((t) => t.name)).toEqual(DOC_TOOLS.map((t) => t.name))
  const made = await call("POST", "", {
    kind: "doc",
    title: "Winter plan",
    text: "Sunny",
    terminal: "t33",
  })
  expect(made.status).toBe(201)
  const { id, revision } = made.body.doc
  expect(made.body.doc).toMatchObject({
    agent: "t33",
    createdBy: "owner/agent:t33",
    level: "manage",
    text: "Sunny",
  })
  expect((await call("POST", "", { title: "Example", html: "<p>hello</p>" })).status).toBe(400)
  const path = `/${id}`
  expect((await call("POST", "", { kind: "page", title: "example" })).status).toBe(400)
  expect((await call("GET", "?query=SUNNY+win")).body.docs).toEqual([
    expect.objectContaining({ id, excerpt: "Sunny" }),
  ])
  expect((await call("GET", "?query=rain+win")).body.docs).toEqual([])
  expect((await call("POST", `${path}/archive`)).body.doc.archived).toBe(true)
  expect((await call("GET", "")).body.docs).toEqual([])
  expect((await call("GET", "?archived=true")).body.docs[0].id).toBe(id)
  expect((await call("PATCH", path, { text: "Cloudy", revision })).body.doc.text).toBe("Cloudy")
  expect((await call("POST", `${path}/unarchive`)).body.doc.archived).toBe(false)
  expect((await call("GET", `${path}/history`)).body.snapshots[0].revision).toBe(revision)
  const historical = (await call("GET", `${path}?at=1`)).body.doc
  expect(historical).toMatchObject({ text: "Sunny", revision, currentRevision: revision + 1 })
  expect((await call("POST", `${path}/restore`, { at: 1 })).body.doc.text).toBe("Sunny")
  expect((await call("DELETE", path)).status).toBe(200)
  expect((await call("GET", path)).status).toBe(404)
})

test("access levels guard each Doc action including combined writes", async () => {
  const { call, as } = await setup()
  const { id, revision } = (await call("POST", "", { title: "One" })).body.doc
  const path = `/${id}`
  as("none")
  expect((await call("GET", path)).status).toBe(404)
  expect((await call("GET", "")).body.docs).toEqual([])
  as("view")
  expect((await call("GET", path)).status).toBe(200)
  expect((await call("PATCH", path, { text: "abc", revision })).status).toBe(403)
  as("edit")
  expect((await call("PATCH", path, { text: "abc", revision })).status).toBe(200)
  expect(
    (await call("PATCH", path, { title: "Two", text: "xyz", revision: revision + 1 })).status,
  ).toBe(403)
  expect((await call("GET", path)).body.doc.text).toBe("abc")
  expect((await call("POST", `${path}/archive`)).status).toBe(403)
  expect((await call("POST", `${path}/restore`, { at: 1 })).status).toBe(403)
  expect((await call("DELETE", path)).status).toBe(403)
})

test("conflicts return current Markdown and revision over HTTP and MCP", async () => {
  const { call, tools } = await setup()
  const created = await gatewayContext.run({ user: "local-owner", principal: "agent:t57" }, () =>
    call("POST", "", { title: "Plan", text: "One", terminal: "t22" }),
  )
  const { id, revision, agent } = created.body.doc
  expect(agent).toBe("t57")
  const { doc } = (await call("PATCH", `/${id}`, { text: "Two", revision })).body
  const current = { text: "Two", revision: doc.revision }
  const write = { id, text: "Three", revision }
  expect(await call("PATCH", `/${id}`, write)).toMatchObject({ status: 409, body: { current } })
  const response = await serveMcp(
    new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "update_doc", arguments: write },
      }),
    }),
    tools,
  )
  const { result } = await response.json()
  expect(result.isError).toBe(true)
  expect(JSON.parse(result.content[0].text)).toMatchObject({ status: 409, current })
})

test("the mod sends only declared arguments and binds writes to this terminal", () => {
  const make = (name: string, args: Record<string, unknown>) =>
    docRequest(
      DOC_TOOLS.find((t) => t.name === name)!,
      args,
      "t88",
    )
  for (const revision of [undefined, 0, -1, 1.5])
    expect(() => make("update_doc", { id: "doc_A", text: "", revision })).toThrow(/read_doc/)
  expect(make("update_doc", { id: "doc_A", title: "Rename" }).method).toBe("PATCH")
  expect(DOC_TOOLS.find((t) => t.name === "update_doc")?.inputSchema).toMatchObject({
    properties: { revision: { type: "integer", minimum: 1 } },
    dependentRequired: { text: ["revision"] },
  })
  for (const tool of DOC_TOOLS) expect(tool.inputSchema.properties).not.toHaveProperty("terminal")
  expect(make("list_docs", { query: "A & B", archived: true })).toEqual({
    method: "GET",
    path: "/api/docs?query=A%20%26%20B&archived=true",
  })
  expect(make("read_doc", { id: "doc_A", at: 2 })).toEqual({
    method: "GET",
    path: "/api/docs/doc_A?at=2",
  })
  expect(() => make("delete_doc", { id: "../other" })).toThrow()
  expect(
    JSON.parse(make("update_doc", { id: "doc_A", text: "abc", revision: 3, terminal: "t2" }).body!),
  ).toEqual({ text: "abc", revision: 3, terminal: "t88" })
})

test("HTTP and MCP text changes require a positive integer base revision, including empty text", async () => {
  const { call, tools } = await setup()
  const { id, revision } = (await call("POST", "", { title: "Plan", text: "Keep" })).body.doc
  const tool = tools.find((t) => t.name === "update_doc")!
  expect(tool.inputSchema).toMatchObject({
    properties: { revision: { type: "integer", minimum: 1 } },
    allOf: [{ dependentRequired: { text: ["revision"] } }],
  })
  for (const invalid of [undefined, 0, 1.5, -1, "1", null]) {
    const reply = await call("PATCH", `/${id}`, { text: "", revision: invalid })
    expect(reply.status).toBe(400)
    if (invalid === undefined) expect(reply.body.error).toContain("read_doc")
  }
  await expect(tool.run({ id, text: "" })).rejects.toThrow(/read_doc/)
  expect((await call("PATCH", `/${id}`, { title: "Renamed" })).body.doc).toMatchObject({
    text: "Keep",
    revision,
    title: "Renamed",
  })
  expect((await call("PATCH", `/${id}`, { text: "", revision })).status).toBe(200)
})

test("a server without the database writer role advertises view and refuses every Doc mutation", async () => {
  const { db, call } = await setup(false)
  const owner = new DocStore(db)
  const { id, revision } = await owner.create({ title: "Owned", text: "Read only", by: "owner" })
  await owner.close()
  const path = `/${id}`
  expect((await call("GET", path)).body.doc).toMatchObject({ level: "view", text: "Read only" })
  expect((await call("GET", "")).body.docs).toEqual([
    expect.objectContaining({ level: "view", id }),
  ])
  for (const [method, url, body] of [
    ["POST", "", { title: "New" }],
    ["PATCH", path, { text: "Write", revision }],
    ["PATCH", path, { title: "Changed" }],
    ["POST", `${path}/archive`, {}],
    ["POST", `${path}/unarchive`, {}],
    ["POST", `${path}/restore`, { at: 1 }],
    ["DELETE", path, {}],
  ] as const) {
    const response = await call(method, url, body)
    expect(response.status).toBe(403)
    expect(response.body.error).toContain("read-only")
  }
  expect((await call("GET", path)).body.doc.revision).toBe(revision)
})
