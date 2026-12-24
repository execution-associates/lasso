import { afterAll, beforeAll, expect, test } from "bun:test"
import { scratchDb } from "@throne/chat-server/pg"
import { migrateAll } from "../src/store.ts"
import { type Item, secretKey } from "../src/gateway/events/model.ts"
import { readSecret, writeSecret } from "../src/secrets.ts"
import {
  Backlog,
  Stale,
  checkpoint,
  drain,
  get,
  insert,
  purge,
  remove,
  retire,
} from "../src/gateway/events/store.ts"

let rt: Parameters<typeof checkpoint>[0]
const aborted = new Set<string>()
beforeAll(async () => {
  const { db } = await scratchDb(migrateAll)
  rt = { db, poke: () => {}, abort: (id) => aborted.add(id) }
})
afterAll(() => rt.db.close())

const registration = (id: string) => ({
  id,
  caller: { user: "local-owner", signal: new AbortController().signal },
  owner: "local-owner",
  name: "incident.created",
  server: "alerts",
  source_generation: "1",
  args: {},
  mode: "poll" as const,
  requested: "auto",
  target: {
    kind: "webhook" as const,
    name: "alerts_incident.created",
    url: "https://example.org/",
  },
  max_age: null,
  expires: Date.now() + 60_000,
  cursor: "start",
})
const event = (eventId: string) => ({
  eventId,
  name: "incident.created",
  data: { eventId },
  timestamp: "2026-01-01T00:00:00Z",
})
const items = (id: string) =>
  rt.db.all<Item>(
    "SELECT * FROM mcp_event_items WHERE subscription = ? AND kind <> 'barrier' ORDER BY seq",
    id,
  )

test("out-of-order acknowledgements cannot advance past an earlier retry, including quiet cursors", async () => {
  const sub = await insert(rt, registration("reorder"))
  const ack = () => get(rt, sub.id).then((s) => s?.ack_cursor)
  async function complete(id: string, abandon = false) {
    await rt.db.tx(async () => {
      await rt.db.run(
        `UPDATE mcp_event_items SET ${abandon ? "abandoned" : "delivered"} = ?
         WHERE subscription = ? AND event_id = ?`,
        Date.now(),
        sub.id,
        id,
      )
      await drain(rt, sub)
    })
  }
  await checkpoint(rt, sub, [event("z"), event("a"), event("z")], "first", false)
  await checkpoint(rt, sub, [event("b")], "second", false)
  await checkpoint(rt, sub, [], "quiet1", false)
  await checkpoint(rt, sub, [], "quiet2", false)
  expect((await items(sub.id)).map((item) => item.event_id)).toEqual(["z", "a", "b"])
  await complete("a")
  expect(await ack()).toBe("start")
  await complete("z")
  expect(await ack()).toBe("first")
  await complete("b")
  expect(await ack()).toBe("quiet2")
  await checkpoint(rt, sub, [event("d"), event("e")], "third", false)
  await complete("e", true)
  expect(await ack()).toBe("quiet2")
  expect((await items(sub.id)).filter((i) => i.kind === "gap")).toEqual([])
  await complete("d")
  await drain(rt, sub)
  expect(await ack()).toBe("third")
  const gaps = (await items(sub.id)).filter((i) => i.kind === "gap")
  expect(gaps.map((i) => i.checkpoint)).toEqual(["third"])
  expect(gaps[0]?.message_id).toMatch(/^msg_gap_/)
  await checkpoint(rt, sub, [], null, false)
  expect(await ack()).toBeNull()
})

test("overflow rolls back the message receipt, event receipts, gap and checkpoint together", async () => {
  const sub = await insert(rt, {
    ...registration("overflow"),
    target: { kind: "bot", id: "bot1", name: "alerts" },
    expires: null,
  })
  const old = Date.now() - 90_000_000
  await rt.db.run(
    `INSERT INTO mcp_event_items(subscription,kind,event_id,message_id,delivered)
     SELECT ?, 'event', n::text, n::text, ? FROM generate_series(1,1000) n`,
    sub.id,
    old,
  )
  await purge(rt)
  await expect(checkpoint(rt, sub, [event("same")], "next", true, "same")).rejects.toThrow(Backlog)
  expect(await get(rt, sub.id)).toMatchObject({
    cursor: "start",
    state: "starting",
    last_gap: null,
  })
  await rt.db.run(
    "UPDATE mcp_event_items SET read_at = ? WHERE subscription = ? AND event_id IN ('1','2')",
    old,
    sub.id,
  )
  await purge(rt)
  await checkpoint(rt, sub, [event("same")], "next", true, "same")
  await checkpoint(rt, sub, [event("same")], "quiet", false, "different")
  await checkpoint(rt, sub, [event("same")], "next", true, "same")
  expect(await get(rt, sub.id)).toMatchObject({ cursor: "quiet", state: "active" })
  const rows = await items(sub.id)
  expect(rows).toHaveLength(1000)
  expect(rows.filter((i) => !i.delivered).map((i) => i.kind)).toEqual(["gap", "event"])
})

