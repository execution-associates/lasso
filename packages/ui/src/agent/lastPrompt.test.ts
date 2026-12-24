import { describe, expect, it } from "vitest"
import type { ChatEvent } from "../domain/transcript.ts"
import { lastPrompt } from "./Chat.ts"

const user = (text: string, images?: ReadonlyArray<string>): ChatEvent =>
  ({ kind: "user", text, ...(images ? { images } : {}) }) as ChatEvent

describe("lastPrompt", () => {
  it("is the newest prompt, its whitespace folded", () => {
    expect(
      lastPrompt([
        user("first"),
        { kind: "text", text: "hi" } as ChatEvent,
        user("second\n\n  one"),
      ]),
    ).toBe("second one")
  })
  it("cuts a long prompt at its start", () => {
    const pinned = lastPrompt([user("x".repeat(1000))])
    expect(pinned?.length).toBe(281)
    expect(pinned?.endsWith("…")).toBe(true)
  })
  it("counts images sent alone and is absent with no prompt", () => {
    expect(lastPrompt([user("", ["a", "b"])])).toBe("2 images")
    expect(lastPrompt([])).toBeUndefined()
  })
  it("counts an image path as an image, not as words", () => {
    expect(lastPrompt([user("/home/me/.throne/uploads/dropped-files/shot.png")])).toBe("An image")
    expect(lastPrompt([user("fix this /tmp/a.png")])).toBe("fix this")
  })
})
