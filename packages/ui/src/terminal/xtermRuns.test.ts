import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes"
import type * as Xterm from "@xterm/xterm"
import { describe, expect, test, vi } from "vitest"
import { isXtermModule, splitGlyphRuns } from "./xtermRuns"

const path = createRequire(import.meta.url).resolve("@xterm/xterm/lib/xterm.mjs")

describe("splitGlyphRuns", () => {
  test("finds its places in the xterm throne installs", () => {
    expect(isXtermModule(path)).toBe(true)
    const code = readFileSync(path, "utf8")
    const split = splitGlyphRuns(code)
    expect(split).not.toBe(code)
    expect(split).toContain("else if(this._throneWasFill===this._throneIsFill&&")
  })

  test.skipIf(typeof document === "undefined")("mixed-width spans stay on the grid", async () => {
    const code = splitGlyphRuns(readFileSync(path, "utf8"))
    const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
    // Load the transformed module, not Vitest's externalized original.
    const { Terminal } = (await import(/* @vite-ignore */ url)) as typeof Xterm
    const term = new Terminal({ cols: 119, rows: 2, allowProposedApi: true })
    const host = document.body.appendChild(document.createElement("div"))
    // happy-dom has no font metrics. Give every glyph the same advance so
    // border/text separation can't pass just because their fonts differ.
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return { measureText: () => ({ width: 8 }) }
        }
      },
    )
    try {
      term.loadAddon(new UnicodeGraphemesAddon())
      term.open(host)
      const { promise, resolve } = Promise.withResolvers<void>()
      term.write("╭──text📁" + " ".repeat(109) + "╮\r\n", resolve)
      await promise
      // Force a fractional cell size in the pinned renderer without a layout engine.
      const internal = term as unknown as {
        _core: {
          _renderService: {
            _renderer: {
              value: {
                dimensions: { css: { cell: { width: number } } }
                renderRows(start: number, end: number): void
              }
            }
          }
        }
      }
      const renderer = internal._core._renderService._renderer.value
      renderer.dimensions.css.cell.width = 1000 / 119
      renderer.renderRows(0, 0)
      let edge = 0
      const runs = Array.from(
        host.querySelectorAll<HTMLElement>(".xterm-rows > div:first-child > span"),
        (span) => {
          edge += parseFloat(span.style.width)
          return [span.textContent.trim(), edge]
        },
      )
      expect(runs).toEqual([
        ["╭──", 25.203125],
        ["text", 58.828125],
        ["📁", 75.625],
        ["", 991.59375],
        ["╮", 1000],
      ])
    } finally {
      term.dispose()
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  test("throws when xterm's renderer is not the one it knows", () => {
    expect(() => splitGlyphRuns("export const nothing = 1")).toThrow(/changed shape/)
  })
})
