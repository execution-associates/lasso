import { describe, expect, it } from "vitest"
import { matches, type PaletteItem } from "./Palette.ts"

const item = (id: string, label: string, group: PaletteItem["group"]): PaletteItem => ({
  id,
  label,
  hint: "",
  group,
})

describe("matches", () => {
  const items = [
    item("ask:1", "Deploy the docs site?", "Needs you"),
    item("bot:docs", "docs", "Bots"),
    item("agent:t1", "docs build", "Agents"),
    item("settings:models", "docs", "Settings"),
  ]

  it("puts asks, agents and bots first, in that order, whatever matches best", () => {
    expect(matches(items, "docs").map((one) => one.id)).toEqual([
      "ask:1",
      "agent:t1",
      "bot:docs",
      "settings:models",
    ])
  })

  it("searches only what is done when Done is on, and all of it untyped", () => {
    const done = Array.from({ length: 50 }, (_, at) => item(`parked:${at}`, `docs ${at}`, "Done"))
    const all = [...items, ...done]
    expect(matches(all, "docs", true).every((one) => one.group === "Done")).toBe(true)
    expect(matches(all, "", true)).toHaveLength(50)
    expect(matches(all, "zzz", true)).toEqual([])
  })
})
