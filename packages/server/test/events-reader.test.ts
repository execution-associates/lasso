import { afterEach, expect, test } from "bun:test"
import { Gateway } from "../src/gateway/catalog.ts"
import type { Runtime } from "../src/gateway/events/model.ts"
import { poll, stream } from "../src/gateway/events/reader.ts"
import { eventsExtension, type Fields, modern, prefix, RpcError } from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"

const clean: (() => unknown)[] = []
afterEach(async () => {
  for (const close of clean.splice(0)) await close()
})

const name = "incident.created"
const item = { name, timestamp: "2026-02-19T15:30:00Z", data: { code: 42 }, eventId: "e" }
const active = { cursor: "a", truncated: false, heartbeatMs: 30000 }
const end = { error: { code: -32024, message: "secret", data: { reason: "secret" } } }
const notification = "notifications/events/"
const deadline = () => AbortSignal.timeout(4000)

async function setup() {
  const db = await memoryStore()
  clean.push(() => db.close())
  const peer = {
    frames: [] as [string, Fields][],
    lists: 0,
    streams: 0,
    payloadType: "string",
    hold: false,
    poll: {} as Fields,
    requests: [] as Fields[],
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { method, params, id } = await req.json()
      const reply = (value: Fields) =>
        Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...value } })
      switch (method) {
        case "server/discover":
          return reply({
            supportedVersions: [modern],
            capabilities: { extensions: { [eventsExtension]: {} } },
          })
        case "events/list":
          peer.lists++
          return reply({
            events: [
              {
                name,
                description: "incident",
                delivery: ["push", "poll"],
                inputSchema: { type: "object" },
                payloadSchema: { type: "object", properties: { code: { type: peer.payloadType } } },
              },
            ],
          })
        case "events/poll":
          peer.requests.push(params)
          return reply(peer.poll)
        case "events/stream": {
          peer.streams++
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const [kind, fields] of peer.frames) {
                const frame = {
                  jsonrpc: "2.0",
                  method: notification + kind,
                  params: {
                    ...fields,
                    _meta: { [prefix + "subscriptionId"]: id, private: "secret" },
                  },
                }
                controller.enqueue(Buffer.from(`data: ${JSON.stringify(frame)}\n\n`))
              }
              if (!peer.hold) controller.close()
            },
          })
          return new Response(body, { headers: { "Content-Type": "text/event-stream" } })
        }
        default:
          return new Response(null, { status: 404 })
      }
    },
  })
  clean.unshift(() => server.stop(true))
  const gateway = await Gateway.open(db, { allowLocalHttp: true, origins: () => [] })
  await gateway.registry.save(
    {
      name: "peer",
      id: "peer",
      description: "Events",
      url: server.url.origin + "/mcp",
      enabled: true,
      auth: "none",
      mode: "shared",
    },
    owner.user,
  )
  const rt: Runtime = {
    db,
    gateway,
    admins: () => [],
    held: () => true,
    target: async () => undefined,
    connected: () => true,
    poke() {},
    abort() {},
  }
  return { peer, rt }
}

test("poll validates the same batch after schema refresh and only exposes its response cursor", async () => {
  const { peer, rt } = await setup()
  await rt.gateway.events(owner, "peer")
  peer.payloadType = "integer"
  peer.poll = {
    cursor: "batch",
    truncated: false,
    hasMore: true,
    nextPollMs: 6000,
    events: [{ ...item, cursor: "unsafe", _meta: { private: "secret" } }],
  }
  const result = await poll(
    rt,
    owner,
    "peer",
    { name, cursor: "old", maxAgeMs: 0, maxEvents: 1 },
    deadline(),
  )
  expect(result).toEqual({ ...peer.poll, resultType: "complete", events: [item] })
  expect(peer.lists).toBe(2)
  expect(peer.requests).toHaveLength(1)
  expect(peer.requests[0]).toMatchObject({ name, cursor: "old", maxAgeMs: 0, maxEvents: 1 })
  peer.poll = { events: [], truncated: true, hasMore: false, nextPollMs: 0 }
  expect(await poll(rt, owner, "peer", { name }, deadline())).toMatchObject({
    cursor: null,
    truncated: false,
  })
})

