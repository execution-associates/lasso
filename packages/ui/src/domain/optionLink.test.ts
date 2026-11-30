import { describe, expect, it } from "vitest"
import { optionLink } from "./chat.ts"

describe("optionLink", () => {
  it("draws app links in place and pages in a new tab", () => {
    expect(optionLink({ id: "a", label: "Text", url: "sms:+15551234567&body=hi" })).toEqual({
      href: "sms:+15551234567&body=hi",
      kind: "sms",
    })
    expect(optionLink({ id: "a", label: "Call", url: "tel:+15551234567" })?.kind).toBe("tel")
    expect(optionLink({ id: "a", label: "Mail", url: "mailto:a@b.c" })?.kind).toBe("mailto")
    expect(optionLink({ id: "a", label: "WA", url: "https://wa.me/1555" })?.kind).toBe("web")
  })
  it("never draws a link the rule refuses", () => {
    expect(optionLink({ id: "a", label: "x" })).toBeUndefined()
    expect(optionLink({ id: "a", label: "x", url: "javascript:alert(1)" })).toBeUndefined()
    expect(optionLink({ id: "a", label: "x", url: "data:text/html,x" })).toBeUndefined()
    expect(optionLink({ id: "a", label: "x", url: "http://x.test" })).toBeUndefined()
  })
})
