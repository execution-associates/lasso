import { afterEach, describe, expect, it, vi } from "vitest"
import { comboLabel, comboOf, defaultKeys, rowsFor, takenBy, withShortcut } from "./shortcuts.ts"

const on = (platform: string) =>
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform as never)

const press = (key: string, held: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey", true>>) =>
  comboOf({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...held })

afterEach(() => vi.restoreAllMocks())

describe("shortcuts", () => {
  it("a Mac's are ⌘, Ctrl left to its text fields", () => {
    on("MacIntel")
    expect(defaultKeys("new-task")).toBe("mod+e")
    expect(rowsFor("mod+e")).toEqual([
      { key: "e", ctrl: false, meta: true, alt: false, shift: false },
    ])
    expect(press("e", { metaKey: true })).toBe("mod+e")
    expect(press("e", { ctrlKey: true })).toBe("ctrl+e")
  })

  it("elsewhere they are Ctrl, and New task has no key", () => {
    on("Linux x86_64")
    expect(defaultKeys("new-task")).toBe("")
    expect(rowsFor("mod+k")).toMatchObject([{ key: "k", ctrl: true, meta: false }])
  })

  it("a recorded + fires on the key that was pressed", () => {
    on("Linux x86_64")
    const combo = press("+", { ctrlKey: true, shiftKey: true })!
    expect(rowsFor(combo).map((row) => row.key)).toEqual(["+"])
    expect(comboLabel(combo)).toBe("⌘⇧+")
  })

  it("removing New task's key keeps another that has a Mac's default for it", () => {
    const chosen = { sidebar: "mod+e", "new-task": "mod+shift+e" }
    const removed = withShortcut("new-task", "", chosen)
    expect(removed.next).toEqual({ sidebar: "mod+e", "new-task": "" })
    expect(removed.taken).toEqual([])
    expect(withShortcut("new-task", null, { "new-task": "" }).next).toEqual({})
  })
  it("finds a key taken on either platform", () => {
    on("Linux x86_64")
    // New task has ⌘E on a Mac, though none here.
    expect(takenBy("sidebar", { sidebar: "mod+e" }).map((one) => one.id)).toEqual(["new-task"])
    // ⌃K recorded on a Mac is the palette's Ctrl+K elsewhere.
    expect(takenBy("now", { now: "ctrl+k" }).map((one) => one.id)).toEqual(["palette"])
  })
})
