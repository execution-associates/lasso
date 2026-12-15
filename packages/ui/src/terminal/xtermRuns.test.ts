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

  test("the installed renderer anchors mixed-width spans to the same grid", () => {
    const code = splitGlyphRuns(readFileSync(path, "utf8"))
    const helper = code.match(/let lassoEdge=0;const lassoSize=col=>\{.*?\};/)?.[0]
    expect(helper).toBeDefined()
    const width = helper!.match(/col\*([\w$]+)\*64/)![1]!
    const spans = helper!.match(/([\w$]+)\[.*?\.length-1\]/)![1]!
    const size = new Function(width, spans, `${helper}return lassoSize`)
    const runs: { style: { width?: string } }[] = []
    const finish = size(1000 / 119, runs)
    for (const end of [3, 7, 81, 83, 116, 119]) {
      runs.push({ style: {} })
      finish(end)
    }
    expect(runs.reduce((sum, run) => sum + parseFloat(run.style.width!), 0)).toBe(1000)
  })

  test("throws when xterm's renderer is not the one it knows", () => {
    expect(() => splitGlyphRuns("export const nothing = 1")).toThrow(/changed shape/)
  })
})
