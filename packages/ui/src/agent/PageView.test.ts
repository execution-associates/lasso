import { describe, expect, it } from "@effect/vitest"
import { addressFrame, heldNotice } from "./PageView.ts"

describe("an address's frame", () => {
  it("may ask to reach a private network, so a tailnet address loads from lasso's public page", () => {
    const frame = addressFrame()
    const allow = (frame.getAttribute("allow") ?? "").split(";").map((name) => name.trim())
    expect(allow).toEqual(
      expect.arrayContaining(["local-network-access", "local-network", "loopback-network"]),
    )
  })

  it("keeps its own origin, and sends no referrer", () => {
    const frame = addressFrame()
    expect(frame.getAttribute("sandbox")?.split(" ")).toContain("allow-same-origin")
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer")
  })
})

describe("an address that hasn't loaded", () => {
  it("says to allow local network access when the browser blocks it", () => {
    expect(heldNotice("denied")).toMatch(/Allow Local network access/)
  })

  it("says to answer the browser's question while it waits", () => {
    expect(heldNotice("prompt")).toMatch(/choose Allow/)
  })

  it("names the other reasons where the permission isn't what holds it", () => {
    expect(heldNotice("granted")).toMatch(/refuse to be framed/)
    expect(heldNotice(undefined)).toMatch(/refuse to be framed/)
  })
})
