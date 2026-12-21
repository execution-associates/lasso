import { expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { Gateway } from "../src/gateway/catalog.ts"
import { resolveOffer } from "../src/gateway/events/catalog.ts"
import { secretKey, type Runtime } from "../src/gateway/events/model.ts"
import { abortOutbound, deliver, register, unregister } from "../src/gateway/events/outbound.ts"
import { verify } from "../src/gateway/events/signature.ts"
import { consume } from "../src/gateway/events/source.ts"
import { get, purge } from "../src/gateway/events/store.ts"
import { Supervisor } from "../src/gateway/events/supervisor.ts"
import { modern } from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { readSecret } from "../src/secrets.ts"
import { memoryStore } from "../src/store.ts"
import { receiver } from "./events-receiver.ts"

const name = "lasso.job.run_status"
const admin = { ...owner, access: true, email: "example@example.org" }
const _meta = {
  "io.modelcontextprotocol/protocolVersion": modern,
  "io.modelcontextprotocol/clientCapabilities": {},
}
const signingKey = () => `whsec_${randomBytes(32).toString("base64")}`

async function setup(url: string, run: (rt: Runtime) => Promise<void>) {
  const db = await memoryStore()
  const gateway = await Gateway.open(db, { origins: () => [] })
  const rt: Runtime = {
    db,
    gateway,
    admins: () => [admin.email],
    held: () => true,
    connected: () => true,
    target: async () => undefined,
    poke() {},
    abort(id) {
      supervisor.abort(id)
      abortOutbound(id)
    },
  }
  const supervisor = new Supervisor(rt, consume)
  try {
    await db.run(
      "UPDATE mcp_event_policy SET policy=?",
      JSON.stringify({ allowedUrls: [url], grants: [], pollFloorMs: 1000 }),
    )
    supervisor.start()
    await run(rt)
  } finally {
    await supervisor.stop()
    gateway.stop()
    await db.close()
  }
}

// The real supervisor runs against Postgres and the platform clock; wait for
// its committed checkpoint or TTL cleanup, not a fixed number of timer ticks.
async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 4000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Expected event checkpoint")
    await Bun.sleep(25)
  }
}

test("webhook refresh rotates keys without rewinding, retries keep IDs and crossing a 413 barrier signals a gap", async () => {
  const first = signingKey(),
    second = signingKey()
  const requests: { id: string; event: string; cursor: unknown; old: boolean; current: boolean }[] =
    []
  await receiver(
    async (request) => {
      const bytes = new Uint8Array(await request.arrayBuffer())
      const payload = JSON.parse(Buffer.from(bytes).toString())
      const id = request.headers.get("webhook-id")!
      const event = payload.type ?? payload.data.runId
      requests.push({
        id,
        event,
        cursor: payload.cursor,
        old: verify(first, request.headers, bytes) === id,
        current: verify(second, request.headers, bytes) === id,
      })
      if (event === "verification") return Response.json({ challenge: payload.challenge })
      if (event === "first" && requests.filter((r) => r.event === event).length === 1)
        return new Response(null, { status: 503 })
      return new Response(null, { status: event === "large" ? 413 : 204 })
    },
    (url) =>
      setup(url, async (rt) => {
        const { db } = rt
        const offer = await resolveOffer(rt, admin, name)
        const params = {
          name,
          _meta,
          arguments: { jobId: "job" },
          delivery: { mode: "webhook" as const, url, secret: first },
          ttlMs: 1,
        }
        const start = Date.now()
        const [initial, duplicate] = await Promise.all([
          register(rt, admin, offer, params),
          register(rt, admin, offer, params),
        ])
        const id = String(initial.id)
        expect(duplicate.id).toBe(id)
        expect(Date.parse(String(initial.refreshBefore))).toBeGreaterThanOrEqual(start + 60_000)
        expect(initial.cursor).toBeString()
        expect(requests.map((r) => [r.event, r.old])).toEqual([["verification", true]])
        await db.tx(async () => {
          for (const runId of ["first", "large", "third"])
            await db.run(
              "SELECT mcp_emit(?,?)",
              name,
              JSON.stringify({ jobId: "job", runId, status: "queued" }),
            )
        })
        await until(
          async () =>
            (
              await db.get<{ n: number }>(
                "SELECT count(*) AS n FROM mcp_event_items WHERE kind='event'",
              )
            )?.n === 3,
        )
        const live = await get(rt, id)
        expect(live?.cursor).not.toBe(initial.cursor)
        const rotated = {
          ...params,
          delivery: { ...params.delivery, secret: second },
          cursor: null,
          ttlMs: null,
        }
        const refresh = await register(rt, admin, offer, rotated)
        expect(refresh.id).toBe(id)
        expect(refresh.cursor).toBe(initial.cursor)
        expect(Date.parse(String(refresh.refreshBefore))).toBeGreaterThanOrEqual(start + 86_400_000)
        const signal = new AbortController().signal
        await deliver(rt, signal)
        expect(
          requests
            .slice(1)
            .map((r) => r.event)
            .sort(),
        ).toEqual(["first", "large", "third"])
        for (const entry of requests.slice(1)) {
          expect(entry.cursor).toBe(initial.cursor)
          expect(entry.old && entry.current).toBe(true)
        }
        expect((await register(rt, admin, offer, rotated)).cursor).toBe(initial.cursor)
        await db.run("UPDATE mcp_event_subscriptions SET previous_until=1 WHERE id=?", id)
        await purge(rt)
        expect(await readSecret(db, secretKey(id, "out"))).toBeUndefined()
        await db.run("UPDATE mcp_event_items SET due=0 WHERE subscription=?", id)
        await deliver(rt, signal)
        const retries = requests.filter((r) => r.event === "first")
        expect(retries[1]?.id).toBe(retries[0]!.id)
        expect(retries[1]?.old).toBe(false)
        expect(retries[1]?.current).toBe(true)
        expect((await get(rt, id))?.ack_cursor).toBe(live?.cursor)
        await deliver(rt, signal)
        expect(requests.at(-1)).toMatchObject({ event: "gap", cursor: live?.cursor, current: true })
        const removal = { name, _meta, arguments: params.arguments, delivery: { url } }
        await unregister(rt, admin, offer, removal)
        await expect(unregister(rt, admin, offer, removal)).rejects.toMatchObject({
          code: -32023,
          data: { kind: "subscription" },
        })
        expect(await readSecret(db, secretKey(id, "out", 1))).toBeUndefined()
      }),
  )
}, 15_000)

