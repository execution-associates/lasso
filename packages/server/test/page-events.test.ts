import { memoryStore } from "../src/store.ts"
import type { Db } from "@throne/chat-server/pg"
import { afterEach, expect, test } from "bun:test"
import { PageEvents, pageEventLine, pageEventProvider } from "../src/page-events.ts"
import type { PageEventsConfig } from "../src/page-event-types.ts"

const stores: Db[] = []
async function database() {
  const db = await memoryStore()
  stores.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((db) => db.close()))
})

const event = { page: "a", id: "board", name: "pick", data: { row: 3 }, who: "owner" }
async function setup(config?: PageEventsConfig) {
  const clock = { now: 0, changes: 0 }
  const db = await database()
  const open = () =>
    new PageEvents({
      db,
      config: async () => config,
      title: (_, id) => (id === "missing" ? undefined : "Board"),
      now: () => clock.now,
      changed: () => clock.changes++,
    })
  return { clock, open, events: open() }
}

test("only declared events fit, with the byte cap applied before trimming", async () => {
  const absent = (await setup()).events
  expect(await absent.accept(event)).toEqual({ accepted: false, reason: "undeclared" })
  expect(await absent.accept({ ...event, id: "missing" })).toEqual({
    accepted: false,
    reason: "no-page",
  })
  const { events, clock } = await setup({
    forward: [{ on: "click", selector: "button", name: "pick" }],
  })
  expect(await events.accept({ ...event, name: "other" })).toEqual({
    accepted: false,
    reason: "undeclared",
  })
  expect(await events.accept({ ...event, data: "é".repeat(4096) })).toEqual({
    accepted: false,
    reason: "too-large",
  })
  expect(await events.accept({ ...event, data: "é".repeat(4095) })).toEqual({ accepted: true })
  expect(clock.changes).toBe(1)
  expect(await events.owed()).toMatchObject([{ data: "é".repeat(500), delivery: "idle" }])
})

test("fields admit names, preserve keys and bound nested JSON", async () => {
  const { events } = await setup({ fields: { pick: { label: 2 } } })
  await events.accept({
    ...event,
    data: {
      label: "𐐀bc",
      other: { label: "z".repeat(600) },
      array: Array(55).fill(1),
      a: { b: { c: { d: { e: 1 } } } },
    },
  })
  expect((await events.owed())[0]!.data).toEqual({
    label: "𐐀b",
    other: { label: "z".repeat(500) },
    array: Array(50).fill(1),
    a: { b: { c: { d: null } } },
  })
})

test("wildcard admission, pulls, leases, restart, cursors and scoped forget", async () => {
  const { events, open, clock } = await setup({ deliver: { "*": "hold", pick: "now" } })
  await events.accept({ ...event, name: "constructor" })
  await events.accept({ ...event, name: "another" })
  await events.accept(event)
  await events.accept({ ...event, id: "other" })
  await events.accept({ ...event, page: "b" })
  expect(await events.read({ page: "a", limit: 1 })).toMatchObject([{ seq: 2, state: "held" }])
  expect(await events.read({ page: "a", state: "held" })).toMatchObject([{ seq: 1 }])
  expect(await events.read({ page: "a", id: "board", since: 1 })).toMatchObject([
    { seq: 2, via: "pull" },
    { seq: 3, delivery: "now" },
  ])
  expect(await events.hold(3, 50)).toBe(true)
  expect(await open().hold(3, 50)).toBe(false)
  expect(await events.owed("a")).toMatchObject([{ seq: 4 }])
  clock.now += 50
  expect(await events.hold(3, 50)).toBe(true)
  await events.release(3)
  expect(await events.hold(3, 50)).toBe(true)
  expect(await events.delivered(3)).toBe(true)
  expect(await events.delivered(3)).toBe(false)
  await events.forget("a", "board")
  expect(await events.read({ page: "a" })).toMatchObject([{ seq: 4 }])
  await events.forget("a")
  expect(await events.owed()).toMatchObject([{ seq: 5 }])
  await events.forget("b")
  await events.accept(event)
  expect(await events.owed()).toMatchObject([{ seq: 6 }])
})

test("one counted line per burst in a tab, including after a restart", async () => {
  const { events, open, clock } = await setup({ deliver: { pick: "idle" } })
  for (let i = 0; i < 65; i++) await events.accept(event)
  await open().accept(event)
  await events.accept({ ...event, id: "other" })
  expect(await events.owed()).toHaveLength(61)
  expect(await events.read({ page: "a", id: "board" })).toHaveLength(61)
  const provider = pageEventProvider(events, async () => () => ({ address: "t1", title: "Board" }))
  expect((await provider.items())[60]).toMatchObject({
    key: "a",
    address: "t1",
    until: 60_000,
    line: '[throne page] "Board" (board) pick ×6 by owner',
  })
  clock.now += 60_000
  await events.accept(event)
  expect(await events.owed()).toHaveLength(63)
})

test("retention drops delivered rows before the oldest outstanding row", async () => {
  const { events, clock } = await setup({ deliver: { pick: "now" } })
  for (let i = 0; i < 1001; i++) {
    clock.now += 1100
    await events.accept(event)
    if (i === 2) await events.delivered(3)
  }
  const rows = await events.owed()
  expect(rows).toHaveLength(1000)
  expect(rows.slice(0, 3).map((row) => row.seq)).toEqual([1, 2, 4])
  await events.accept(event)
  expect((await events.owed())[0]!.seq).toBe(2)
})

