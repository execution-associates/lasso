import { describe, expect, it } from "vitest"
import {
  addressOf,
  clampShare,
  horizontalOf,
  movedTab,
  newcomersOf,
  selectedOf,
  shownTab,
  sideOpen,
  tabsOf,
  terminalTab,
  withoutTab,
  withTab,
} from "./pane.ts"

describe("a pane's side area", () => {
  it("keeps the tabs in the person's order, then the children not yet placed", () => {
    expect(tabsOf(["a", "b", "c"], ["t:b", "files", "t:a"], ["files"])).toEqual([
      "t:b",
      "files",
      "t:a",
      "t:c",
    ])
  })

  it("keeps a page's tab while the pane keeps that page", () => {
    expect(tabsOf(["a"], ["p:x1", "t:a", "p:gone"], ["files"], ["x1"])).toEqual([
      "files",
      "p:x1",
      "t:a",
    ])
  })

  it("drops a gone child's tab, and a view this page does not have", () => {
    expect(tabsOf(["b"], ["t:a", "changes", "t:b", "files"], ["files"])).toEqual(["t:b", "files"])
  })

  it("with nothing kept, has its Files, then the children as tabs, oldest first", () => {
    expect(tabsOf(["a", "b"], undefined, ["files"])).toEqual(["files", "t:a", "t:b"])
    expect(tabsOf([], undefined, ["files"])).toEqual(["files"])
  })

  it("has its Asks while any are open: where the person put them, else after the kept tabs", () => {
    expect(tabsOf(["a"], ["files", "t:a"], ["files", "asks"])).toEqual(["files", "t:a", "asks"])
    expect(tabsOf(["a"], ["asks", "files", "t:a"], ["files", "asks"])).toEqual([
      "asks",
      "files",
      "t:a",
    ])
    expect(tabsOf(["a"], ["asks", "files", "t:a"], ["files"])).toEqual(["files", "t:a"])
    expect(sideOpen(undefined, tabsOf([], undefined, ["files", "asks"]))).toBe(true)
  })

  it("shows its Asks while they are open, then the tab shown before an ask brought them forward", () => {
    const pane = { selected: "asks", back: "files" }
    expect(shownTab(["files", "t:a", "asks"], pane)).toBe("asks")
    expect(shownTab(["files", "t:a"], pane)).toBe("files")
    expect(shownTab(["files", "t:a"], { selected: "asks" })).toBe("t:a")
    expect(shownTab(["files", "t:a"], { selected: "files", back: "t:a" })).toBe("files")
  })

  it("shows the side area as last chosen, else while it holds more than its Files", () => {
    expect(sideOpen(undefined, ["files"])).toBe(false)
    expect(sideOpen(undefined, ["files", "t:a"])).toBe(true)
    expect(sideOpen({ hidden: false }, ["files"])).toBe(true)
    expect(sideOpen({ hidden: true }, ["files", "t:a"])).toBe(false)
  })

  it("tells the children not yet among the tabs", () => {
    expect(newcomersOf(["a", "b"], ["t:a", "files"])).toEqual(["t:b"])
    expect(newcomersOf(["a"], undefined)).toEqual(["t:a"])
  })

  it("shows the selected tab while it is one, else the last", () => {
    expect(selectedOf(["files", "t:a"], "files")).toBe("files")
    expect(selectedOf(["files", "t:a"], "t:gone")).toBe("t:a")
    expect(selectedOf(["files", "t:a"], null)).toBe("t:a")
    expect(selectedOf([], "files")).toBeNull()
  })

  it("adds a tab once, at the end", () => {
    expect(withTab(["t:a"], "files")).toEqual(["t:a", "files"])
    expect(withTab(["files", "t:a"], "files")).toEqual(["files", "t:a"])
  })

  it("closing the shown tab shows its neighbour: the one after, or before at the end", () => {
    expect(withoutTab(["a", "b", "c"], "b", "b")).toEqual({ tabs: ["a", "c"], selected: "c" })
    expect(withoutTab(["a", "b", "c"], "c", "c")).toEqual({ tabs: ["a", "b"], selected: "b" })
    expect(withoutTab(["a"], "a", "a")).toEqual({ tabs: [], selected: null })
  })

  it("closing another tab leaves the shown one shown", () => {
    expect(withoutTab(["a", "b", "c"], "a", "c")).toEqual({ tabs: ["b", "c"], selected: "c" })
  })

  it("moves a dragged tab before or after the one it is dropped on", () => {
    expect(movedTab(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"])
    expect(movedTab(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"])
    expect(movedTab(["a", "b", "c"], "a", "c", true)).toEqual(["b", "c", "a"])
    expect(movedTab(["a", "b", "c"], "b", "b", true)).toEqual(["a", "b", "c"])
    expect(movedTab(["a", "b"], "gone", "a", false)).toEqual(["a", "b"])
  })

  it("a terminal's tab is its address; a view's has none", () => {
    expect(addressOf(terminalTab("box/t2"))).toBe("box/t2")
    expect(addressOf("files")).toBeNull()
  })
})

describe("a pane's shape", () => {
  it("sits beside from a laptop's width up, below under it, until the person turns it", () => {
    expect(horizontalOf(undefined, true)).toBe(true)
    expect(horizontalOf(undefined, false)).toBe(false)
    expect(horizontalOf({ orientation: "below" }, true)).toBe(false)
    expect(horizontalOf({ orientation: "beside" }, false)).toBe(true)
  })

  it("keeps the agent's share between 30% and 80%", () => {
    expect(clampShare(0.1)).toBe(0.3)
    expect(clampShare(0.95)).toBe(0.8)
    expect(clampShare(0.55)).toBe(0.55)
  })
})
