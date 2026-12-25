import { expect, test } from "bun:test"
import { restMs, Usage, type UsageProvider } from "../src/usage.ts"

const good = {
  five_hour: { utilization: 12, resets_at: "2026-11-29T05:00:00Z" },
  seven_day: { utilization: 40, resets_at: "2026-12-01T00:00:00Z" },
}

test("the last good reading is kept, and a restart rate-limited from the start still shows it", async () => {
  let saved: UsageProvider | undefined
  const kept = {
    load: async () => saved,
    save: async (one: UsageProvider) => {
      saved = one
    },
  }
  const first = new Usage({
    credentials: async () => "token",
    fetch: (async () => Response.json(good)) as unknown as typeof fetch,
    kept,
  })
  const read = await first.read()
  expect(read[0]?.limits.length).toBeGreaterThan(0)
  expect(saved?.limits.length).toBeGreaterThan(0)
  // A new process: the endpoint answers 429 at once.
  const second = new Usage({
    credentials: async () => "token",
    fetch: (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch,
    kept,
  })
  const after = await second.read()
  expect(after[0]?.limits).toEqual(read[0]?.limits)
  expect(after[0]?.err).toBeUndefined()
  // It says when it was read, so a page can tell it is old.
  expect(after[0]?.asOf).toBe(read[0]?.asOf as string)
  expect(read[0]?.asOf).toBeDefined()
})

test("a 429 is waited out for as long as Retry-After says, then fresh figures are read", async () => {
  let at = Date.parse("2026-12-25T02:40:00Z")
  let calls = 0
  const refusedUntil = at + 414_000
  const usage = new Usage({
    now: () => at,
    credentials: async () => "token",
    fetch: (async () => {
      calls++
      return at < refusedUntil
        ? new Response("", { status: 429, headers: { "retry-after": "414" } })
        : Response.json(good)
    }) as unknown as typeof fetch,
  })
  await usage.read()
  // Past the cache and five minutes, still inside the wait asked for.
  at += 400_000
  await usage.read()
  expect(calls).toBe(1)
  at += 5 * 60_000
  const read = await usage.read()
  expect(calls).toBe(2)
  expect(read[0]?.limits.length).toBeGreaterThan(0)
})

test("Retry-After reads as seconds or a date, within bounds", () => {
  const now = Date.parse("2026-12-25T02:40:00Z")
  expect(restMs("414", now)).toBe(424_000)
  expect(restMs("Fri, 25 Dec 2026 02:50:00 GMT", now)).toBe(610_000)
  expect(restMs(null, now)).toBe(300_000)
  expect(restMs("1", now)).toBe(300_000)
  expect(restMs("nonsense", now)).toBe(300_000)
  expect(restMs("9999999", now)).toBe(6 * 60 * 60_000)
})

test("a read that failed is tried again soon, a good one is kept five minutes", async () => {
  let at = Date.parse("2026-12-25T02:40:00Z")
  let calls = 0
  let status = 503
  const usage = new Usage({
    now: () => at,
    credentials: async () => "token",
    fetch: (async () => {
      calls++
      return status === 200 ? Response.json(good) : new Response("", { status })
    }) as unknown as typeof fetch,
  })
  expect((await usage.read())[0]?.err).toBe("http 503")
  status = 200
  at += 30_000
  expect((await usage.read())[0]?.limits.length).toBeGreaterThan(0)
  at += 4 * 60_000
  await usage.read()
  expect(calls).toBe(2)
  at += 61_000
  await usage.read()
  expect(calls).toBe(3)
})

test("figures kept without their time are not shown as current", async () => {
  const usage = new Usage({
    credentials: async () => "token",
    fetch: (async () => new Response("", { status: 429 })) as unknown as typeof fetch,
    kept: {
      load: async () => ({
        name: "Claude Code",
        limits: [{ label: "7-Day Rolling", percent: 54, elapsedPct: 50 }],
      }),
      save: async () => undefined,
    },
  })
  expect((await usage.read())[0]?.limits).toEqual([])
})
