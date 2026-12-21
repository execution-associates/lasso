import { test, expect } from "bun:test"
import { Gateway } from "../src/gateway/catalog.ts"
import { eventsExtension, modern, prefix } from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"
import { nativePoll, pruneNative } from "../src/gateway/events/native.ts"
import { consume } from "../src/gateway/events/source.ts"
import { insert, get } from "../src/gateway/events/store.ts"
import type { Runtime } from "../src/gateway/events/model.ts"
import { sourceGeneration } from "../src/gateway/events/policy.ts"
import { listEvents } from "../src/gateway/events/catalog.ts"

test("native replay advances over nonmatches, stops before a match and reports pruning and age gaps", async () => {
  const db = await memoryStore()
  try {
    const name = "lasso.job.run_status"
    const poll = (cursor: string | null, maxAgeMs?: number) =>
      nativePoll(
        { db },
        {
          name,
          arguments: { jobId: "j" },
          cursor,
          maxEvents: 1,
          ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
        },
      )
    const start = await poll(null)
    for (const jobId of ["j", "k", "j"])
      await db.run(
        "SELECT mcp_emit(?,?)",
        name,
        JSON.stringify({ jobId, runId: "r", status: "running" }),
      )
    expect((await poll(null)).events).toEqual([])
    const first = await poll(start.cursor)
    expect(first.events.map((e) => e.eventId)).toEqual(["native:1"])
    expect(first.hasMore).toBe(true)
    expect((await poll(first.cursor)).events.map((e) => e.eventId)).toEqual(["native:3"])
    await expect(nativePoll({ db }, { name, cursor: first.cursor })).rejects.toMatchObject({
      code: -32602,
    })
    await expect(poll("garbage")).rejects.toMatchObject({ code: -32602 })
    await db.run("UPDATE mcp_native_events SET occurred_at=1 WHERE seq=1")
    expect(await poll(start.cursor, 10000)).toMatchObject({
      truncated: true,
      events: [],
      hasMore: true,
    })
    await pruneNative(db)
    const gap = await poll(start.cursor)
    expect(gap.truncated).toBe(true)
    expect((await poll(gap.cursor)).events[0]?.eventId).toBe("native:3")
  } finally {
    await db.close()
  }
})

const incident = {
  name: "incident.created",
  description: "An incident opened",
  delivery: ["poll", "push", "webhook"],
  inputSchema: {
    type: "object",
    properties: { severity: { type: "string", enum: ["P1"], "x-mcp-header": "Severity" } },
  },
  payloadSchema: { type: "object" },
}

test("catalog pagination binds the route, principal and current policy revision", async () => {
  const db = await memoryStore()
  const types = Array.from({ length: 101 }, (_, i) => ({
    ...incident,
    name: `incident.${String(i).padStart(3, "0")}`,
  }))
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { id, method } = await request.json()
      return Response.json({
        id,
        jsonrpc: "2.0",
        result: {
          resultType: "complete",
          ...(method === "server/discover"
            ? {
                supportedVersions: [modern],
                capabilities: { extensions: { [eventsExtension]: {} } },
              }
            : { events: types }),
        },
      })
    },
  })
  const gateway = await Gateway.open(db, { origins: () => [], allowLocalHttp: true })
  try {
    await gateway.registry.save(
      {
        id: "peer",
        name: "peer",
        description: "",
        url: peer.url.href,
        enabled: true,
        auth: "none",
        mode: "shared",
      },
      owner.user,
    )
    const rt: Runtime = {
      db,
      gateway,
      held: () => true,
      connected: () => true,
      admins: () => ["a@example.com"],
      target: async () => undefined,
      poke() {},
      abort() {},
    }
    const page = await listEvents(rt, owner, undefined, "peer")
    expect(page.events).toHaveLength(100)
    expect((await listEvents(rt, owner, page.nextCursor, "peer")).events).toMatchObject([
      { name: "incident.100", delivery: ["push", "poll"] },
    ])
    await expect(listEvents(rt, owner, page.nextCursor)).rejects.toMatchObject({ code: -32602 })
    await expect(
      listEvents(rt, { ...owner, access: true, email: "a@example.com" }, page.nextCursor, "peer"),
    ).rejects.toMatchObject({ code: -32602 })
    await db.run("UPDATE mcp_event_policy SET revision=revision+1")
    await expect(listEvents(rt, owner, page.nextCursor, "peer")).rejects.toMatchObject({
      code: -32602,
    })
  } finally {
    gateway.stop()
    await peer.stop(true)
    await db.close()
  }
})

