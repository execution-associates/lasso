// A click in omp's prompt, as arrow keys: omp takes no clicks there, so throne
// walks its cursor to the cell instead. The row comes first; where the cursor
// lands on it is omp's choice, so the column is counted once it is there.

import type { IBufferCell, IBufferLine, Terminal } from "@xterm/xterm"

/** What omp's composer shapes draw around the text: borders, edges and the `❯` gutter. */
const chrome = /^[\s│┃╭╮╰╯─━▐▌❯]*$/

const empty = (cell: IBufferCell | undefined): boolean => !cell || chrome.test(cell.getChars())

const sameColour = (a: IBufferCell | undefined, b: IBufferCell | undefined): boolean =>
  a?.getFgColorMode() === b?.getFgColorMode() && a?.getFgColor() === b?.getFgColor()

/**
 * Whether what follows the cursor is omp's suggestion for the word before it,
 * which Right would accept: one colour to the end, and not the word's own.
 */
const suggested = (line: IBufferLine, cursor: number, end: number): boolean => {
  const first = line.getCell(cursor)
  if (sameColour(line.getCell(cursor - 1), first)) return false
  for (let at = cursor + 1; at < end; at++) {
    if (!sameColour(first, line.getCell(at))) return false
  }
  return true
}

/** How far the cursor moves to reach `column`, in characters: negative is left. */
export const stepsToColumn = (line: IBufferLine, cursor: number, column: number): number => {
  // Past either end of a row an arrow goes on to the next one, so the text bounds it.
  let start = 0
  while (start < cursor && empty(line.getCell(start))) start++
  let end = line.length
  while (end > cursor && empty(line.getCell(end - 1))) end--
  if (start < cursor && cursor < end && suggested(line, cursor, end)) end = cursor
  let target = Math.min(Math.max(column, start), end)
  // The second cell of a wide character is the character itself, not after it.
  if (target < end && line.getCell(target)?.getWidth() === 0) target--
  // A wide character is one step: its second cell has no width.
  let steps = 0
  for (let at = Math.min(cursor, target); at < Math.max(cursor, target); at++) {
    if (line.getCell(at)?.getWidth() !== 0) steps++
  }
  return target < cursor ? -steps : steps
}

const arrows = (term: Terminal, steps: number, back: string, on: string): string =>
  `${term.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b["}${steps < 0 ? back : on}`.repeat(
    Math.abs(steps),
  )

/** The keys that bring the cursor to a column of its own row. */
export const arrowsToColumn = (term: Terminal, column: number): string => {
  const buffer = term.buffer.active
  const line = buffer.getLine(buffer.baseY + buffer.cursorY)
  return line ? arrows(term, stepsToColumn(line, buffer.cursorX, column), "D", "C") : ""
}

/**
 * The keys that bring the cursor to a clicked row of the view ("" for its own),
 * or null where a click moves nothing. Another row must be in the same box: its
 * left border runs unbroken between the two, and `╰` closes it.
 */
export const arrowsToRow = (term: Terminal, row: number): string | null => {
  const buffer = term.buffer.active
  // A program that takes the mouse handles its own clicks, and a hidden cursor
  // is a menu's, where an arrow would change the choice.
  if (term.modes.mouseTrackingMode !== "none" || !term.modes.showCursor) return null
  if (buffer.viewportY !== buffer.baseY) return null
  const from = buffer.cursorY
  const last = Math.max(from, row)
  for (let at = Math.min(from, row); from !== row && at <= last; at++) {
    const border = buffer
      .getLine(buffer.baseY + at)
      ?.translateToString(true)
      .trimStart()[0]
    if (border !== "│" && !(border === "╰" && at === last)) return null
  }
  return arrows(term, row - from, "A", "B")
}
