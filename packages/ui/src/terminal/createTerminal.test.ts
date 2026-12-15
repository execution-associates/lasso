import { expect, test } from "vitest"
import { createTerminal } from "./createTerminal.ts"

test("OMP status icons and plain input padding end in the same column", async () => {
  const term = createTerminal({ cols: 12, rows: 2 })
  try {
    const { promise, resolve } = Promise.withResolvers<void>()
    term.write("╭─🌳 🖥️ ▶──╮\r\n╰─        ─╯", resolve)
    await promise
    const buffer = term.buffer.active
    expect(buffer.getLine(0)?.getCell(11)?.getChars()).toBe("╮")
    expect(buffer.getLine(1)?.getCell(11)?.getChars()).toBe("╯")
  } finally {
    term.dispose()
  }
})
