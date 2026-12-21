import { afterEach, expect, test } from "bun:test"
import { Gateway } from "../src/gateway/catalog.ts"
import { gatewayCaller, gatewayRoute } from "../src/gateway/http.ts"
import {
  eventsExtension,
  type Fields,
  mirror,
  mirrors,
  modern,
  prefix,
} from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"

const aggregate = "/gw/mcp"
const direct = "/gw/s/alerts/mcp"
const name = "incident.created"
const qualified = `alerts_${name}`
const region = "Québec"
const occurrence = { name, eventId: "fixed", timestamp: "2026-02-19T15:30:00Z", data: { n: 1 } }
const descriptor = {
  name,
  description: "Incident created",
  delivery: ["poll", "push"],
  inputSchema: {
    type: "object",
    properties: {
      severity: { type: "string", enum: ["P1"] },
      region: { type: "string", "x-mcp-header": "Region" },
    },
  },
  payloadSchema: { type: "object", required: ["n"] },
}
const key = prefix + "subscriptionId"
const clean: (() => unknown)[] = []
afterEach(async () => {
  for (const stop of clean.splice(0).reverse()) await stop()
})

async function world() {
  const db = await memoryStore()
  clean.push(() => db.close())
  const seen: { method: string; params: Fields; headers: Headers }[] = []
  const release = Promise.withResolvers<void>()
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { method, id, params } = await req.json()
      const ok = (result: Fields) =>
        Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } })
      if (method === "server/discover")
        return ok({
          supportedVersions: [modern],
          capabilities: { extensions: { [eventsExtension]: {} } },
        })
      if (method === "events/list") return ok({ events: [descriptor] })
      seen.push({ method, params, headers: req.headers })
      if (method === "events/poll")
        return ok({
          cursor: "opaque/next",
          events: [occurrence],
          truncated: false,
          hasMore: true,
          nextPollMs: 11,
        })
      if (method !== "events/stream") return new Response(null, { status: 404 })
      const message = (kind: string, fields: Fields) =>
        new TextEncoder().encode(
          `data: ${JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/events/" + kind,
            params: { ...fields, _meta: { [key]: id } },
          })}\n\n`,
        )
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              message("active", { cursor: "a", truncated: false, heartbeatMs: 30000 }),
            )
          },
          async pull(controller) {
            if (params.cursor === "revoke") await release.promise
            controller.enqueue(message("event", { ...occurrence, cursor: "b" }))
            controller.enqueue(message("heartbeat", { cursor: "c" }))
            if (params.cursor !== "lost")
              controller.enqueue(
                message("terminated", { error: { code: -32024, message: "secret-peer-text" } }),
              )
            controller.close()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  clean.push(() => peer.stop(true))
  const gateway = await Gateway.open(db, { allowLocalHttp: true, origins: () => [] })
  gateway.eventRuntime = {
    gateway,
    db,
    admins: () => [],
    held: () => true,
    connected: () => true,
    target: async () => undefined,
    poke: () => {
      throw new Error("Pass-through must not enqueue")
    },
    abort: () => {
      throw new Error("Pass-through must not retire subscriptions")
    },
  }
  await gateway.registry.save(
    {
      id: "alerts",
      name: "alerts",
      description: "alerts",
      auth: "none",
      mode: "shared",
      url: peer.url.href,
      enabled: true,
    },
    owner.user,
  )
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      return gatewayRoute(
        req,
        gateway,
        gatewayCaller(req, "local", undefined, [], () => undefined),
      )
    },
  })
  clean.push(() => listener.stop(true))
  function post(
    path: string,
    method: string,
    params: Fields = {},
    extra: Fields = {},
    legacy = false,
  ) {
    const headers = legacy ? new Headers() : mirrors(method, params)
    headers.set("accept", "application/json, text/event-stream")
    headers.set("content-type", "application/json")
    for (const [k, v] of Object.entries(extra)) headers.set(k, String(v))
    const _meta = legacy
      ? undefined
      : {
          [prefix + "protocolVersion"]: modern,
          [prefix + "clientCapabilities"]: {},
          private: "no-forward",
        }
    return fetch(new URL(path, listener.url), {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "downstream",
        method,
        params: { ...params, _meta },
      }),
    })
  }
  return { post, seen, release, db }
}

