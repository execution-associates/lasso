import { describe, expect, test } from "vitest"
import { pixelsAfter, toToldPixels } from "./mousePixels.ts"

const cell = { width: 8, height: 16 }

describe("toToldPixels", () => {
  test("keeps the cell the pointer is in", () => {
    // Column 30, row 10 of the browser's 8x16 cells.
    expect(toToldPixels("\x1b[<0;244;168M", cell)).toBe("\x1b[<0;305;210M")
    expect(toToldPixels("\x1b[<32;244;168m", cell)).toBe("\x1b[<32;305;210m")
  })
  test("leaves what is not a mouse report", () => {
    expect(toToldPixels("a", cell)).toBe("a")
    expect(toToldPixels("\x1b[A", cell)).toBe("\x1b[A")
  })
})

describe("pixelsAfter", () => {
  test("follows the last of 1006 and 1016", () => {
    expect(pixelsAfter(false, [1016], true)).toBe(true)
    expect(pixelsAfter(true, [1006], true)).toBe(false)
    expect(pixelsAfter(true, [1016], false)).toBe(false)
    expect(pixelsAfter(false, [1006, 1016], true)).toBe(true)
    expect(pixelsAfter(true, [2004], false)).toBe(true)
  })
})
