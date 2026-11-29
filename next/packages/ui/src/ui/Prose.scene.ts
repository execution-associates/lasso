import { Html } from "@effect/ui/html"
import { HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { isArtifactLink, parseLenient, Prose } from "./Prose.ts"

// The answer the person compared with claude.ai's (t4q, "Effect UI Kit Best Practices").
const answer = `**The app is on TestFlight and you're invited**: open the TestFlight app on your phone and install **Effect UI Patterns**.

**→ What I set up on Apple's side, with your code:**
- **The app's ID and signing profile**, on your existing distribution certificate.
- **An "Internal" tester group** with you in it, so every future \`scripts/ios-release.sh release\` reaches your phone.

**→ The doc is updated** with the four Apple steps.

[Effect UI Patterns · Prototype](https://claude.ai/artifact/FsLinPqWsSxJKs9YA5iUe9) · [Docs](https://example.com/docs)`

const Shown = Html.component({
  name: "Shown",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) => Prose(h, h.props.text),
})

const tags = (text: string) => parseLenient(text).blocks.map((block) => block._tag)

describe("Prose", () => {
  it.effect(
    "draws paragraphs apart, a bullet list, a code chip and real links, an artifact marked",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Shown, { text: answer })
        // Four paragraphs, and each list item's own.
        s.expect(Locator.tag("p")).toHaveCount(6)
        s.expect(Locator.tag("ul")).toHaveCount(1)
        s.expect(Locator.tag("li")).toHaveCount(2)
        s.expect(Locator.tag("code")).toHaveText("scripts/ios-release.sh release")
        s.expect(Locator.text("Effect UI Patterns · Prototype"))
          .toHaveAttribute("href", "https://claude.ai/artifact/FsLinPqWsSxJKs9YA5iUe9")
          .expect(Locator.text("Effect UI Patterns · Prototype"))
          .toHaveAttribute("target", "_blank")
          .expect(Locator.text("Effect UI Patterns · Prototype"))
          .toHaveAttribute("rel", "noopener noreferrer")
        s.expect(Locator.attr("class", "glyph glyph-artifact")).toHaveCount(1)
      }),
  )

  it.effect("a code block keeps its text whole and has a copy button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, {
        text: "Run:\n\n```sh\nbun test\nbun run build\n```",
      })
      s.expect(Locator.tag("pre")).toHaveText("bun test bun run build")
      s.expect(Locator.attr("aria-label", "Copy the code")).toExist()
    }),
  )

  it.effect("an unsafe link is text, never a link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, { text: "Click [here](javascript:alert(1)) now." })
      s.expect(Locator.tag("a")).toHaveCount(0)
      s.expect(Locator.text("Click [here](javascript:alert(1)) now.")).toExist()
    }),
  )

  it("reads what the parser refuses as text instead of failing", () => {
    expect(tags("Use a <div> here.\n\n<details>x</details>")).toEqual(["Paragraph", "Paragraph"])
    expect(tags("text[^1]\n\n[^1]: note")).toEqual(["Paragraph", "Paragraph"])
    expect(tags("[a][b]\n\n[b]: https://x.y")).toEqual(["Paragraph", "Paragraph"])
    expect(tags("::Name\n\nafter")).toEqual(["Paragraph", "Paragraph"])
    // HTML inside inline code stays code.
    const inline = parseLenient("Use `<div>` and <span>.").blocks[0]
    expect(JSON.stringify(inline)).toContain('"InlineCode","value":"<div>"')
  })

  it("turns task boxes into their glyphs and leaves fenced code alone", () => {
    const list = JSON.stringify(parseLenient("- [ ] todo\n- [x] done"))
    expect(list).toContain("☐ todo")
    expect(list).toContain("☑ done")
    const fenced = JSON.stringify(parseLenient("```\n- [ ] raw <b>\n```"))
    expect(fenced).toContain("- [ ] raw <b>")
  })

  it("marks only claude.ai artifact links", () => {
    expect(isArtifactLink("https://claude.ai/artifact/abc")).toBe(true)
    expect(isArtifactLink("https://claude.ai/code/artifact/abc")).toBe(true)
    expect(isArtifactLink("https://claude.ai.evil.com/artifact/abc")).toBe(false)
    expect(isArtifactLink("https://example.com/artifact/abc")).toBe(false)
  })
})
