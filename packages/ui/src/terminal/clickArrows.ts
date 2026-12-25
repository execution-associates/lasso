// A click in omp's prompt, as arrow keys: omp takes no clicks there, so throne
// walks its cursor to the cell instead. The row comes first; where the cursor
// lands on it is omp's choice, so the column is counted once it is there.

import type { IBufferCell, IBufferLine, Terminal } from "@xterm/xterm"

/** What omp's composer shapes draw around the text: borders, edges and the `❯` gutter. */
const chrome = /^[\s│┃╭╮╰╯─━▐▌❯]*$/

const empty = (cell: IBufferCell | undefined): boolean => !cell || chrome.test(cell.getChars())

const sameColour = (a: IBufferCell | undefined, b: IBufferCell | undefined): boolean =>
  a?.getFgColorMode() === b?.getFgColorMode() && a?.getFgColor() === b?.getFgColor()

/** Whether a cell is in the plain text colour: the terminal's own, or the theme's, as omp writes it. */
const plain = (cell: IBufferCell | undefined, foreground: string | undefined): boolean =>
  !cell ||
  cell.isFgDefault() ||
  (cell.isFgRGB() && `#${cell.getFgColor().toString(16).padStart(6, "0")}` === foreground)

/**
 * Whether what follows the cursor is a suggestion, which Right would accept:
 * the rest of a word, or in an empty prompt a whole message. It is one colour to
 * the end, neither plain nor that of the text before it. Text in an unknown
 * theme's colour can pass for one when nothing precedes it: then no key is sent.
 */
const suggested = (
  line: IBufferLine,
  start: number,
  cursor: number,
  end: number,
  foreground: string | undefined,
): boolean => {
  const first = line.getCell(cursor)
  if (plain(first, foreground)) return false
  if (start < cursor && sameColour(line.getCell(cursor - 1), first)) return false
  for (let at = cursor + 1; at < end; at++) {
    if (!sameColour(first, line.getCell(at))) return false
  }
  return true
}

/**
 * The chips on a row (a pasted text or image, `📄 #1`), as [start, end): omp's
 * cursor crosses one in a single step. They are bold, as a keyword is, but a
 * keyword is letters only. With the cursor before it a chip is drawn plain: there
 * it is told by its icon and the word after.
 */
const chips = (line: IBufferLine, cursor: number): Array<readonly [number, number]> => {
  const found: Array<readonly [number, number]> = []
  for (let at = 0; at < line.length; at++) {
    const start = at
    let text = ""
    for (; at < line.length; at++) {
      const cell = line.getCell(at)
      if (!cell || (cell.getWidth() !== 0 && cell.isBold() === 0)) break
      text += cell.getChars()
    }
    if (/[^\p{L}]/u.test(text)) found.push([start, at])
  }
  if (found.some(([from]) => from === cursor)) return found
  const icon = line.translateToString(true, cursor)
  const plainChip = /^(?:\p{Extended_Pictographic}\uFE0F?|\p{Co}) [^\s]+/u.exec(icon)?.[0]
  if (plainChip === undefined) return found
  let end = cursor
  for (let left = plainChip.length; left > 0 && end < line.length; end++) {
    left -= line.getCell(end)?.getChars().length ?? 0
  }
  return [...found, [cursor, end]]
}

/** How far the cursor moves to reach `column`, in characters: negative is left. */
const stepsToColumn = (
  line: IBufferLine,
  cursor: number,
  column: number,
  foreground: string | undefined,
): number => {
  // Past either end of a row an arrow goes on to the next one, so the text bounds it.
  let start = 0
  while (start < cursor && empty(line.getCell(start))) start++
  let end = line.length
  while (end > cursor && empty(line.getCell(end - 1))) end--
  if (cursor < end && suggested(line, start, cursor, end, foreground)) end = cursor
  let target = Math.min(Math.max(column, start), end)
  const whole = chips(line, cursor)
  target = whole.find(([from, to]) => from < target && target < to)?.[0] ?? target
  // The second cell of a wide character is the character itself, not after it.
  if (target < end && line.getCell(target)?.getWidth() === 0) target--
  // A wide character is one step: its second cell has no width. So is a chip.
  let steps = 0
  for (let at = Math.min(cursor, target); at < Math.max(cursor, target); at++) {
    const inside = whole.some(([from, to]) => from < at && at < to)
    if (!inside && line.getCell(at)?.getWidth() !== 0) steps++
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
  if (!line) return ""
  const foreground = term.options.theme?.foreground?.toLowerCase()
  return arrows(term, stepsToColumn(line, buffer.cursorX, column, foreground), "D", "C")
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
