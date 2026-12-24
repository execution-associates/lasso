import { expect, test } from "bun:test"
import { createHmac, randomBytes } from "node:crypto"
import { Gateway } from "../src/gateway/catalog.ts"
import { receive, subscribe, unsubscribe } from "../src/gateway/events/inbound.ts"
import { secretKey, type Runtime } from "../src/gateway/events/model.ts"
import { sourceGeneration } from "../src/gateway/events/policy.ts"
import { sign, validSecret } from "../src/gateway/events/signature.ts"
import { get, insert, remove } from "../src/gateway/events/store.ts"
import { eventsExtension, modern } from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { readSecret } from "../src/secrets.ts"
import { memoryStore } from "../src/store.ts"

test("Standard Webhooks signs bytes with the decoded key and rejects noncanonical secrets", () => {
  for (const size of [23, 24, 32, 64, 65]) {
    const key = randomBytes(size)
    const secret = `whsec_${key.toString("base64")}`
    expect(validSecret(secret)).toBe(size >= 24 && size <= 64)
    expect(validSecret(secret + "!")).toBe(false)
    expect(validSecret(secret.slice(6))).toBe(false)
    const bytes = Buffer.from([0xff, 0x00, 0x0a])
    const digest = createHmac("sha256", key)
      .update(Buffer.concat([Buffer.from("msg_a.123."), bytes]))
      .digest("base64")
    expect(sign(secret, "msg_a", "123", bytes)).toBe(`v1,${digest}`)
  }
})

