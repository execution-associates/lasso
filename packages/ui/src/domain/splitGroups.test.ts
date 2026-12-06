import { describe, expect, it } from "vitest"
import { groupsOf, pickTab, placeShell } from "./splitGroups.ts"

describe("an agent's children, grouped into panes", () => {
  it("deals them as before until the person groups them: two or fewer alone, more as tabs", () => {
    expect(groupsOf(["a", "b"], undefined)).toEqual([
      { kids: ["a"], on: "a" },
      { kids: ["b"], on: "b" },
    ])
    expect(groupsOf(["a", "b", "c"], undefined, 1)).toEqual([{ kids: ["a", "b", "c"], on: "b" }])
  })

  it("puts a + 's shell as a tab of its pane, showing", () => {
    const dealt = groupsOf(["a", "b", "c"], undefined, 0)
    expect(placeShell(dealt, "d", { group: 0, as: "tab" })).toEqual([
      { kids: ["a", "b", "c", "d"], on: "d" },
    ])
  })

  it("puts a split's shell in a pane of its own, after the pane it was split from", () => {
    const two = groupsOf(["a", "b"], undefined)
    expect(placeShell(two, "c", { group: 0, as: "split" })).toEqual([
      { kids: ["a"], on: "a" },
      { kids: ["c"], on: "c" },
      { kids: ["b"], on: "b" },
    ])
    // Already drawn as a newcomer (the fleet was first): it moves, nothing is left empty.
    const drawn = groupsOf(["a", "b", "c"], [{ kids: ["a", "b"], on: "a" }])
    expect(drawn).toEqual([{ kids: ["a", "b", "c"], on: "a" }])
    expect(placeShell(drawn, "c", { group: 0, as: "split" })).toEqual([
      { kids: ["a", "b"], on: "a" },
      { kids: ["c"], on: "c" },
    ])
  })

  it("keeps the person's panes to the children still there, newcomers as tabs of the last", () => {
    const kept = [
      { kids: ["a", "b"], on: "b" },
      { kids: ["c"], on: "c" },
    ]
    // b closed: its pane shows its last; c closed: its pane goes; d arrived.
    expect(groupsOf(["a", "d"], kept)).toEqual([{ kids: ["a", "d"], on: "d" }])
    expect(pickTab(kept, "a")).toEqual([
      { kids: ["a", "b"], on: "a" },
      { kids: ["c"], on: "c" },
    ])
  })
})
