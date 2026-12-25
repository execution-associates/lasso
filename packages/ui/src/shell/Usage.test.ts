import { describe, expect, it } from "vitest"
import type { UsageLimit } from "../domain/world.ts"
import { ageText, labelAmong } from "./Usage.ts"

const limit = (label: string): UsageLimit => ({ label, percent: 10, elapsedPct: 50 })

describe("labelAmong", () => {
  it("calls the plan's week ALL beside one model's", () => {
    const limits = [limit("5-Hour Block"), limit("7-Day Rolling"), limit("Fable Weekly")]
    expect(limits.map((one) => labelAmong(one, limits))).toEqual(["5H", "ALL", "FABLE"])
  })

  it("keeps the window's name where no limit counts one model", () => {
    const limits = [limit("5-Hour Block"), limit("7-Day Rolling")]
    expect(limits.map((one) => labelAmong(one, limits))).toEqual(["5H", "7D"])
  })
})

describe("ageText", () => {
  const now = Date.parse("2026-12-25T02:40:00Z")
  const read = (asOf?: string) =>
    ageText({ name: "Claude Code", limits: [], ...(asOf ? { asOf } : {}) }, now)

  it("says how old figures are once they are no longer current", () => {
    expect(read("2026-12-25T02:36:00Z")).toBe("")
    expect(read("2026-12-25T02:20:00Z")).toBe("20m old")
    expect(read("2026-12-24T22:00:00Z")).toBe("4h old")
    expect(read()).toBe("")
  })
})
