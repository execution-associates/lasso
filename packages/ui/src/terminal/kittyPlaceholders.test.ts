import { describe, expect, test } from "vitest"
import {
  DIACRITICS,
  fitRect,
  marksOf,
  PLACEHOLDER,
  type RawPlaceholder,
  resolveRow,
  rewriteVirtual,
} from "./kittyPlaceholders.ts"

const cell = (...marks: Array<number>) =>
  String.fromCodePoint(PLACEHOLDER, ...marks.map((n) => DIACRITICS[n]!))

describe("marksOf", () => {
  test("kitty's table has its 297 marks", () => {
    expect(DIACRITICS.length).toBe(297)
    expect(new Set(DIACRITICS).size).toBe(297)
  })

  test("reads row, column and the id's top byte", () => {
    expect(marksOf(cell(0, 0))).toEqual({ row: 0, col: 0 })
    expect(marksOf(cell(3, 29))).toEqual({ row: 3, col: 29 })
    expect(marksOf(cell(1, 2, 5))).toEqual({ row: 1, col: 2, high: 5 })
    expect(marksOf(cell())).toEqual({})
  })

  test("as Claude Code writes them: row then column", () => {
    // From a capture: row 1 (U+030D), column 5 (U+033D).
    expect(marksOf("\u{10EEEE}̍̽")).toEqual({ row: 1, col: 5 })
  })

  test("stops at a mark that is not kitty's", () => {
    expect(marksOf(`${cell(2)}́`)).toEqual({ row: 2 })
  })

  test("anything else is not a placeholder", () => {
    expect(marksOf("a")).toBeUndefined()
    expect(marksOf("")).toBeUndefined()
    expect(marksOf("̅")).toBeUndefined()
  })
})

describe("resolveRow", () => {
  const raw = (low: number, marks: RawPlaceholder["marks"]): RawPlaceholder => ({ low, marks })

  test("every mark given", () => {
    const out = resolveRow([raw(7, { row: 2, col: 0 }), raw(7, { row: 2, col: 1 })])
    expect(out.map((c) => c && [c.imageId, c.row, c.col])).toEqual([
      [7, 2, 0],
      [7, 2, 1],
    ])
  })

  test("no marks continue the cell to the left", () => {
    const out = resolveRow([raw(7, { row: 3, col: 4, high: 1 }), raw(7, {}), raw(7, {})])
    expect(out.map((c) => c && [c.imageId, c.row, c.col])).toEqual([
      [(1 << 24) + 7, 3, 4],
      [(1 << 24) + 7, 3, 5],
      [(1 << 24) + 7, 3, 6],
    ])
  })

  test("a row alone continues the column when the row matches", () => {
    const out = resolveRow([raw(7, { row: 1, col: 9 }), raw(7, { row: 1 }), raw(7, { row: 2 })])
    expect(out.map((c) => c && [c.row, c.col])).toEqual([
      [1, 9],
      [1, 10],
      [2, 0],
    ])
  })

  test("another image does not continue", () => {
    const out = resolveRow([raw(7, { row: 1, col: 9 }), raw(8, {})])
    expect(out[1]).toMatchObject({ imageId: 8, row: 0, col: 0 })
  })

  test("the top byte carries to the next column only", () => {
    const out = resolveRow([
      raw(7, { row: 0, col: 0, high: 2 }),
      raw(7, { row: 0, col: 1 }),
      raw(7, { row: 0, col: 5 }),
    ])
    expect(out.map((c) => c?.high)).toEqual([2, 2, 0])
  })

  test("gaps break a run", () => {
    const out = resolveRow([raw(7, { row: 4, col: 0 }), undefined, raw(7, {})])
    expect(out[1]).toBeUndefined()
    expect(out[2]).toMatchObject({ row: 0, col: 0 })
  })
})

describe("rewriteVirtual", () => {
  test("Claude Code's transmit becomes a plain one, its cells kept", () => {
    const r = rewriteVirtual("a=T,U=1,q=2,f=100,i=6399784,c=30,r=9,m=1")
    expect(r.virtual).toEqual({ imageId: 6399784, columns: 30, rows: 9 })
    expect(r.control.split(",").sort()).toEqual(
      ["a=t", "c=30", "f=100", "i=6399784", "m=1", "q=2", "r=9"].sort(),
    )
  })

  test("a virtual placement of a kept image does nothing but answer", () => {
    const r = rewriteVirtual("a=p,U=1,i=5,p=2,c=10,r=4")
    expect(r.virtual).toEqual({ imageId: 5, columns: 10, rows: 4 })
    expect(r.control).toContain("a=q")
    expect(r.control).not.toContain("U=")
  })

  test("everything else is left alone", () => {
    for (const control of [
      "a=T,i=1,f=100",
      "m=0,q=2",
      "a=d,d=I,i=3",
      "a=q,i=31,s=1,v=1",
      "a=T,U=1,f=100",
    ]) {
      expect(rewriteVirtual(control)).toEqual({ control })
    }
  })
})

describe("fitRect", () => {
  test("fits and centres", () => {
    expect(fitRect({ width: 200, height: 100 }, { width: 100, height: 100 })).toEqual({
      x: 0,
      y: 25,
      width: 100,
      height: 50,
    })
    expect(fitRect({ width: 50, height: 100 }, { width: 100, height: 100 })).toEqual({
      x: 25,
      y: 0,
      width: 50,
      height: 100,
    })
  })
})