test("push serializes gap, quiet and event positions; termination does not wait for a final result", async () => {
  const { peer, rt } = await setup()
  peer.hold = true
  peer.frames = [
    ["active", active],
    ["heartbeat", {}],
    ["active", { ...active, truncated: true, cursor: "b" }],
    ["event", { ...item, cursor: "c" }],
    ["terminated", end],
  ]
  const seen: Fields[] = []
  await stream(rt, owner, "peer", { name }, deadline(), async (method, fields) => {
    if (method === notification + "active") peer.payloadType = "integer"
    seen.push(fields)
  })
  expect(seen.slice(0, 4)).toEqual([
    active,
    { cursor: null },
    { ...active, truncated: true, cursor: "b" },
    { ...item, cursor: "c" },
  ])
  expect(seen[4]).toMatchObject({ error: { code: -32024 } })
  expect(JSON.stringify(seen)).not.toContain("secret")
  expect(peer.lists).toBe(2)
  expect(peer.streams).toBe(1)
})

test("rejects push without active and does not reopen on a consumer's retryable error", async () => {
  const { peer, rt } = await setup()
  const seen: string[] = []
  peer.frames = [["heartbeat", { cursor: "unsafe" }]]
  await expect(
    stream(rt, owner, "peer", { name }, deadline(), async (method) => {
      seen.push(method)
    }),
  ).rejects.toMatchObject({ code: -32026 })
  expect(seen).toEqual([])
  peer.frames = [
    ["active", active],
    ["terminated", end],
  ]
  const error = new RpcError(-32023, "Subscription removed")
  await expect(
    stream(rt, owner, "peer", { name }, deadline(), async (method) => {
      seen.push(method)
      if (method === notification + "terminated") throw error
    }),
  ).rejects.toBe(error)
  expect(peer.streams).toBe(2)
  expect(seen).toEqual([notification + "active", notification + "terminated"])
})

test("a bad occurrence never advances or restarts an open stream", async () => {
  const { peer, rt } = await setup()
  peer.frames = [
    ["active", active],
    ["event", item],
    ["heartbeat", { cursor: "unsafe" }],
  ]
  const seen: string[] = []
  await expect(
    stream(rt, owner, "peer", { name }, deadline(), async (method) => {
      seen.push(method)
    }),
  ).rejects.toMatchObject({ code: -32026 })
  expect(seen).toEqual([notification + "active"])
  expect(peer.streams).toBe(1)
  expect(peer.lists).toBe(2)
})

test("forbidden differs from a silent peer and is checked before the next frame", async () => {
  const { peer, rt } = await setup()
  const caller = { ...owner, access: true, email: "admin@example.com" }
  rt.admins = () => [caller.email]
  peer.frames = [
    ["active", active],
    ["heartbeat", { cursor: "b" }],
  ]
  const seen: string[] = []
  await expect(
    stream(rt, caller, "peer", { name }, deadline(), async (method) => {
      seen.push(method)
      rt.admins = () => []
    }),
  ).rejects.toMatchObject({ code: -32024 })
  expect(seen).toEqual([notification + "active"])
  peer.hold = true
  peer.frames = [["active", { ...active, heartbeatMs: 20 }]]
  await expect(stream(rt, owner, "peer", { name }, deadline(), async () => {})).rejects.toThrow(
    "Event stream silent",
  )
})

test("native push starts before replay and every event cursor is independently resumable", async () => {
  const { rt } = await setup()
  const name = "lasso.agent.status"
  const { cursor } = await poll(rt, owner, null, { name }, deadline())
  for (const state of ["idle", "working"])
    await rt.db.run(
      "SELECT mcp_emit(?,?)",
      name,
      JSON.stringify({ address: "a", createdMs: 1, state }),
    )
  const seen: Fields[] = []
  const disconnect = new RpcError(-32023, "Disconnected")
  await expect(
    stream(
      rt,
      owner,
      null,
      { name, cursor, heartbeatMs: 1 },
      deadline(),
      async (method, fields) => {
        seen.push(fields)
        if (method === notification + "event") throw disconnect
      },
    ),
  ).rejects.toBe(disconnect)
  expect(seen[0]).toEqual({ cursor, truncated: false, heartbeatMs: 5000 })
  expect(seen[1]).toMatchObject({ data: { state: "idle" } })
  const next = await poll(rt, owner, null, { name, cursor: String(seen[1]!.cursor) }, deadline())
  expect(next.events.map((e) => e.data.state)).toEqual(["working"])
})
