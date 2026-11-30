import { describe, expect, it } from "vitest"
import { openableLink } from "./links"

describe("openableLink", () => {
  it("keeps web and mail links", () => {
    expect(openableLink("https://example.com/f/abc_123")).toBe("https://example.com/f/abc_123")
    expect(openableLink("http://localhost:3000/")).toBe("http://localhost:3000/")
    expect(openableLink("mailto:someone@example.com")).toBe("mailto:someone@example.com")
  })

  it("refuses anything a tab should not be sent to", () => {
    expect(openableLink("javascript:alert(1)")).toBeNull()
    expect(openableLink("file:///etc/passwd")).toBeNull()
    expect(openableLink("data:text/html,<script>1</script>")).toBeNull()
    expect(openableLink("not a link")).toBeNull()
  })
})
