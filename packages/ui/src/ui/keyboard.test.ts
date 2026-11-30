import { describe, expect, it } from "vitest"

// It needs a DOM: vitest has one (happy-dom), `bun test` at the root has none.
describe.skipIf(typeof document === "undefined")("the on-screen keyboard", () => {
  it("sizes the app to what is visible and hides the tab bar while a field is typed in", async () => {
    const viewport = Object.assign(new EventTarget(), {
      height: window.innerHeight,
      offsetTop: 0,
    })
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => viewport })
    const { followKeyboard } = await import("./keyboard.ts")
    followKeyboard()
    const field = document.createElement("textarea")
    document.body.append(field)
    const root = document.documentElement

    field.focus()
    viewport.height = window.innerHeight - 336
    viewport.offsetTop = 40
    viewport.dispatchEvent(new Event("resize"))
    expect(root.classList.contains("keyboard-up")).toBe(true)
    expect(root.style.getPropertyValue("--vvh")).toBe(`${window.innerHeight - 336}px`)
    expect(root.style.getPropertyValue("--vv-top")).toBe("40px")

    // The keyboard goes down: the app takes the whole height again.
    viewport.height = window.innerHeight
    viewport.offsetTop = 0
    field.blur()
    viewport.dispatchEvent(new Event("resize"))
    expect(root.classList.contains("keyboard-up")).toBe(false)

    // A smaller visible part with nothing focused (a pinch zoom) is no keyboard.
    viewport.height = window.innerHeight - 336
    viewport.dispatchEvent(new Event("resize"))
    expect(root.classList.contains("keyboard-up")).toBe(false)
  })
})
