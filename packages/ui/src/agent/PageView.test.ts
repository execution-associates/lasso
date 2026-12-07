import { describe, expect, it } from "@effect/vitest"
import { addressFrame } from "./PageView.ts"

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
