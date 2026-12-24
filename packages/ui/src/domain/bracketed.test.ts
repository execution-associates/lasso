import { describe, expect, it } from "vitest"
import { bracketedLabel, bracketedOf, bracketedPreview } from "./bracketed.ts"

describe("bracketedOf", () => {
  it("lifts a job's channel post out, named by its job", () => {
    const found = bracketedOf(
      '<channel source="throne-channel" job="exa-mail" trigger="webhook">\nNew email to jessica.\n\nPayload…\n</channel>',
    )
    expect(found?.rest).toBe("")
    expect(found?.blocks).toHaveLength(1)
    const [block] = found!.blocks
    expect(bracketedLabel(block!)).toBe("Job exa-mail · webhook")
    expect(bracketedPreview(block!)).toBe("New email to jessica.")
  })

  it("names a peer session's message by its sender, and keeps the person's words around blocks", () => {
    const found = bracketedOf(
      'look at this\n<cross-session-message from="uds:/x.sock" from-name="mj-setup">\nMJ setup done.\n</cross-session-message>\n<system-reminder>\nbe brief\n</system-reminder>',
    )
    expect(found?.rest).toBe("look at this")
    expect(found?.blocks.map(bracketedLabel)).toEqual(["Message from mj-setup", "System reminder"])
  })

  it("leaves a tag named in passing, or one never closed, as written", () => {
    expect(bracketedOf("wrap it in a <div> please")).toBeUndefined()
    expect(bracketedOf("<note>\nno close")).toBeUndefined()
    expect(bracketedOf("plain words")).toBeUndefined()
  })
})
