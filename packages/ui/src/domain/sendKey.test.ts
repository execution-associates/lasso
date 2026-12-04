import { afterEach, describe, expect, it, vi } from "vitest"
import { enterKeyHint, sendHint, sends, setSendKey } from "./sendKey.ts"

const onScreenKeyboard = (touch: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: touch, media: query }))

describe("how a chat's reply box sends", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setSendKey("enter")
  })

  it("by default Enter sends and Shift+Enter is a new line", () => {
    setSendKey("enter")
    expect(sends({ key: "Enter", shift: false })).toBe(true)
    expect(sends({ key: "Enter", shift: true })).toBe(false)
    expect(sends({ key: "Enter", shift: false, composing: true })).toBe(false)
    expect(sends({ key: "a", shift: false })).toBe(false)
  })

  it("set to ⌘/Ctrl+Enter, Enter is a new line and ⌘/Ctrl+Enter sends", () => {
    setSendKey("mod-enter")
    expect(sends({ key: "Enter", shift: false })).toBe(false)
    expect(sends({ key: "Enter", shift: false, meta: true })).toBe(true)
    expect(sends({ key: "Enter", shift: false, ctrl: true })).toBe(true)
    expect(sends({ key: "Enter", shift: false, meta: true, composing: true })).toBe(false)
  })

  it("on an on-screen keyboard, return is a new line and names no key to send with", () => {
    onScreenKeyboard(true)
    setSendKey("enter")
    expect(sends({ key: "Enter", shift: false })).toBe(false)
    expect(enterKeyHint()).toBe("enter")
    expect(sendHint()).toBe("")
  })

  it("with a hovering pointer, return sends", () => {
    onScreenKeyboard(false)
    expect(sends({ key: "Enter", shift: false })).toBe(true)
    expect(enterKeyHint()).toBe("send")
    expect(sendHint()).toBe("Enter sends")
  })
})
