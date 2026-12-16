import { expect, test } from "bun:test"
import { blocksOf, fromParsed, parseMarkdown, toMarkdown, validateFragment } from "@lasso/docs"
import * as Y from "yjs"
import { parseDoc, reconcile } from "../src/docs-merge.ts"

const seed = (s: string) => fromParsed(parseMarkdown(s))
const fragment = (doc: Y.Doc) => doc.getXmlFragment("rich")
const md = (doc: Y.Doc) => toMarkdown(fragment(doc))
function fork(doc: Y.Doc) {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}
function merge(base: Y.Doc, live: Y.Doc, markdown: string) {
  const update = reconcile(base, live, parseMarkdown(markdown))
  if (update instanceof Uint8Array) Y.applyUpdate(live, update)
  return update
}

const first = "Red fox runs fast."
const second = "Rain falls."
const text = `${first}\n\n${second}`

test("a paragraph edit follows its block across a concurrent insertion", () => {
  const live = seed(text)
  const base = fork(live)
  merge(fork(live), live, `New\n\n${first}\n\nSnow falls.`)
  const update = merge(base, live, text.replace("fox", "cat"))
  expect(update).toBeInstanceOf(Uint8Array)
  expect(md(live)).toBe("New\n\nRed cat runs fast.\n\nSnow falls.")
})

test("changing a word, a different word in that paragraph or its heading level conflicts", () => {
  for (const change of [text.replace("fox", "cat"), text.replace("fast", "slowly"), `## ${text}`]) {
    const live = seed(text)
    const base = fork(live)
    const paragraph = fragment(live).get(0) as Y.XmlElement
    const body = paragraph.get(0) as Y.XmlText
    if (change.startsWith("#")) body.insert(8, "really ")
    else {
      body.delete(4, 3)
      body.insert(4, "dog")
    }
    const before = md(live)
    expect(merge(base, live, change)).toBe("conflict")
    expect(md(live)).toBe(before)
    expect(md(base)).toBe(text)
  }
})

test("equal projections retain their own positions when just one changes", () => {
  const live = seed("A\n\nA")
  const base = fork(live)
  merge(fork(live), live, "Human\n\nA")
  expect(merge(base, live, "Agent\n\nA")).toBe("conflict")
})

test("deleting an edited block or editing a deleted block conflicts", () => {
  for (const [human, agent] of [
    [first, text.replace("Rain", "Snow")],
    [text.replace("Rain", "Snow"), first],
  ] as const) {
    const live = seed(text)
    const base = fork(live)
    merge(fork(live), live, human)
    expect(merge(base, live, agent)).toBe("conflict")
  }
})

test("unchanged image keeps its Yjs identity and width across edits on both sides", () => {
  const image = "![Title](page:abc)"
  const live = seed(`Old\n\n${image}\n\nFirst`)
  const img = fragment(live).get(1) as Y.XmlElement<{ width: number }>
  img.setAttribute("width", 320)
  expect(merge(fork(live), live, md(live))).toBeNull()
  const target = `# New\n\nMore\n\n${image}\n\nLast`
  merge(fork(live), live, target)
  expect(md(live)).toBe(target)
  expect(fragment(live).get(2)).toBe(img)
  expect(img.getAttribute("width")).toBe(320)
  expect(merge(fork(live), live, md(live))).toBeNull()
})

test("mixed block insertions, replacements and deletions produce the submitted structure", () => {
  const live = seed("A\n\nB\n\nC\n\nD")
  for (const change of [
    "B\n\nA\n\nD",
    "D\n\n## C\n\nB\n\nB",
    "",
    text,
    "# Header\n\n- [x] checked\n  - [ ] inside",
    "| X | Y |\n| --- | --- |\n| 1 | 2 |\n\nAfter",
  ]) {
    merge(fork(live), live, change)
    expect(md(live)).toBe(md(seed(change)))
  }
})

test("DOM-free parsing keeps literal HTML, normalizes empty input and rejects inline images and data URIs", () => {
  expect(md(seed("<strong>bold</strong>"))).toBe("&lt;strong&gt;bold&lt;/strong&gt;")
  const empty = validateFragment(fragment(seed("")))
  expect(empty.childCount).toBe(1)
  expect(empty.child(0).type.name).toBe("paragraph")
  expect(() => parseMarkdown("Before ![Alt](a.png) after")).toThrow("own block")
  expect(() => parseMarkdown("![Alt](data:image/png;base64,abc)")).toThrow("data URI")
})

test("blocksOf joins marked text, traverses nested paragraphs and identifies code", () => {
  const doc = seed("Ask @ag**ent** and a@agent.net.\n\n> Ping @agent.\n\n```ts\n@agent\n```")
  expect(blocksOf(fragment(doc))).toEqual([
    { type: "paragraph", text: "Ask @agent and a@agent.net." },
    { type: "paragraph", text: "Ping @agent." },
    { type: "codeBlock", text: "@agent" },
  ])
})

test("the worker returns validated content or the same parsing error", async () => {
  const markdown = "A sentence of plain text. ".repeat(1500) + first
  expect(md(fromParsed(await parseDoc(markdown)))).toBe(markdown)
  await expect(parseDoc(markdown + " ![Alt](a.png) after")).rejects.toThrow("own block")
})

test("tables, nested tasks and Page references survive a projection round trip", () => {
  const doc = seed(
    "| Field | Value |\n| --- | --- |\n| A | B |\n\n- [x] Hold\n  - [ ] Detail\n\n![A](page:a)",
  )
  const canonical =
    "| Field | Value |\n| ----- | ----- |\n| A     | B     |\n\n- [x] Hold\n  - [ ] Detail\n\n![A](page:a)"
  expect(md(doc)).toBe(canonical)
  expect(md(seed(canonical))).toBe(canonical)
})
