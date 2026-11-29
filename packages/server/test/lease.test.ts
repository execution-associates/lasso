import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { Lease } from "../src/lease.ts"

test("one process on a database holds the runner lease; another takes it once it lapses or is let go", () => {
  const db = new Database(":memory:")
  let now = 1_000
  const clock = () => now
  const production = new Lease(db, "runner", 30_000, true, clock)
  const other = new Lease(db, "runner", 30_000, true, clock)
  expect(production.hold()).toBe(true)
  expect(other.hold()).toBe(false)
  expect(other.held()).toBe(false)
  // Renewing keeps it.
  now += 20_000
  expect(production.hold()).toBe(true)
  now += 20_000
  expect(other.hold()).toBe(false)
  // Lapsed: the holder went quiet.
  now += 31_000
  expect(production.held()).toBe(false)
  expect(other.hold()).toBe(true)
  expect(production.hold()).toBe(false)
  // Let go: taken at once.
  other.release()
  expect(production.hold()).toBe(true)
})

test("a process that may not run loops never takes it, even when nobody holds it", () => {
  const db = new Database(":memory:")
  const dev = new Lease(db, "runner", 30_000, false)
  expect(dev.hold()).toBe(false)
  expect(dev.held()).toBe(false)
  expect(new Lease(db, "runner", 30_000, true).hold()).toBe(true)
})
