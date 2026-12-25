import { expect, test } from "vitest"
import { arrowsToColumn, arrowsToRow } from "./clickArrows.ts"
import { createTerminal } from "./createTerminal.ts"

const left = (count: number) => "\x1b[D".repeat(count)
const right = (count: number) => "\x1b[C".repeat(count)

/** The first keys a click sends (null: it moves nothing), with `screen` written to a small terminal. */
const click = async (screen: string, column: number, row = 0) => {
  const term = createTerminal({ cols: 30, rows: 4 })
  try {
    await new Promise<void>((resolve) => term.write(screen, resolve))
    const up = arrowsToRow(term, row)
    return up === "" ? arrowsToColumn(term, column) : up
  } finally {
    term.dispose()
  }
}

// omp's box: the text starts at column 3.
const box = (text: string, cursor: number) => `╰─ ${text}\x1b[29G─╯\x1b[${cursor + 1}G`

test("a click moves by characters, either way", async () => {
  expect(await click(box("hello brave", 14), 9)).toBe(left(5))
  expect(await click(box("hello brave", 3), 9)).toBe(right(6))
  expect(await click(box("hello brave", 9), 9)).toBe("")
})

test("a wide character is one step, from either of its cells", async () => {
  // a at 3, 漢 at 4-5, 字 at 6-7, b at 8.
  expect(await click(box("a漢字b", 9), 6)).toBe(left(2))
  expect(await click(box("a漢字b", 9), 7)).toBe(left(2))
  expect(await click(box("a漢字b", 3), 6)).toBe(right(2))
  expect(await click(box("a漢字b", 3), 7)).toBe(right(2))
})

test("a click beside the text stops at its ends", async () => {
  expect(await click(box("hello", 5), 25)).toBe(right(3))
  expect(await click(box("hello", 5), 0)).toBe(left(2))
  // Spaces typed up to the cursor count; an empty prompt has nowhere to go.
  expect(await click(box("hello  ", 10), 25)).toBe("")
  expect(await click(box("", 3), 25)).toBe("")
  expect(await click(box("", 3), 0)).toBe("")
  // omp's suggestion after the cursor, which Right would accept, is not text.
  expect(await click(box("cd\x1b[90mp\x1b[39m", 5), 25)).toBe("")
  expect(await click(box("cd\x1b[90mp\x1b[39m", 5), 3)).toBe(left(2))
})

test("a click on another row of the box goes to that row", async () => {
  // Three rows, the cursor at the end of the last; then on the first.
  const rows = "╭── model ──╮\r\n│  one   │\r\n│        │\r\n╰─ three  ─╯"
  expect(await click(`${rows}\x1b[4;9H`, 4, 1)).toBe("\x1b[A\x1b[A")
  expect(await click(`${rows}\x1b[4;9H`, 4, 2)).toBe("\x1b[A")
  expect(await click(`${rows}\x1b[2;4H`, 4, 3)).toBe("\x1b[B\x1b[B")
  // The status row above is not the prompt's.
  expect(await click(`${rows}\x1b[4;9H`, 4, 0)).toBeNull()
})

test("rows outside a box, hidden cursors and programs that take the mouse are left alone", async () => {
  expect(await click(box("hello", 8), 4, 1)).toBeNull()
  // A box below another: the first one's end is between them.
  expect(await click("│  a\r\n╰─ b\r\n│  c", 4, 0)).toBeNull()
  expect(await click(`${box("hello", 8)}\x1b[?25l`, 4)).toBeNull()
  expect(await click(`${box("hello", 8)}\x1b[?1000h`, 4)).toBeNull()
})

test("application cursor keys are honoured", async () => {
  expect(await click(`${box("hello", 8)}\x1b[?1h`, 7)).toBe("\x1bOD")
})
