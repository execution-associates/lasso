import assert from "node:assert/strict"
import type { ListEventsResult, PollEventsResult } from "../src/gateway/events/beta/schema.ts"
import { mcpHeaders, modern, modernParams } from "@throne/protocol"
import { eventsExtension } from "../src/gateway/protocol.ts"
import type { System } from "./system.ts"

const aggregate = "/gw/mcp"
const direct = "/gw/s/alerts/mcp"
const jobStatus = "lasso.job.run_status"
const agentStatus = "lasso.agent.status"

interface RequestOptions {
  path?: string
  headers?: Record<string, string>
  legacy?: boolean
  error?: number
}

export async function wireJourney(s: System, address: string, block: () => Promise<void>) {
  let id = 0
  async function rpc<T>(
    method: string,
    params: Record<string, unknown>,
    { path = aggregate, headers, legacy, error }: RequestOptions = {},
  ) {
    const requestId = ++id
    const wireHeaders = mcpHeaders(method, params)
    if (legacy) {
      wireHeaders.set("MCP-Protocol-Version", "2025-11-25")
      wireHeaders.delete("Mcp-Method")
    }
    for (const [key, value] of Object.entries(headers ?? {})) wireHeaders.set(key, value)
    const response = await fetch(s.base + path, {
      method: "POST",
      headers: wireHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: requestId,
        method,
        params: legacy ? params : modernParams(params, { name: "wire-journey", version: "1" }),
      }),
      signal: AbortSignal.timeout(10000),
    })
    const reply = (await response.json()) as {
      id: number
      error?: { code: number; message: string }
      result?: T & { resultType: string }
    }
    assert.equal(response.status, error === -32020 || error === -32022 ? 400 : 200)
    assert.equal(reply.id, requestId)
    assert.equal(
      reply.error?.code,
      error,
      `${path} ${method}: ${reply.error?.message ?? "success"}`,
    )
    if (error === undefined) assert.equal(reply.result?.resultType, "complete")
    return reply.result
  }

  for (const path of [direct, aggregate]) {
    const discovery = await rpc<{
      supportedVersions: string[]
      capabilities: { extensions: Record<string, unknown> }
    }>("server/discover", {}, { path })
    assert.deepEqual(discovery?.supportedVersions, [modern])
    assert.deepEqual(discovery?.capabilities.extensions[eventsExtension], {})
    const list = await rpc<ListEventsResult>("events/list", {}, { path })
    assert.ok(list)
    // Both pages from the peer, and native events only on the aggregate route.
    assert.deepEqual(
      list.events.map((event) => event.name),
      path === direct
        ? ["incident.created", "other.created"]
        : ["alerts_incident.created", "alerts_other.created", agentStatus, jobStatus],
    )
    for (const event of list.events) assert.deepEqual(event.delivery.sort(), ["poll", "push"])
    await rpc("events/list", {}, { path, legacy: true, error: -32022 })
    if (path === aggregate) {
      // An agent takes the events of the servers it may use; strictly, only what it is granted.
      const headers = { "x-throne-terminal": address }
      const open = await rpc<ListEventsResult>("events/list", {}, { path, headers })
      assert.equal(open?.events.length, 4)
      await s.tool("set_mcp_event_policy", {
        allowedUrls: [],
        grants: [],
        agentsDefault: "custom",
        botsDefault: "custom",
      })
      await rpc("events/list", {}, { path, headers, error: -32601 })
    }

    const name = path === direct ? "incident.created" : "alerts_incident.created"
    const params = { name, arguments: { severity: "P1" }, cursor: null }
    const headers = { "Mcp-Param-Severity": "P1" }
    await rpc(
      "events/poll",
      { ...params, arguments: { severity: "P2" } },
      { path, headers: { "Mcp-Param-Severity": "P2" }, error: -32602 },
    )
    const mismatches: Record<string, string>[] = [
      { ...headers, "Mcp-Name": "wrong" },
      { "Mcp-Param-Severity": "P2" },
      { ...headers, "Mcp-Param-Extra": "P1" },
      {},
    ]
    for (const mismatch of mismatches)
      await rpc("events/poll", params, { path, headers: mismatch, error: -32020 })
    const page = await rpc<PollEventsResult>("events/poll", params, { path, headers })
    assert.deepEqual(page?.events, [])
    assert.equal(page?.cursor, "ready")
  }

  async function poll(name: string, args: Record<string, string>, cursor: string | null) {
    const page = await rpc<PollEventsResult>("events/poll", { name, arguments: args, cursor })
    assert.ok(page?.cursor)
    assert.equal(page.truncated, false)
    assert.equal(page.hasMore, false)
    if (cursor === null) assert.deepEqual(page.events, [])
    for (const event of page.events) {
      assert.equal(event.name, name)
      assert.match(event.eventId, /^native:\d+$/)
    }
    return page
  }

  const { job } = await s.tool<{ job: { id: string } }>("create_job", {
    name: "event source",
    code: `import { job } from "throne/jobs"
export default job({ async run() { return { privateOutput: "not event metadata" } } })`,
  })
  const filter = { jobId: job.id }
  const start = await poll(jobStatus, filter, null)
  const { run } = await s.tool<{ run: { id: string } }>("run_job", { job: job.id })
  const ended = await s.until(async () => {
    const { run: current } = await s.tool<{ run: { status: string } }>("get_run", { run: run.id })
    return current.status === "succeeded" || current.status === "failed"
      ? current.status
      : undefined
  }, "the event source job to finish")
  assert.equal(ended, "succeeded")
  const history = await poll(jobStatus, filter, start.cursor)
  const statuses = history.events.map(({ data }) => {
    assert.deepEqual(data, { jobId: job.id, runId: run.id, status: data.status })
    return data.status
  })
  assert.deepEqual(
    statuses.filter((status) => status === "queued" || status === "succeeded"),
    ["queued", "succeeded"],
  )
  assert.equal(new Set(history.events.map((event) => event.eventId)).size, history.events.length)
  assert.deepEqual((await poll(jobStatus, filter, history.cursor)).events, [])
  await poll(jobStatus, filter, null)

  await rpc(
    "events/poll",
    { name: agentStatus, arguments: { address }, cursor: history.cursor },
    { error: -32602 },
  )
  const before = await poll(agentStatus, { address }, null)
  await block()
  await s.until(async () => {
    const page = await poll(agentStatus, { address }, before.cursor)
    for (const { data } of page.events) {
      assert.equal(data.address, address)
      assert.ok(Number.isSafeInteger(data.createdMs))
    }
    return page.events.some(({ data }) => data.state === "blocked")
  }, "the blocked agent status event")
}
