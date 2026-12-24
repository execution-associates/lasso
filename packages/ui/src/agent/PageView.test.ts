import { describe, expect, it } from "@effect/vitest"
import { addressFrame, heldNotice, pageSrc, pageVersion } from "./PageView.ts"

describe("an address's frame", () => {
  it("may ask to reach a private network, so a tailnet address loads from throne's public page", () => {
    const frame = addressFrame()
    const allow = (frame.getAttribute("allow") ?? "").split(";").map((name) => name.trim())
    expect(allow).toEqual(
      expect.arrayContaining(["local-network-access", "local-network", "loopback-network"]),
    )
  })

  // A page at a URL is driven in here (a remote screencast viewer, say): taking
  // any of these away breaks it.
  it("keeps its own origin, runs its scripts and forms, and sends no referrer", () => {
    const frame = addressFrame()
    expect(frame.tagName).toBe("IFRAME")
    expect(frame.getAttribute("sandbox")?.split(" ")).toEqual([
      "allow-scripts",
      "allow-forms",
      "allow-popups",
      "allow-popups-to-escape-sandbox",
      "allow-modals",
      "allow-downloads",
      "allow-same-origin",
    ])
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

describe("a file's page", () => {
  it("reads its version from throne's header, which a proxy leaves alone", () => {
    const headers = new Headers({ "throne-page-version": "17645-1", etag: 'W/"other"' })
    expect(pageVersion(headers)).toBe("17645-1")
  })

  it("falls back to the ETag, and to nothing, when there is no header", () => {
    expect(pageVersion(new Headers({ etag: '"17645-1"' }))).toBe('"17645-1"')
    expect(pageVersion(new Headers())).toBe("")
  })

  it("loads even without a version, and each version afresh", () => {
    expect(pageSrc("/api/pages/t1/abc", "")).toBe("/api/pages/t1/abc")
    expect(pageSrc("/api/pages/t1/abc", '"1-2"')).toBe("/api/pages/t1/abc?v=%221-2%22")
  })
})
