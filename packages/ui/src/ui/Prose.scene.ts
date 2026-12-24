import { Html } from "@effect/ui/html"
import { HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { chartSvgFor, SvgFigureMount } from "./figures.ts"
import { isArtifactLink, linkKind, parseLenient, Prose, smsBody } from "./Prose.ts"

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

const ShownFigures = Html.component({
  name: "ShownFigures",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  view: (h) => Prose(h, h.props.text, { figures: true }),
})

// The shape jessica sent: Messages' group form, a long percent-encoded body
// with `~` either side of an amount (which read as strikethrough) and `_`s.
const smsUrl =
  "sms:/open?addresses=+15550100001,+15550100002&body=Hey%20JT%2C%20we%20went%20~1%2C920%20over~%2C%20see%20the_plan_doc.%0A%0A2.%20Then%20we%20settle%20up."
const smsLink = `Here it is:\n\n[Tap to send to Saul + JT](${smsUrl})`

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
  it.effect(
    "an sms: link is an action with its text, the href as written, and a copy of its message",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Shown, { text: smsLink })
        s.expect(Locator.tag("a")).toHaveCount(1)
        s.expect(Locator.text("Tap to send to Saul + JT"))
          .toExist()
          .expect(Locator.attr("href", smsUrl))
          .toHaveCount(1)
          .expect(Locator.attr("class", "prose-link prose-action"))
          .toHaveCount(1)
        // It opens Messages in place, not in a blank tab.
        s.expect(Locator.attr("target")).toHaveCount(0)
        s.expect(Locator.tag("del")).toHaveCount(0)
        s.expect(Locator.tag("em")).toHaveCount(0)
        s.expect(Locator.text("Copy message")).toExist()
        s.expect(Locator.attr("class", "prose-copy-text")).toHaveAttribute(
          "data-text",
          "Hey JT, we went ~1,920 over~, see the_plan_doc.\n\n2. Then we settle up.",
        )
      }),
  )

  it.effect("tel:, mailto: and facetime: links are actions too, with no copy button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Shown, {
        text: "[Call](tel:+15550100001), [write](mailto:a@example.com?subject=Hi%20there) or [FaceTime](facetime:+15550100001).",
      })
      s.expect(Locator.attr("class", "prose-link prose-action")).toHaveCount(3)
      s.expect(Locator.attr("href", "tel:+15550100001")).toHaveText("Call")
      s.expect(Locator.attr("href", "mailto:a@example.com?subject=Hi%20there")).toHaveText("write")
      s.expect(Locator.attr("href", "facetime:+15550100001")).toHaveText("FaceTime")
      s.expect(Locator.text("Copy message")).toHaveCount(0)
    }),
  )

  it.effect("figures draw a chart under a numeric table and an SVG fence as an image", () =>
    Effect.gen(function* () {
      const text = [
        "| Model | Input | Output |",
        "|---|---:|---:|",
        "| **One** | **$1.00** | $3.00 |",
        "| Two | $2.00 | $4.00 |",
        "| Three | $5.00 | $6.00 |",
        "",
        "```svg",
        '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="var(--accent)"/></svg>',
        "```",
      ].join("\n")
      const chart = chartSvgFor(
        ["Model", "Input", "Output"],
        [
          ["**One**", "**$1.00**", "$3.00"],
          ["Two", "$2.00", "$4.00"],
          ["Three", "$5.00", "$6.00"],
        ],
      )
      expect(chart).toBeDefined()
      const s = yield* HtmlScene.make(ShownFigures, { text })
      s.expectMount(SvgFigureMount({ source: chart! })).expectMount(
        SvgFigureMount({
          source:
            '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="var(--accent)"/></svg>',
        }),
      )
      s.expect(Locator.attr("class", "prose-figure-group flex min-w-0 flex-col gap-2")).toHaveCount(
        1,
      )
      s.expect(Locator.attr("class", "prose-figure prose-chart")).toHaveCount(1)
      s.expect(Locator.attr("class", "prose-figure prose-svg-figure")).toHaveCount(1)
      // The SVG fence is drawn, not left as code.
      s.expect(Locator.tag("pre")).toHaveCount(0)
      const plain = yield* HtmlScene.make(Shown, { text })
      plain.expect(Locator.attr("class", "prose-figure prose-chart")).toHaveCount(0)
      plain.expect(Locator.tag("pre")).toHaveCount(1)
    }),
  )

  it.effect("a table too small to chart has no chart", () =>
    Effect.gen(function* () {
      const text = ["| Name | Value |", "|---|---:|", "| One | 1 |"].join("\n")
      const s = yield* HtmlScene.make(ShownFigures, { text })
      s.expect(Locator.attr("class", "prose-figure prose-chart")).toHaveCount(0)
    }),
  )

  it.effect("a link to any other scheme reads as its text, URL and all, unformatted", () =>
    Effect.gen(function* () {
      const text = "Never [this](javascript:alert(1)//~x~_y_) or [that](data:text/html,~a~)."
      const s = yield* HtmlScene.make(Shown, { text })
      s.expect(Locator.tag("a")).toHaveCount(0)
      s.expect(Locator.tag("del")).toHaveCount(0)
      s.expect(Locator.tag("em")).toHaveCount(0)
      s.expect(Locator.text(text)).toExist()
    }),
  )

  it.effect("a bare URL is never formatted: no strikethrough or emphasis inside it", () =>
    Effect.gen(function* () {
      const text = `Paste ${smsUrl} or https://example.com/a~b~/c_d_e?q=1%2C2 here.`
      const s = yield* HtmlScene.make(Shown, { text })
      s.expect(Locator.tag("del")).toHaveCount(0)
      s.expect(Locator.tag("em")).toHaveCount(0)
      s.expect(Locator.text(smsUrl)).toExist()
      s.expect(Locator.attr("href", "https://example.com/a~b~/c_d_e?q=1%2C2")).toHaveCount(1)
    }),
  )

  it("an sms: link survives a line the parser refuses for something else", () => {
    const shown = JSON.stringify(parseLenient(`[Tap](${smsUrl}) and <div>`))
    expect(shown).toContain(`"url":${JSON.stringify(smsUrl)}`)
    expect(shown).not.toContain("throne-link")
    expect(shown).not.toContain("Strikethrough")
  })

  it("keeps the scheme allowlist explicit", () => {
    expect(linkKind("https://example.com")).toBe("web")
    expect(linkKind("/relative")).toBe("web")
    for (const url of ["sms:+1555", "tel:+1555", "mailto:a@b.c", "facetime:+1555"])
      expect(linkKind(url)).toBe("app")
    for (const url of [
      "javascript:alert(1)",
      "JaVa\tscript:x",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc",
    ])
      expect(linkKind(url)).toBeUndefined()
    expect(smsBody("sms:+1555;?&body=Hi%20you")).toBe("Hi you")
    expect(smsBody("sms:+1555")).toBeUndefined()
    expect(smsBody("tel:+1555?body=x")).toBeUndefined()
  })
})