test("managed poll drains immediately, persists quiet positions and honors the floor", async () => {
  const db = await memoryStore()
  const cursors: unknown[] = []
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { id, method, params } = await request.json()
      const reply = (value: object) =>
        Response.json({ id, jsonrpc: "2.0", result: { resultType: "complete", ...value } })
      if (method === "server/discover")
        return reply({
          supportedVersions: [modern],
          capabilities: { extensions: { [eventsExtension]: {} } },
        })
      if (method === "events/list") return reply({ events: [incident] })
      expect(request.headers.get("Mcp-Param-Severity")).toBe("P1")
      expect(request.headers.get("Mcp-Name")).toBe(incident.name)
      cursors.push(params.cursor)
      const event = {
        eventId: "id",
        name: incident.name,
        data: {},
        timestamp: new Date().toISOString(),
      }
      return reply({
        events: params.cursor === null ? [] : [event, event],
        cursor: `c${cursors.length}`,
        truncated: false,
        hasMore: cursors.length === 1,
        nextPollMs: 2,
      })
    },
  })
  const gateway = await Gateway.open(db, { origins: () => [], allowLocalHttp: true })
  try {
    await gateway.registry.save(
      {
        id: "peer",
        name: "peer",
        description: "",
        url: peer.url.href,
        enabled: true,
        auth: "none",
        mode: "shared",
      },
      owner.user,
    )
    const target = { kind: "bot" as const, name: "test", id: "b1" }
    const rt: Runtime = {
      db,
      gateway,
      held: () => true,
      connected: () => true,
      admins: () => [],
      target: async () => target,
      poke() {},
      abort() {},
    }
    await db.run(
      "UPDATE mcp_event_policy SET policy=?",
      JSON.stringify({
        allowedUrls: [],
        grants: [{ principal: "bot:test", name: "peer_" + incident.name, webhook: false }],
        pollFloorMs: 60000,
      }),
    )
    const sub = await insert(rt, {
      id: "poll",
      owner: owner.user,
      caller: owner,
      server: "peer",
      source_generation: await sourceGeneration(rt, "peer"),
      name: incident.name,
      args: { severity: "P1" },
      mode: "poll",
      requested: "poll",
      max_age: null,
      target,
      cursor: null,
      expires: null,
    })
    const now = Date.now()
    await consume(rt, sub, AbortSignal.timeout(10000))
    expect(cursors).toEqual([null, "c1"])
    const row = await get(rt, "poll")
    expect(row?.cursor).toBe("c2")
    expect(row?.due).toBeGreaterThanOrEqual(now + 60000)
    expect(await db.all("SELECT event_id FROM mcp_event_items")).toEqual([{ event_id: "id" }])
  } finally {
    gateway.stop()
    await peer.stop(true)
    await db.close()
  }
})

test("modern catalog is lazy, rejects loops without caching partial pages and validates before sending", async () => {
  const db = await memoryStore()
  let loop = true,
    pages = 0,
    sent = 0
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, method, params } = await req.json()
      const reply = (result: unknown) =>
        Response.json({
          jsonrpc: "2.0",
          id,
          result: { resultType: "complete", ...(result as object) },
        })
      if (method === "server/discover") {
        expect(params._meta[prefix + "clientCapabilities"].extensions[eventsExtension]).toEqual({})
        return reply({
          supportedVersions: [modern],
          serverInfo: { name: "peer", version: "1" },
          capabilities: { extensions: { [eventsExtension]: {} } },
        })
      }
      if (method === "events/list") {
        pages++
        if (params.cursor === undefined) return reply({ events: [incident], nextCursor: "opaque" })
        return reply(
          loop
            ? { events: [], nextCursor: "opaque" }
            : {
                events: [
                  { ...incident, name: "other" },
                  { ...incident, name: "bad", delivery: [] },
                ],
              },
        )
      }
      sent++
      return reply({})
    },
  })
  const gateway = await Gateway.open(db, { origins: () => [], allowLocalHttp: true })
  try {
    await gateway.registry.save(
      {
        id: "peer",
        name: "peer",
        description: "",
        url: peer.url.href,
        enabled: true,
        auth: "none",
        mode: "shared",
      },
      owner.user,
    )
    await gateway.catalog(gateway.registry.get("peer"), owner.user)
    expect(pages).toBe(0)
    await expect(gateway.events(owner, "peer")).rejects.toThrow("Repeated")
    loop = false
    expect((await gateway.events(owner, "peer")).map((t) => t.name)).toEqual([
      incident.name,
      "other",
    ])
    await expect(
      gateway.eventRequest(owner, "peer", incident.name, { severity: "P2" }, async (client) =>
        client.call("events/poll", {}, AbortSignal.timeout(1000)),
      ),
    ).rejects.toMatchObject({ code: -32602 })
    expect(pages).toBe(4)
    expect(sent).toBe(0)
  } finally {
    gateway.stop()
    await peer.stop(true)
    await db.close()
  }
})
