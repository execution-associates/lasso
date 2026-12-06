import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { codexLimits, Usage } from "../src/usage.ts"

const now = Date.parse("2026-12-06T12:00:00Z")
const resetIn = (seconds: number) => Math.floor(now / 1000) + seconds

const answer = {
  plan_type: "plus",
  rate_limit: {
    primary_window: { used_percent: 30, limit_window_seconds: 18000, reset_at: resetIn(9000) },
    secondary_window: { used_percent: 4, limit_window_seconds: 604800, reset_at: resetIn(302400) },
  },
}

test("Codex's windows read as the 5-hour block and the week, each as far through as its reset says", () => {
  const limits = codexLimits(answer, now)
  expect(limits.map((one) => [one.label, one.percent, one.elapsedPct])).toEqual([
    ["5-Hour Block", 30, 50],
    ["7-Day Rolling", 4, 50],
  ])
  expect(limits[0]?.countdown).toBe(true)
  expect(limits[1]?.countdown).toBeUndefined()
  expect(codexLimits({}, now)).toEqual([])
})

test("Codex's usage is asked with its login, named with its plan, and rests after a 429", async () => {
  let calls = 0
  let seen: Headers | undefined
  let status = 200
  let at = now
  const usage = new Usage({
    now: () => at,
    codex: { home: mkdtempSync(join(tmpdir(), "codex-usage-")) },
    codexCredentials: async () => ({ token: "tok", account: "acct" }),
    fetch: (async (_url: string, init: RequestInit) => {
      calls++
      seen = new Headers(init.headers)
      return status === 200 ? Response.json(answer) : new Response("", { status })
    }) as unknown as typeof fetch,
  })
  const first = await usage.readCodex()
  expect(first?.name).toBe("Codex")
  expect(first?.plan).toBe("Plus")
  expect(first?.limits.length).toBe(2)
  expect(seen?.get("authorization")).toBe("Bearer tok")
  expect(seen?.get("chatgpt-account-id")).toBe("acct")
  // Cached, then a 429 serves the last good reading and leaves the endpoint alone.
  await usage.readCodex()
  expect(calls).toBe(1)
  status = 429
  at += 30_000
  expect((await usage.readCodex())?.limits).toEqual(first?.limits)
  at += 30_000
  await usage.readCodex()
  expect(calls).toBe(2)
})

test("no Codex login is no Codex provider", async () => {
  const usage = new Usage({ codexCredentials: async () => undefined })
  expect(await usage.readCodex()).toBeUndefined()
})
