import { expect, test } from "bun:test"
import { readHostStats } from "../src/host-stats.ts"

test("readers close together share one reading, so none measures a sliver of CPU time", async () => {
  const [one, two] = await Promise.all([readHostStats(), readHostStats()])
  expect(two).toBe(one)
  expect(await readHostStats()).toBe(one)
  for (const percent of [one.cpu, one.ram, one.disk]) {
    expect(percent).toBeGreaterThanOrEqual(0)
    expect(percent).toBeLessThanOrEqual(100)
  }
})
