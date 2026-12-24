import { describe, expect, it } from "vitest"
import { parseLenient } from "./Prose.ts"
import { htmlAsMarkdown, relativeTo } from "./proseHtml.ts"

describe("htmlAsMarkdown", () => {
  it("leaves plain Markdown exactly as it is", () => {
    const text = "# Title\n\nSome *text* and `<div>` in code.\n\n    indented code\n"
    expect(htmlAsMarkdown(text)).toBe(text)
  })

  it("reads a centred block, its picture and its links", () => {
    const out = htmlAsMarkdown(
      [
        '<div align="center">',
        "",
        '<img src="brand/mark.png" alt="throne: the mark" width="460">',
        "",
        "**Run agents.",
        "Answer with a tap.**",
        "",
        "[Install](#install) · [Developing](docs/development.md)",
        "",
        "</div>",
      ].join("\n"),
    )
    expect(out).not.toMatch(/<\/?div|<img/)
    expect(out).toContain("![throne: the mark](brand/mark.png)")
    expect(out).toContain("[Developing](docs/development.md)")
  })

  it("turns a link around a picture into a linked picture", () => {
    expect(htmlAsMarkdown('<a href="a.mp4"><img src="poster.jpg" alt="The video"></a>')).toBe(
      "[![The video](poster.jpg)](a.mp4)",
    )
  })

  it("reads a table of screenshots as paragraphs, never as indented code", () => {
    const out = htmlAsMarkdown(
      [
        "<table>",
        "  <tr>",
        '    <td width="50%" valign="top">',
        '      <a href="now.jpg"><img src="now.jpg" alt="Now"></a><br>',
        "      <b>Now</b>: what needs you",
        "    </td>",
        "  </tr>",
        "</table>",
      ].join("\n"),
    )
    expect(out).toContain("[![Now](now.jpg)](now.jpg)")
    expect(out).toContain("**Now**: what needs you")
    expect(out.split("\n").every((line) => !/^\s{4}/.test(line))).toBe(true)
  })

  it("never touches code, fenced or inline", () => {
    const text =
      "Its `throne-<os>-<arch>` asset.\n\n```html\n<div><b>kept</b></div>\n```\n\n<b>bold</b>"
    const out = htmlAsMarkdown(text)
    expect(out).toContain("`throne-<os>-<arch>`")
    expect(out).toContain("<div><b>kept</b></div>")
    expect(out).toContain("**bold**")
  })

  it("keeps tags it does not know", () => {
    expect(htmlAsMarkdown("<b>x</b> and <stdio.h>")).toBe("**x** and <stdio.h>")
  })

  it("gives the parser something it reads whole", () => {
    const doc = parseLenient(
      htmlAsMarkdown(
        '<p align="center"><a href="v.mp4"><img src="p.jpg" alt="Poster" width="100%"></a></p>\n\n<p align="center"><sub><a href="v.mp4">Play</a> (70 s)</sub></p>',
      ),
    )
    const text = JSON.stringify(doc)
    expect(text).toContain('"Image"')
    expect(text).toContain('"Link"')
    expect(text).not.toContain("<p")
  })

  it("reads bold across a line break", () => {
    const text = JSON.stringify(parseLenient("**Run agents.\nAnswer with a tap.**"))
    expect(text).toContain('"Strong"')
  })
})

describe("relativeTo", () => {
  it("resolves beside the file", () => {
    expect(relativeTo("/home/dev/app/README.md", "docs/a.png")).toBe("/home/dev/app/docs/a.png")
    expect(relativeTo("/home/dev/app/docs/x.md", "../brand/m.png#top")).toBe(
      "/home/dev/app/brand/m.png",
    )
    expect(relativeTo("/home/dev/app/README.md", "./a%20b.png")).toBe("/home/dev/app/a b.png")
  })
  it("leaves the web, anchors and root paths alone", () => {
    expect(relativeTo("/a/README.md", "https://example.com/x.png")).toBeUndefined()
    expect(relativeTo("/a/README.md", "#install")).toBeUndefined()
    expect(relativeTo("/a/README.md", "/x.png")).toBeUndefined()
    expect(relativeTo("/a/README.md", "mailto:a@example.com")).toBeUndefined()
  })
})
