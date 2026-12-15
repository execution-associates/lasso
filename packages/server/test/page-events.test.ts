import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { PageEvents, pageEventLine, pageEventProvider } from "../src/page-events.ts"
import type { PageEventsConfig } from "../src/page-event-types.ts"

const event = { page: "a", id: "board", name: "pick", data: { row: 3 }, who: "owner" }
function setup(config?: PageEventsConfig) {
  const clock = { now: 0, changes: 0 }
  const db = new Database(":memory:")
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
  const absent = setup().events
  expect(await absent.accept(event)).toEqual({ accepted: false, reason: "undeclared" })
  expect(await absent.accept({ ...event, id: "missing" })).toEqual({
    accepted: false,
    reason: "no-page",
  })
  const { events, clock } = setup({ forward: [{ on: "click", selector: "button", name: "pick" }] })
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
  const { events } = setup({ fields: { pick: { label: 2 } } })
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
  const { events, open, clock } = setup({ deliver: { "*": "hold", pick: "now" } })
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
  const { events, open, clock } = setup({ deliver: { pick: "idle" } })
  for (let i = 0; i < 65; i++) await events.accept(event)
  await open().accept(event)
  await events.accept({ ...event, id: "other" })
  expect(await events.owed()).toHaveLength(61)
  expect(await events.read({ page: "a", id: "board" })).toHaveLength(61)
  const provider = pageEventProvider(events, async () => "t1")
  expect((await provider.items())[60]).toMatchObject({
    key: "a",
    address: "t1",
    until: 60_000,
    line: '[lasso page] "Board" (board) pick ×6 by owner',
  })
  clock.now += 60_000
  await events.accept(event)
  expect(await events.owed()).toHaveLength(63)
})

test("retention drops delivered rows before the oldest outstanding row", async () => {
  const { events, clock } = setup({ deliver: { pick: "now" } })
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
  ).toBe('[lasso page] "A\\" B" (bo ard) pi ck by own er: {"s":"a b"}')
})

test("push disabled keeps declared events available only for pull", async () => {
  const events = new PageEvents({
    db: new Database(":memory:"),
    push: false,
    config: () => ({ deliver: { pick: "now" } }),
    title: () => "Board",
  })
  await events.accept(event)
  expect(await events.owed()).toEqual([])
  expect(await events.read({ page: "a" })).toMatchObject([{ state: "held" }])
  expect(await events.read({ page: "a" })).toMatchObject([{ state: "delivered", via: "pull" }])
})
