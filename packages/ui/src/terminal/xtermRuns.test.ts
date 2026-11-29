import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"
import { isXtermModule, splitGlyphRuns } from "./xtermRuns"

const path = createRequire(import.meta.url).resolve("@xterm/xterm/lib/xterm.mjs")

describe("splitGlyphRuns", () => {
  test("finds its places in the xterm lasso installs", () => {
    expect(isXtermModule(path)).toBe(true)
    const code = readFileSync(path, "utf8")
    const split = splitGlyphRuns(code)
    expect(split).not.toBe(code)
    expect(split).toContain("else if(this._lassoWasFill===this._lassoIsFill&&")
  })

  test("a span ends where a fill glyph meets text", () => {
    const code =
      'if(q=1,!I)I=this._document.createElement("span");else if(w&&(F&&u||!F&&!u&&x.bg===t)&&x.fg===T){}' +
      "_applyMinimumContrast(i,e,t,r){if(this._optionsService.rawOptions.minimumContrastRatio===1||Xs(r.getCode()))return!1}"
    expect(splitGlyphRuns(code)).toContain(
      "if(q=1,this._lassoWasFill=this._lassoIsFill,this._lassoIsFill=Xs(x.getCode()),!I)" +
        'I=this._document.createElement("span");' +
        "else if(this._lassoWasFill===this._lassoIsFill&&w&&(F&&u||!F&&!u&&x.bg===t)&&x.fg===T){}",
    )
  })

  test("throws when xterm's renderer is not the one it knows", () => {
    expect(() => splitGlyphRuns("export const nothing = 1")).toThrow(/changed shape/)
  })
})
