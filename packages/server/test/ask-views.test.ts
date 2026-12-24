import { describe, expect, test } from "bun:test"
import { AskViews } from "../src/ask-views.ts"

describe("which asks throne has on screen", () => {
  test("a page's word counts until it says none, and per terminal", () => {
    const views = new AskViews()
    views.mark("page1", "t7")
    expect(views.viewed("t7")).toBe(true)
    expect(views.viewed("t8")).toBe(false)
    views.mark("page2", "t7")
    views.mark("page1", null)
    // Another page still shows them.
    expect(views.viewed("t7")).toBe(true)
    views.mark("page2", "t8")
    expect(views.viewed("t7")).toBe(false)
    expect(views.viewed("t8")).toBe(true)
  })

  test("a word goes stale on its own", () => {
    let now = 1_000_000
    const views = new AskViews(() => now)
    views.mark("page1", "t7")
    now += 46_000
    expect(views.viewed("t7")).toBe(false)
  })

  test("a wait answers when the asks come on screen, or at its timeout", async () => {
    const views = new AskViews()
    const waiting = views.wait("t7", false, 5000)
    views.mark("page1", "t7")
    expect(await waiting).toBe(true)
    expect(await views.wait("t7", true, 20)).toBe(true)
    const off = views.wait("t7", true, 5000)
    views.mark("page1", null)
    expect(await off).toBe(false)
  })

  test("a viewer's id is a page's own", () => {
    expect(() => new AskViews().mark("../x", "t7")).toThrow()
  })
})
