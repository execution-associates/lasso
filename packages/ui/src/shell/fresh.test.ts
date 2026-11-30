import { describe, expect, it } from "vitest"
import { entryOf } from "./fresh.ts"

describe("entryOf", () => {
  it("reads a build's hashed entry script, whatever order its attributes come in", () => {
    expect(
      entryOf('<head><script type="module" crossorigin src="/assets/index-Ab12.js"></script>'),
    ).toBe("/assets/index-Ab12.js")
    expect(entryOf('<script src="/assets/index-Cd34.js" type="module"></script>')).toBe(
      "/assets/index-Cd34.js",
    )
    expect(entryOf("<p>no script</p>")).toBeNull()
  })
})
