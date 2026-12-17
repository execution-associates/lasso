import { describe, expect, it } from "vitest"
import { fitMenu, menuMargin, startCell, stepCell, type MenuGrid } from "./Menu.ts"

const viewport = { width: 1000, height: 650 }
const inside = (fit: ReturnType<typeof fitMenu>, width: number) => {
  expect(fit.x).toBeGreaterThanOrEqual(menuMargin)
  expect(fit.y).toBeGreaterThanOrEqual(menuMargin)
  expect(fit.x + width).toBeLessThanOrEqual(viewport.width - menuMargin)
  expect(fit.y + fit.height).toBeLessThanOrEqual(viewport.height - menuMargin)
}

describe("a menu's fit", () => {
  it("opens below its point when it fits there", () => {
    const fit = fitMenu({ point: { x: 200, y: 100 }, size: { width: 180, height: 300 }, viewport })
    expect(fit).toMatchObject({ side: "bottom", x: 200, height: 300 })
    expect(fit.y).toBeGreaterThan(100)
    inside(fit, 180)
  })

  it("flips above its point near the bottom of the window", () => {
    const fit = fitMenu({ point: { x: 200, y: 600 }, size: { width: 180, height: 300 }, viewport })
    expect(fit.side).toBe("top")
    expect(fit.y + fit.height).toBeLessThanOrEqual(600)
    inside(fit, 180)
  })

  it("opens to the left of its point at the window's right edge", () => {
    const fit = fitMenu({ point: { x: 980, y: 100 }, size: { width: 180, height: 200 }, viewport })
    expect(fit.x + 180).toBe(980)
    inside(fit, 180)
  })

  it("slides left when it fits to neither side of its point", () => {
    const narrow = { width: 300, height: 650 }
    const fit = fitMenu({
      point: { x: 150, y: 100 },
      size: { width: 200, height: 200 },
      viewport: narrow,
    })
    expect(fit.x).toBe(narrow.width - menuMargin - 200)
  })

  it("slides inside when it fits on neither side, rather than running off the top", () => {
    // Fifteen rows, opened low in a short window: more than the room above or below.
    const fit = fitMenu({ point: { x: 300, y: 450 }, size: { width: 180, height: 560 }, viewport })
    expect(fit.height).toBe(560)
    inside(fit, 180)
  })

  it("is never taller than the window less its margins, and scrolls within", () => {
    const fit = fitMenu({ point: { x: 300, y: 600 }, size: { width: 180, height: 900 }, viewport })
    expect(fit.height).toBe(viewport.height - 2 * menuMargin)
    expect(fit.y).toBe(menuMargin)
    inside(fit, 180)
  })

  it("hangs from the header's right end when opened from the keyboard", () => {
    const fit = fitMenu({
      point: { x: viewport.width - 16, y: 52 },
      size: { width: 180, height: 300 },
      viewport,
      keyboard: true,
    })
    expect(fit.x + 180).toBe(viewport.width - 16)
    inside(fit, 180)
  })
})

describe("a calendar page's keys", () => {
  it("walks a day left or right and a week up or down, stopping at its edges", () => {
    expect(stepCell("ArrowRight", 3, 14, 7)).toBe(4)
    expect(stepCell("ArrowLeft", 3, 14, 7)).toBe(2)
    expect(stepCell("ArrowDown", 3, 14, 7)).toBe(10)
    expect(stepCell("ArrowUp", 10, 14, 7)).toBe(3)
    expect(stepCell("ArrowUp", 3, 14, 7)).toBeNull()
    expect(stepCell("ArrowDown", 10, 14, 7)).toBeNull()
    expect(stepCell("ArrowLeft", 0, 14, 7)).toBeNull()
    expect(stepCell("ArrowRight", 13, 14, 7)).toBeNull()
    expect(stepCell("Home", 10, 14, 7)).toBe(7)
    expect(stepCell("End", 8, 14, 7)).toBe(13)
    expect(stepCell("x", 3, 14, 7)).toBeNull()
  })

  it("starts on today when it can be marked, else on the latest day that can", () => {
    const cell = (key: string, choice: string | null, today = false) => ({
      key,
      text: key,
      mark: "off" as const,
      today,
      choice,
      label: key,
    })
    const grid = (today: string | null): MenuGrid => ({
      title: "",
      back: "page:root",
      columns: [],
      rows: [[cell("a", "day:a"), cell("b", "day:b"), cell("c", today, true), cell("d", null)]],
    })
    expect(startCell(grid("log"))).toBe("c")
    expect(startCell(grid(null))).toBe("b")
  })
})