test("page lines quote the title and never type embedded controls", () => {
  expect(
    pageEventLine('A"\nB', {
      ...event,
      name: "pi\rck",
      who: "own\ter",
      id: "bo\x1bard",
      data: { s: "a\nb" },
    }),
  ).toBe('[throne page] "A\\" B" (bo ard) pi ck by own er: {"s":"a b"}')
})

test("push disabled keeps declared events available only for pull", async () => {
  const events = new PageEvents({
    db: await database(),
    push: false,
    config: () => ({ deliver: { pick: "now" } }),
    title: () => "Board",
  })
  await events.accept(event)
  expect(await events.owed()).toEqual([])
  expect(await events.read({ page: "a" })).toMatchObject([{ state: "held" }])
  expect(await events.read({ page: "a" })).toMatchObject([{ state: "delivered", via: "pull" }])
})

test("JSON titles, keys and nested values escape file mentions while preserving the viewer", () => {
  const title = "@/path"
  const data = { "@key": ["@file", "mail@example.com", { value: "\\@test" }] }
  const line = pageEventLine(title, { ...event, who: "me@example.org", data })
  expect(line).toStartWith('[throne page] "\\u0040/path" (board) pick by me\\u0040example.org: ')
  const json = line.split(": ")[1]!
  expect(json).not.toContain("@")
  expect(JSON.parse(json)).toEqual(data)
  expect(pageEventLine(title, { ...event, count: 3 })).not.toContain("@")
})

test("an event not delivered in a day expires before a pane can receive it, held rows remain readable", async () => {
  const { clock, events } = await setup({ deliver: { pick: "now", later: "hold" } })
  await events.accept(event)
  await events.accept({ ...event, name: "later" })
  const provider = pageEventProvider(events, async () => () => ({ address: "t1", title: "Board" }))
  clock.now = 86400000 - 1
  expect(await provider.items()).toHaveLength(1)
  clock.now++
  expect(await events.hold(1, 1000)).toBe(false)
  expect(await provider.items()).toEqual([])
  expect(await events.read({ page: "a" })).toMatchObject([{ state: "dropped" }, { state: "held" }])
})

test("a single event larger than a batch after escaping still sends valid JSON and remains readable", async () => {
  const { events } = await setup({ fields: { pick: { label: 4000 } } })
  const data = { label: "@".repeat(1500) }
  await events.accept({ ...event, data })
  const [item] = await events.items(async () => () => ({ address: "t1", title: "Board" }))
  expect(JSON.parse(item!.line.split(": ")[1]!)).toEqual({ truncated: true, seq: 1 })
  expect(Buffer.byteLength(item!.line)).toBeLessThanOrEqual(6144)
  expect((await events.read({ page: "a" }))[0]?.data).toEqual(data)
})

test("typing holds survive restart, exclude pulls and configured holds, and undo notice delivery on requeue", async () => {
  const { events, open } = await setup({ deliver: { pick: "now", manual: "hold" } })
  await events.accept(event)
  await events.accept(event)
  await events.accept({ ...event, name: "manual" })
  await events.holdForPull("host/t1", [1, 2])
  const restarted = open()
  expect(await restarted.notice("a", "host/t1")).toMatchObject({
    through: 2,
    line: "[throne page] 2 earlier events are held. Read them with page_events.",
  })
  expect(await restarted.notice("a", "host/t2")).toBeUndefined()
  expect(await restarted.notice("other", "host/t1")).toBeUndefined()
  await restarted.read({ page: "a", limit: 1, since: 0 })
  expect((await restarted.notice("a", "host/t1"))?.line).toContain("1 earlier event is held")
  await restarted.accept(event)
  await restarted.delivered(4)
  await restarted.announced("a", "host/t1", 2, 4)
  expect(await restarted.notice("a", "host/t1")).toBeUndefined()
  await restarted.requeue([1, 4])
  expect(await restarted.owed()).toMatchObject([{ seq: 4, via: null }])
  expect(await restarted.notice("a", "host/t1")).toMatchObject({ through: 2 })
  await restarted.read({ page: "a", state: "held" })
  expect(await restarted.notice("a", "host/t1")).toBeUndefined()
})

test("two senders cannot claim the same batch, and a failed claim holds nothing", async () => {
  const { events, open } = await setup({ deliver: { pick: "now" } })
  await events.accept(event)
  await events.accept(event)
  await events.accept(event)
  const claims = await Promise.all([events.hold([1, 2], 1000), open().hold([1, 2], 1000)])
  expect(claims.filter(Boolean)).toHaveLength(1)
  expect(await events.hold([2, 3], 1000)).toBe(false)
  expect((await events.owed()).map((row) => row.seq)).toEqual([3])
  await events.release([1, 2])
  expect(await events.owed()).toHaveLength(3)
})

test("anonymous bursts have a separate budget from signed guest events", async () => {
  const { events } = await setup({ deliver: { pick: "now" } })
  for (let i = 0; i < 64; i++)
    await events.accept({ ...event, who: "anonymous" }, true, undefined, {
      slug: "s",
      audience: "anonymous",
    })
  await events.accept({ ...event, who: "guest" }, false, undefined, {
    slug: "s",
    audience: "guest",
  })
  expect(await events.owed()).toMatchObject([{ who: "guest", data: event.data }])
})