test("a webhook binds before activation, deduplicates signed deliveries, renews and cleans up", async () => {
  const db = await memoryStore()
  const gateway = await Gateway.open(db, { origins: () => [], allowLocalHttp: true })
  const admin = "admin@example.org"
  const rt: Runtime = {
    db,
    gateway,
    admins: () => [admin],
    held: () => true,
    connected: () => true,
    target: async () => undefined,
    poke() {},
    abort() {},
  }
  const name = "incident.created"
  const event = {
    name,
    timestamp: "2026-01-01T00:00:00Z",
    eventId: "i1",
    data: { code: 1 },
    cursor: "one",
  }
  const target = "https://client.example/hook"
  const grant = Date.now() + 3_600_000
  const calls: {
    method: string
    delivery: { secret?: string; url: string }
    cursor: string | null
    mirror: string | null
  }[] = []
  let challenge: unknown, early: number | undefined
  const post = (
    id: string,
    value: unknown,
    options: { offset?: number; extra?: string; subscription?: string } = {},
  ) => {
    const { secret, url } = calls[0]!.delivery
    const body = JSON.stringify(value, null, 2)
    const time = String(Math.floor(Date.now() / 1000) + (options.offset ?? 0))
    const mac = sign(secret!, id, time, Buffer.from(body))
    const request = new Request(url, {
      method: "POST",
      body: body + (options.extra ?? ""),
      headers: {
        "Content-Type": "application/json",
        "X-MCP-Subscription-Id": options.subscription ?? "sub_peer",
        "webhook-id": id,
        "webhook-timestamp": time,
        "webhook-signature": `v1,wrong ${mac}`,
      },
    })
    return receive(rt, request, new URL(url).pathname.split("/").at(-1)!)
  }
  const verification = { type: "verification", challenge: "once" }
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, method, params } = await req.json()
      const reply = (result: object) =>
        Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } })
      if (method === "server/discover")
        return reply({
          supportedVersions: [modern],
          serverInfo: { name: "peer", version: "1" },
          capabilities: { extensions: { [eventsExtension]: {} } },
        })
      if (method === "events/list")
        return reply({
          events: [
            {
              name,
              description: "Incidents",
              delivery: ["webhook"],
              inputSchema: {
                type: "object",
                properties: { severity: { type: "string", "x-mcp-header": "Severity" } },
              },
              payloadSchema: { type: "object", required: ["code"] },
            },
          ],
        })
      calls.push({
        method,
        delivery: params.delivery,
        cursor: params.cursor,
        mirror: req.headers.get("Mcp-Param-Severity"),
      })
      if (method === "events/unsubscribe") return reply({})
      if (calls.length === 1) {
        challenge = await (await post("msg_verification_a", verification)).json()
        early = (await post("msg_a", event)).status
      }
      return reply({
        id: "sub_peer",
        cursor: calls.length === 1 ? "first" : "quiet",
        truncated: false,
        refreshBefore: new Date(grant).toISOString(),
        deliveryStatus: { active: false, lastError: "timeout" },
      })
    },
  })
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
    await db.run(
      "UPDATE mcp_event_policy SET policy=?",
      JSON.stringify({
        callbackOrigin: "https://throne.example",
        allowedUrls: [target],
        grants: [],
        pollFloorMs: 1000,
      }),
    )
    const sub = await insert(rt, {
      id: "local",
      owner: admin,
      caller: { ...owner, access: true, email: admin },
      server: "peer",
      source_generation: await sourceGeneration(rt, "peer"),
      name,
      args: { severity: "P1" },
      mode: "webhook",
      requested: "auto",
      max_age: 5000,
      cursor: null,
      expires: grant,
      target: { kind: "webhook", url: target, name: "peer_incident.created" },
    })
    const signal = AbortSignal.timeout(10000)
    const due = await subscribe(rt, sub, signal)
    expect(challenge).toEqual({ challenge: "once" })
    expect(early).toBe(503)
    expect(grant - due).toBeGreaterThan(700000)
    expect(grant - due).toBeLessThanOrEqual(720001)
    expect(calls[0]?.delivery.url).toMatch(
      /^https:\/\/throne\.example\/hooks\/mcp-events\/[a-zA-Z0-9_-]{43}$/,
    )
    expect(validSecret(calls[0]!.delivery.secret!)).toBe(true)
    expect((await post("msg_verification_b", verification)).status).toBe(204)
    expect((await post("msg_a", event, { extra: " " })).status).toBe(401)
    expect((await post("msg_a", event, { offset: -301 })).status).toBe(401)
    expect((await post("msg_a", event, { offset: 310 })).status).toBe(401)
    expect((await post("msg_a", event, { subscription: "other" })).status).toBe(401)
    expect((await post("msg_a", "a".repeat(256 * 1024))).status).toBe(413)
    expect((await get(rt, sub.id))?.cursor).toBe("first")
    expect((await post("msg_a", event)).status).toBe(204)
    expect((await post("msg_b", { ...event, cursor: "older" })).status).toBe(204)
    expect((await post("msg_a", event)).status).toBe(204)
    const refresh = (await get(rt, sub.id))!
    expect(refresh.cursor).toBe("older")
    expect(await db.all("SELECT event_id FROM mcp_event_items WHERE kind='event'")).toEqual([
      { event_id: "i1" },
    ])
    await subscribe(rt, refresh, signal)
    expect(calls[1]?.cursor).toBe("older")
    expect(calls[1]?.delivery).toEqual(calls[0]?.delivery)
    expect(await get(rt, sub.id)).toMatchObject({
      cursor: "quiet",
      ack_cursor: "first",
      upstream_status: { active: false, lastError: "timeout" },
    })
    expect((await post("msg_gap_c", { type: "gap", cursor: "boundary" })).status).toBe(204)
    expect((await get(rt, sub.id))?.cursor).toBe("boundary")
    const termination = { type: "terminated", error: { code: -32024, message: "denied" } }
    expect((await post("msg_terminated_d", termination)).status).toBe(204)
    expect((await post("msg_terminated_d", termination)).status).toBe(204)
    const blocked = (await get(rt, sub.id))!
    expect(blocked.state).toBe("blocked")
    await remove(rt, blocked)
    expect((await post("msg_after", event)).status).toBe(404)
    await unsubscribe(rt, (await get(rt, sub.id))!, signal)
    expect(calls[2]?.method).toBe("events/unsubscribe")
    expect(calls[2]?.delivery).toEqual({ url: calls[0]?.delivery.url })
    expect(calls.map((call) => call.mirror)).toEqual(["P1", "P1", "P1"])
    expect(await get(rt, sub.id)).toBeUndefined()
    expect(await readSecret(db, secretKey(sub.id, "in"))).toBeUndefined()
  } finally {
    gateway.stop()
    await peer.stop(true)
    await db.close()
  }
})
