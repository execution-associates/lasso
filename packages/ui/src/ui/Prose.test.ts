import { describe, expect, it } from "vitest"
import { parseLenient } from "./Prose.ts"

const tags = (text: string) =>
  JSON.stringify(parseLenient(text))
    .match(/"_tag":"(\w+)"/g)
    ?.map((one) => one.slice(8, -1))

describe("a word before a colon that names a scheme", () => {
  it("closes the bold it ends, as a word", () => {
    // "data:" is a scheme, but "data:**" is no URL: the ** closes the bold.
    expect(tags("**→ Real data:** the dev server's")).toEqual([
      "Paragraph",
      "Strong",
      "Text",
      "Text",
    ])
    expect(tags("**Phone tel:** call me")).toEqual(["Paragraph", "Strong", "Text", "Text"])
  })

  it("still escapes emphasis inside a bare URL", () => {
    expect(JSON.stringify(parseLenient("see data:text/plain;a_b_c here"))).toContain("a_b_c")
  })
})