test("retirement and same-key re-registration fence late completions", async () => {
  const input = registration("fence")
  const first = await insert(rt, input)
  await checkpoint(rt, first, [], "before", false)
  await retire(rt, first, "blocked", "forbidden")
  expect(aborted.has(first.id)).toBe(true)
  await expect(checkpoint(rt, first, [], "late", false)).rejects.toThrow(Stale)
  expect((await items(first.id)).map((i) => i.kind)).toEqual(["terminated"])
  await remove(rt, (await get(rt, first.id))!)
  const next = await insert(rt, input)
  await expect(checkpoint(rt, first, [event("late")], "late", false)).rejects.toThrow(Stale)
  await remove(rt, first)
  expect(await get(rt, next.id)).toMatchObject({ state: "starting", cursor: "start" })
  expect(await items(next.id)).toEqual([])
})

test("concurrent webhook and refresh preserve one receipt and fence an upstream cleanup", async () => {
  const sub = await insert(rt, { ...registration("cleanup"), mode: "webhook" })
  await rt.db.run(
    `UPDATE mcp_event_subscriptions SET callback = ?, rotation = 1, previous_until = ? WHERE id = ?`,
    "https://example.org/inbound",
    Date.now() - 1000,
    sub.id,
  )
  const incoming = secretKey(sub.id, "in")
  const previous = secretKey(sub.id, "out", 0)
  const current = secretKey(sub.id, "out", 1)
  for (const key of [incoming, previous, current]) await writeSecret(rt.db, key, "fixture")
  await Promise.all([
    checkpoint(rt, sub, [event("one")], "p", false, "message"),
    checkpoint(rt, sub, [event("one")], "p", false),
  ])
  await checkpoint(rt, sub, [], "reset", true)
  expect((await items(sub.id)).map((i) => i.event_id)).toEqual(["one"])
  expect((await get(rt, sub.id))?.ack_cursor).toBe("start")
  await rt.db.run(
    "UPDATE mcp_event_items SET delivered = ? WHERE subscription = ? AND kind = 'event'",
    Date.now(),
    sub.id,
  )
  await drain(rt, sub)
  expect((await items(sub.id)).filter((i) => i.kind === "gap").map((i) => i.checkpoint)).toEqual([
    "reset",
  ])
  await purge(rt)
  expect(await readSecret(rt.db, previous)).toBeUndefined()
  expect(await readSecret(rt.db, current)).toBe("fixture")
  await remove(rt, sub)
  const cleanup = await get(rt, sub.id)
  expect(cleanup?.state).toBe("cleanup")
  expect(await items(sub.id)).toEqual([])
  expect(await readSecret(rt.db, current)).toBeUndefined()
  expect(await readSecret(rt.db, incoming)).toBe("fixture")
  await expect(checkpoint(rt, sub, [], "late", false)).rejects.toThrow(Stale)
  await remove(rt, cleanup!)
  expect(await get(rt, sub.id)).toBeUndefined()
  expect(await readSecret(rt.db, incoming)).toBeUndefined()
})

test("managed agent skips its own transitions, not a reused address", async () => {
  const sub = await insert(rt, {
    ...registration("status"),
    server: null,
    source_generation: null,
    name: "lasso.agent.status",
    expires: null,
    target: { kind: "agent", address: "t1", createdMs: 1, program: "omp", owner: "local-owner" },
  })
  const statuses = [1, 2].map((createdMs) => ({
    ...event(String(createdMs)),
    name: sub.name,
    data: { address: "t1", createdMs, state: "idle" },
  }))
  await checkpoint(rt, sub, statuses, "after", false)
  expect((await items(sub.id)).map((i) => i.event_id)).toEqual(["2"])
  expect((await get(rt, sub.id))?.cursor).toBe("after")
})
