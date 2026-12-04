import { describe, expect, it } from "vitest"
import { highlightLines, languageOf } from "./highlight.ts"

describe("highlight", () => {
  it("knows a language by extension, alias or file name", () => {
    expect(languageOf("src/app.ts")).toBe("ts")
    expect(languageOf("isb.release.yaml")).toBe("yaml")
    expect(languageOf("include/x.h")).toBe("c")
    expect(languageOf("Makefile")).toBe("makefile")
    expect(languageOf("notes.unknownext")).toBeNull()
    expect(languageOf("LICENSE")).toBeNull()
  })

  it("colours a file's tokens line by line", () => {
    const lines = highlightLines("a.ts", "const a = 1\n// done\n")
    expect(lines).toHaveLength(2)
    expect(lines[0]!.map((p) => p.text).join("")).toBe("const a = 1")
    expect(lines[0]!.find((p) => p.text === "const")?.kind).toBe("hljs-keyword")
    expect(lines[1]).toEqual([{ text: "// done", kind: "hljs-comment" }])
  })

  it("keeps a token's colour on each line it spans, and blank lines empty", () => {
    const lines = highlightLines("a.ts", "/* one\n\ntwo */")
    expect(lines).toEqual([
      [{ text: "/* one", kind: "hljs-comment" }],
      [],
      [{ text: "two */", kind: "hljs-comment" }],
    ])
  })

  it("shows a file with no known language plain", () => {
    expect(highlightLines("LICENSE", "MIT\n<b>x</b>")).toEqual([
      [{ text: "MIT", kind: null }],
      [{ text: "<b>x</b>", kind: null }],
    ])
  })
})
