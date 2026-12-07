import { describe, expect, it } from "vitest"
import { helpMatches } from "./Help.ts"

const keysOf = (query: string) =>
  helpMatches(query).flatMap((group) => group.keys.map(([key]) => key))

describe("the shortcuts' search", () => {
  it("shows every shortcut for an empty query", () => {
    expect(keysOf("").length).toBeGreaterThan(10)
    expect(keysOf("   ")).toEqual(keysOf(""))
  })

  it("finds a shortcut by what it does, any case, every word", () => {
    expect(keysOf("BOT terminal")).toEqual(["⌘⇧J"])
    expect(keysOf("sidebar")).toEqual(["⌘B"])
    expect(keysOf("hide pane")).toEqual(["⌘⇧Enter", "⌘\\"])
  })

  it("finds a shortcut by its keys spelled out", () => {
    expect(keysOf("cmd shift j")).toEqual(["⌘⇧J"])
    expect(keysOf("command j inbox")).toEqual(["⌘J"])
  })

  it("drops a group with nothing left, and finds nothing for nonsense", () => {
    expect(helpMatches("card").map((group) => group.title)).toEqual(["On Now"])
    expect(helpMatches("zzzz")).toEqual([])
  })
})