test("revocation retires pending deliveries without sending payloads or contacting removed destinations", async () => {
  const bodies: unknown[] = []
  await receiver(
    async (request) => {
      const body = await request.json()
      if (body.type === "verification") return Response.json({ challenge: body.challenge })
      bodies.push(body)
      return new Response(null, { status: 204 })
    },
    (url) =>
      setup(url, async (rt) => {
        const offer = await resolveOffer(rt, admin, name)
        const signal = new AbortController().signal
        for (const destination of [true, false]) {
          const sub = await register(rt, admin, offer, {
            _meta,
            name,
            delivery: { mode: "webhook", url, secret: signingKey() },
          })
          const id = String(sub.id)
          await rt.db.run(
            "SELECT mcp_emit(?,?)",
            name,
            JSON.stringify({ jobId: "private", runId: "private", status: "queued" }),
          )
          await until(
            async () =>
              !!(await rt.db.get(
                "SELECT 1 FROM mcp_event_items WHERE subscription=? AND kind='event'",
                id,
              )),
          )
          if (destination) rt.admins = () => []
          else
            await rt.db.run(
              "UPDATE mcp_event_policy SET policy=?",
              JSON.stringify({ allowedUrls: [], grants: [], pollFloorMs: 1000 }),
            )
          await until(async () => (await get(rt, id))?.state === "blocked")
          await deliver(rt, signal)
          expect(await get(rt, id)).toBeUndefined()
          expect(bodies).toEqual([
            { type: "terminated", error: { code: -32024, message: "Forbidden" } },
          ])
          rt.admins = () => [admin.email]
        }
      }),
  )
}, 15_000)

test("webhook bootstrap rolls back invalid cursors, rejects anonymous registration, enforces concurrency quota and expires", async () => {
  await receiver(
    async (request) => Response.json({ challenge: (await request.json()).challenge }),
    (url) =>
      setup(url, async (rt) => {
        const offer = await resolveOffer(rt, admin, name)
        const params = {
          _meta,
          name,
          delivery: { mode: "webhook" as const, url, secret: signingKey() },
        }
        await expect(register(rt, owner, offer, params)).rejects.toMatchObject({ code: -32024 })
        await expect(
          register(rt, admin, offer, { ...params, cursor: "invalid" }),
        ).rejects.toMatchObject({ code: -32602 })
        expect(await rt.db.get("SELECT 1 FROM mcp_event_subscriptions")).toBeUndefined()
        expect(
          await rt.db.get("SELECT 1 FROM secrets WHERE name LIKE 'mcp-events:%'"),
        ).toBeUndefined()
        const id = String((await register(rt, admin, offer, params)).id)
        await rt.db.run(
          `INSERT INTO mcp_event_subscriptions (id,key_hash,owner,caller,name,args,mode,requested,target,expires,state)
      SELECT n::text,n::text,owner,caller,name,args,mode,requested,target,expires,'paused'
      FROM mcp_event_subscriptions CROSS JOIN generate_series(1,99) n WHERE id=?`,
          id,
        )
        await expect(
          register(rt, admin, offer, { ...params, arguments: { jobId: "other" } }),
        ).rejects.toMatchObject({ code: -32025, data: { limit: "subscriptions", max: 100 } })
        await rt.db.run("UPDATE mcp_event_subscriptions SET expires=1 WHERE id=?", id)
        await until(async () => !(await get(rt, id)))
        expect(await readSecret(rt.db, secretKey(id, "out"))).toBeUndefined()
      }),
  )
}, 12_000)
