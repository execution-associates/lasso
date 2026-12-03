import { describe, expect, it } from "vitest"
import { sends, setSendKey } from "./sendKey.ts"

describe("how a chat's reply box sends", () => {
  it("by default Enter is a new line and ⌘/Ctrl+Enter sends", () => {
    setSendKey("mod-enter")
    expect(sends({ key: "Enter", shift: false })).toBe(false)
    expect(sends({ key: "Enter", shift: false, meta: true })).toBe(true)
    expect(sends({ key: "Enter", shift: false, ctrl: true })).toBe(true)
    expect(sends({ key: "Enter", shift: false, meta: true, composing: true })).toBe(false)
  })

  it("set to Enter, Enter sends and Shift+Enter is a new line", () => {
    setSendKey("enter")
    expect(sends({ key: "Enter", shift: false })).toBe(true)
    expect(sends({ key: "Enter", shift: true })).toBe(false)
    expect(sends({ key: "a", shift: false })).toBe(false)
    setSendKey("mod-enter")
  })
})
