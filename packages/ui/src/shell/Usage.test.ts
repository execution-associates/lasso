import { describe, expect, it } from "vitest"
import type { UsageLimit } from "../domain/world.ts"
import { labelAmong } from "./Usage.ts"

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
