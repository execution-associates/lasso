import { describe, expect, it } from "vitest"
import { generateName } from "./Creator.ts"

describe("generateName", () => {
  it("names from the first four words", () => {
    expect(generateName("Fix the login page today please", "ab12")).toBe("fix-the-login-page-ab12")
  })

  it("skips a dropped file's path at the start of the prompt", () => {
    const title =
      "/home/stephan/.throne/uploads/dropped-files/2026-11-30-021048-BetterShot_2026-11-29-18-10-45.png fix the fact that spotifast"
    expect(generateName(title, "ab12")).toBe("fix-the-fact-that-ab12")
  })

  it("stays a valid scratch folder name for long words", () => {
    const name = generateName(`${"x".repeat(80)} and more`, "ab12")
    expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  })

  it("is empty when only a path is given", () => {
    expect(generateName("/tmp/a.png", "ab12")).toBe("")
  })
})
