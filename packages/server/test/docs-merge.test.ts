import { expect, test } from "bun:test"
import {
  blocksOf,
  schema,
  fromParsed,
  parseMarkdown,
  toMarkdown,
  validateFragment,
} from "@throne/docs"
import * as Y from "yjs"
import { parseSubmission, prepareRevision, project, reconcile } from "../src/docs-merge.ts"

const parseDoc = async (markdown: string) => schema.nodeFromJSON(await parseSubmission(markdown))
const prepareWrite = async (base: Y.Doc, live: Y.Doc, parsed: ReturnType<typeof parseMarkdown>) =>
  (
    await prepareRevision({
      op: "revision",
      checkpoint: Y.encodeStateAsUpdate(base),
      tail: [Y.encodeStateAsUpdate(live)],
      baseCount: 0,
      parsed: parsed.toJSON(),
      submitted: toMarkdown(fromParsed(parsed).getXmlFragment("rich")),
    })
  ).update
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

test("retyping part or all of a block replaces item identities even at identical Markdown", async () => {
  for (const [offset, replacement, proposed] of [
    [6, "world", "Hello there"],
    [0, "Hello world", "Goodbye world"],
  ] as const) {
    const live = seed("Hello world\n\nUntouched")
    const base = fork(live)
    const body = (fragment(live).get(0) as Y.XmlElement).get(0) as Y.XmlText
    body.delete(offset, replacement.length)
    body.insert(offset, replacement)
    expect(md(live)).toBe(md(base))
    expect(await prepareWrite(base, live, parseMarkdown(`${proposed}\n\nUntouched`))).toBe(
      "conflict",
    )
    expect(merge(base, live, "Hello world\n\nOther")).toBeInstanceOf(Uint8Array)
    expect(md(live)).toBe("Hello world\n\nOther")
  }
})

test("worker projection and reconciliation retain concurrent changes and detect retyping", async () => {
  const pad = "large ".repeat(6000) + "doc"
  const live = seed(`Hello world\n\n${pad}`)
  const base = fork(live)
  const body = (fragment(live).get(0) as Y.XmlElement).get(0) as Y.XmlText
  body.delete(6, 5)
  body.insert(6, "world")
  expect(await prepareWrite(base, live, parseMarkdown(`Hello there\n\n${pad}`))).toBe("conflict")
  body.insert(body.length, "!")
  const update = await prepareWrite(base, live, parseMarkdown(`Hello world\n\n${pad} changed`))
  if (!(update instanceof Uint8Array)) throw new Error("expected a merged update")
  Y.applyUpdate(live, update)
  expect(await project(live)).toBe(`Hello world!\n\n${pad} changed`)
})

test("four simultaneous parses bound worker concurrency and a freed slot accepts more work", async () => {
  const markdown = "large ".repeat(6000) + "doc"
  const jobs = Array.from({ length: 4 }, () => parseDoc(markdown))
  await expect(parseDoc(markdown)).rejects.toThrow("busy")
  await Promise.all(jobs)
  expect((await parseDoc(markdown)).textContent).toBe(markdown)
})
