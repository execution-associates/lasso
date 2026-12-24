import { fromParsed, parseMarkdown, schema, toMarkdown } from "@throne/docs"
import { Awareness } from "y-protocols/awareness"
import { expect, it } from "vitest"
import { createEditor, externalImage, runAction } from "./rich.ts"

const options = { id: "doc", editable: false, byline: "", placeholder: "" }
it("renders only off-origin HTTPS images and preserves blocked Markdown", () => {
  const origin = "https://example.org"
  expect(externalImage("https://example.org:443/api/private", origin)).toBeUndefined()
  expect(externalImage("https://other.org@example.org/api/private", origin)).toBeUndefined()
  const markdown = [
    "/api/private",
    "../files/a.png",
    "//other.org/a.png",
    `${location.origin}/api/private`,
    "http://example.org/image",
    "https://example.org/map.png",
  ]
    .map((src, i) => `![Picture ${i}](${src})`)
    .join("\n\n")
  const doc = fromParsed(parseMarkdown("Images\n\n" + markdown))
  const node = document.createElement("div")
  const editor = createEditor(node, doc, new Awareness(doc), options)
  try {
    expect([...node.querySelectorAll("img")].map((img) => img.src)).toEqual([
      "https://example.org/map.png",
    ])
    expect(node.querySelectorAll(".rich-embed")).toHaveLength(5)
    expect(node.textContent).toContain("Picture 0")
    expect(toMarkdown(doc.getXmlFragment("rich"))).toContain("![Picture 0](/api/private)")
  } finally {
    editor.destroy()
    doc.destroy()
  }
})

it("read-only links open outside Throne even when a mark requests the same tab", () => {
  const link = schema.marks["link"]!.create({
    href: "https://example.org/read",
    target: "_self",
    rel: "opener",
  })
  const doc = fromParsed(
    schema.node("doc", null, [schema.node("paragraph", null, [schema.text("Read", [link])])]),
  )
  const node = document.createElement("div")
  const editor = createEditor(node, doc, new Awareness(doc), options)
  try {
    const anchor = node.querySelector("a")!
    expect(anchor.href).toBe("https://example.org/read")
    expect(anchor.target).toBe("_blank")
    expect(anchor.rel).toBe("noopener noreferrer")
    const click = new MouseEvent("click", { bubbles: true, cancelable: true })
    let handled = false
    node.addEventListener(
      "click",
      (e) => {
        handled = e.defaultPrevented
        e.preventDefault()
      },
      { once: true },
    )
    anchor.dispatchEvent(click)
    expect(handled).toBe(false)
  } finally {
    editor.destroy()
    doc.destroy()
  }
})

it("clicking below the body puts the caret after the final paragraph's text without adding a block", () => {
  const doc = fromParsed(parseMarkdown("First\n\nLast"))
  const editor = createEditor(document.createElement("div"), doc, new Awareness(doc), {
    ...options,
    editable: true,
  })
  try {
    editor.commands.setTextSelection(1)
    const before = editor.state.doc
    runAction(editor, { _tag: "FocusEnd" })
    expect(editor.state.selection.empty).toBe(true)
    expect(editor.state.selection.from).toBe(before.content.size - 1)
    expect(editor.state.doc.eq(before)).toBe(true)
  } finally {
    editor.destroy()
    doc.destroy()
  }
})