test("Events discovery and poll are modern, route-scoped, and regenerate mirrors without caller metadata", async () => {
  const { post, seen } = await world()
  for (const [path, downstream] of [
    [aggregate, qualified],
    [direct, name],
  ] as const) {
    const discover = await (await post(path, "server/discover")).json()
    expect(discover.result.capabilities.extensions[eventsExtension]).toEqual({})
    const list = await (await post(path, "events/list")).json()
    const names = list.result.events.map((item: Fields) => item.name)
    if (path === direct) expect(names).toEqual([name])
    else expect(names).toEqual([qualified, "lasso.agent.status", "lasso.job.run_status"])
    const params = {
      name: downstream,
      arguments: { region, severity: "P1" },
      maxAgeMs: 600,
      maxEvents: 1,
      cursor: "opaque/start",
    }
    const before = seen.length
    const mismatch = await post(path, "events/poll", params, { "Mcp-Param-Region": "wrong" })
    expect(mismatch.status).toBe(400)
    expect((await mismatch.json()).error.code).toBe(-32020)
    const invalid = await post(path, "events/poll", { ...params, arguments: { severity: "P2" } })
    expect((await invalid.json()).error.code).toBe(-32602)
    expect(seen.length).toBe(before)
    const reply = await post(path, "events/poll", params, {
      "Mcp-Param-Region": mirror(region),
      "X-Private": "no-forward",
    })
    expect((await reply.json()).result).toEqual({
      resultType: "complete",
      events: [{ ...occurrence, name: downstream }],
      cursor: "opaque/next",
      truncated: false,
      hasMore: true,
      nextPollMs: 11,
    })
    const actual = seen[before]!
    expect(actual.headers.get("Mcp-Name")).toBe(name)
    expect(actual.headers.get("Mcp-Param-Region")).toBe(mirror(region))
    expect(actual.headers.has("X-Private")).toBe(false)
    expect(actual.params).toMatchObject({ ...params, name })
    expect(JSON.stringify(actual.params)).not.toContain("no-forward")
  }
  const legacy = await (await post(aggregate, "initialize", {}, {}, true)).json()
  expect(legacy.result.capabilities.extensions?.[eventsExtension]).toBeUndefined()
  expect((await (await post(aggregate, "events/list", {}, {}, true)).json()).error.code).toBe(
    -32601,
  )
  expect((await (await post("/gw/skills/mcp", "events/list")).json()).error.code).toBe(-32601)
  expect(
    (await (await post(aggregate, "events/list", {}, { "x-lasso-terminal": "t1" })).json()).error
      .code,
  ).toBe(-32601)
})

function frames(text: string) {
  return text
    .trim()
    .split("\n\n")
    .map((part) => JSON.parse(part.slice(6)))
}

test("Events SSE translates names and request IDs, completes on termination but not on loss", async () => {
  const { post, seen } = await world()
  const invalid = await post(aggregate, "events/stream", { name: qualified, heartbeatMs: 0 })
  expect((await invalid.json()).error.code).toBe(-32602)
  expect(seen).toEqual([])
  const response = await post(aggregate, "events/stream", { name: qualified })
  expect(response.headers.get("content-type")).toContain("text/event-stream")
  const text = await response.text()
  expect(text).not.toContain("secret-peer-text")
  const [active, event, heartbeat, terminated, final] = frames(text)
  const _meta = { [key]: "downstream" }
  expect(active.params).toEqual({ cursor: "a", truncated: false, heartbeatMs: 30000, _meta })
  expect(event.params).toEqual({ ...occurrence, name: qualified, cursor: "b", _meta })
  expect(heartbeat.params).toEqual({ cursor: "c", _meta })
  expect(terminated.params).toMatchObject({ error: { code: -32024 }, _meta })
  expect(final).toEqual({
    jsonrpc: "2.0",
    id: "downstream",
    result: { resultType: "complete", _meta },
  })
  const lost = frames(await (await post(direct, "events/stream", { name, cursor: "lost" })).text())
  expect(lost.map((f) => f.method)).toEqual([
    "notifications/events/active",
    "notifications/events/event",
    "notifications/events/heartbeat",
  ])
  expect(lost[1].params.name).toBe(name)
})

test("revoking an active Events stream terminates it before the next payload", async () => {
  const { db, post, release } = await world()
  await db.run(
    "UPDATE mcp_event_policy SET policy=?::jsonb WHERE id=1",
    JSON.stringify({
      allowedUrls: [],
      grants: [{ principal: "agent:t1", name: qualified, webhook: false }],
      pollFloorMs: 1000,
    }),
  )
  const stream = await post(
    aggregate,
    "events/stream",
    { name: qualified, cursor: "revoke" },
    { "x-lasso-terminal": "t1" },
  )
  await db.run("UPDATE mcp_event_policy SET policy=jsonb_set(policy, '{grants}', '[]') WHERE id=1")
  release.resolve()
  const messages = frames(await stream.text())
  expect(messages.map((m) => m.method)).toEqual([
    "notifications/events/active",
    "notifications/events/terminated",
    undefined,
  ])
  expect(messages[1].params.error.code).toBe(-32024)
  expect(messages[2].result.resultType).toBe("complete")
})
