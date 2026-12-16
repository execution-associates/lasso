import { getSchema, type Extensions } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import { TaskItem, TaskList } from "@tiptap/extension-list"
import { Table, TableKit } from "@tiptap/extension-table"
import { Markdown, MarkdownManager } from "@tiptap/markdown"
import type { Node } from "@tiptap/pm/model"
import StarterKit from "@tiptap/starter-kit"
import { prosemirrorToYDoc, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap"
import * as Y from "yjs"

export { initProseMirrorDoc, updateYFragment } from "@tiptap/y-tiptap"
export type { Node as RichNode } from "@tiptap/pm/model"

const DocTable = Table.extend({
  renderMarkdown(node, helpers, context) {
    const parent = this.parent as ((...args: Array<unknown>) => string) | undefined
    return (parent?.(node, helpers, context) ?? "").replace(/^\n+|\n+$/g, "")
  },
})
const indentation = { style: "space" as const, size: 2 }

/** Collaboration supplies undo/redo. A browser can pass Image.extend({ addNodeView() { ... } }). */
export const richExtensions = (image = Image): Extensions => [
  StarterKit.configure({
    undoRedo: false,
    underline: false,
    link: { openOnClick: false, autolink: true, linkOnPaste: true },
    heading: { levels: [1, 2, 3, 4, 5, 6] },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: false }),
  DocTable.configure({ resizable: false }),
  image.configure({ inline: false, allowBase64: false }),
  Markdown.configure({ indentation }),
]
export const schema = getSchema(richExtensions())
const manager = new MarkdownManager({ extensions: richExtensions(), indentation })

function checked(doc: Node) {
  doc.descendants((node, _pos, parent) => {
    if (node.type.name !== "image") return
    if (parent?.isTextblock)
      throw new Error("Put each image in its own block, separated by blank lines.")
    if (typeof node.attrs.src !== "string" || /^\s*data:/i.test(node.attrs.src)) {
      throw new Error("Use an image URL or page: reference, not a data URI.")
    }
  })
  doc.check()
  return doc
}

export function parseMarkdown(markdown: string) {
  const json = manager.parse(markdown)
  if (!json.content?.length) json.content = [{ type: "paragraph" }]
  return checked(schema.nodeFromJSON(json))
}

export const fromParsed = (node: Node) => prosemirrorToYDoc(node, "rich")

// Read raw JSON before schema validation. The editor's conversion path can repair
// malformed nodes by deleting them from the Y.Doc, which would itself be an edit.
interface RichJSON {
  type: string
  attrs?: Record<string, unknown>
  content?: RichJSON[]
  marks?: RichJSON[]
}
function checkAttributes(json: RichJSON) {
  const type = schema.nodes[json.type] ?? schema.marks[json.type]
  for (const key of Object.keys(json.attrs ?? {}))
    if (!Object.hasOwn(type?.spec.attrs ?? {}, key))
      throw new Error("Unknown rich attribute: " + key)
  json.content?.forEach(checkAttributes)
  json.marks?.forEach(checkAttributes)
}
export function validateFragment(fragment: Y.XmlFragment) {
  const json = yXmlFragmentToProsemirrorJSON(fragment)
  checkAttributes(json as RichJSON)
  return checked(schema.nodeFromJSON(json))
}

export const markdownOf = (node: Node) => manager.serialize(node.toJSON())
export const toMarkdown = (fragment: Y.XmlFragment) => markdownOf(validateFragment(fragment))

/** One entry per text block, including nested paragraphs. Marks never split words. */
export function blocksOf(fragment: Y.XmlFragment) {
  const blocks: { type: string; text: string }[] = []
  validateFragment(fragment).descendants((node) => {
    if (!node.isTextblock) return
    blocks.push({ type: node.type.name, text: node.textBetween(0, node.content.size, "", " ") })
    return false
  })
  return blocks
}

export {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness"

// The converter only reads toArray. Pass a view over changed top-level nodes
// so a socket edit need not walk every other paragraph.
export function validateBlocks(nodes: Y.XmlElement[]) {
  return validateFragment({ toArray: () => nodes } as Y.XmlFragment)
}

export { validPresence, stampGuestAwareness } from "./presence.ts"

/** Test a guest transaction on an isolated replica. Yjs can mutate before
 * throwing, and unresolved dependencies could surface in a later writer's edit. */
export function validateGuestUpdate(doc: Y.Doc, update: Uint8Array) {
  const maxState = 4 * 1024 * 1024
  if (!update.length || update.length > maxState) throw Error("Invalid Doc update size")
  const copy = new Y.Doc()
  try {
    const rich = copy.getXmlFragment("rich")
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    Y.applyUpdate(copy, update)
    if (
      copy.store.pendingStructs ||
      copy.store.pendingDs ||
      copy.share.size !== 1 ||
      !rich.length ||
      Y.encodeStateAsUpdate(copy).length > maxState
    )
      throw Error("Invalid Doc state")
    const node = validateFragment(rich)
    const text = markdownOf(node)
    if (
      node.textContent.includes("\0") ||
      text.includes("\0") ||
      new TextEncoder().encode(text).length > 512 * 1024
    )
      throw Error("Invalid Doc text")
    return copy
  } catch (error) {
    copy.destroy()
    throw error
  }
}
