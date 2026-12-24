import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { Lease } from "../src/lease.ts"
import { memoryStore } from "../src/store.ts"

let db: Db | undefined
afterEach(async () => {
  await db?.close()
  db = undefined
})

test("one process on a database holds the runner lease; another takes it once it lapses or is let go", async () => {
  db = await memoryStore()
  let now = 1_000
  const clock = () => now
  const production = new Lease(db, "runner", 30_000, true, clock)
  const other = new Lease(db, "runner", 30_000, true, clock)
  expect(await production.hold()).toBe(true)
  expect(await other.hold()).toBe(false)
  expect(other.held()).toBe(false)
  // Renewing keeps it.
  now += 20_000
  expect(await production.hold()).toBe(true)
  now += 20_000
  expect(await other.hold()).toBe(false)
  // Lapsed: the holder went quiet.
  now += 31_000
  expect(production.held()).toBe(false)
  expect(await other.hold()).toBe(true)
  expect(await production.hold()).toBe(false)
  // Let go: taken at once.
  await other.release()
  expect(await production.hold()).toBe(true)
})

test("a process that may not run loops never takes it, even when nobody holds it", async () => {
  db = await memoryStore()
  const dev = new Lease(db, "runner", 30_000, false)
  expect(await dev.hold()).toBe(false)
  expect(dev.held()).toBe(false)
  expect(await new Lease(db, "runner", 30_000, true).hold()).toBe(true)
})
