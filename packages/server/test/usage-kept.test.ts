import { expect, test } from "bun:test"
import { Usage, type UsageProvider } from "../src/usage.ts"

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
})
