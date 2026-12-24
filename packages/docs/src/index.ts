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

/** The Doc protocol between throne and its share Worker. The Worker reports it
 * when it accepts a Doc's access; throne shares a Doc only through a Worker
 * that reports exactly the version built into it. */
export const docShareProtocol = 1

const utf8 = new TextEncoder()
const maxState = 4 * 1024 * 1024
const maxText = 512 * 1024

/** Every guest holds the full state, so it knows every other writer's client
 * ID and clock. Items it wrote under another writer's ID at that writer's next
 * clock would make Yjs silently drop that writer's real edits. A guest may only
 * write under client IDs it introduced (`author` returns its email for them),
 * and only from the exact current clock. A frame that is wholly known already
 * is a replay after a lost receipt, which Yjs applies as a no-op. Returns the
 * client IDs this update introduces, for the caller to bind once it accepts. */
export function claimGuestClients(
  doc: Y.Doc,
  update: Uint8Array,
  email: string,
  author: (client: number) => string | undefined,
) {
  const { from, to } = Y.parseUpdateMeta(update)
  const clocks = Y.decodeStateVector(Y.encodeStateVector(doc))
  const fresh: number[] = []
  for (const [client, start] of from) {
    const current = clocks.get(client) ?? 0
    const owner = author(client)
    if (owner === undefined ? current > 0 : owner !== email)
      throw Error(`Doc update writes under another author's client ${client}`)
    if (start !== current && !(start < current && (to.get(client) ?? Infinity) <= current))
      throw Error(`Doc update does not continue client ${client} at its current clock`)
    if (owner === undefined) fresh.push(client)
  }
  return fresh
}

// Budgets belong to a particular replica. A fresh snapshot or a recovery
// starts with one exact measurement, then ordinary typing needs neither a
// full state encoding nor a full Markdown projection.
const sizes = new WeakMap<Y.Doc, { binary: number; text: number }>()

/** Apply to a disposable working replica. On failure the caller must discard
 * it and restore the accepted log, since Yjs may already have mutated it. */
export function applyGuestUpdate(doc: Y.Doc, update: Uint8Array) {
  if (!update.length || update.length > maxState) throw Error("Invalid Doc update size")
  const rich = doc.getXmlFragment("rich")
  const previous = sizes.get(doc)
  const touched = new Set<Y.XmlElement>()
  let plainGrowth: number | undefined = 0
  function observe(events: Y.YEvent<Y.AbstractType<unknown>>[]) {
    for (const event of events) {
      if (plainGrowth !== undefined && event instanceof Y.YTextEvent) {
        for (const part of event.delta) {
          if (
            part.attributes ||
            part.delete ||
            (part.insert !== undefined && typeof part.insert !== "string")
          ) {
            plainGrowth = undefined
            break
          }
          if (typeof part.insert === "string") plainGrowth += utf8.encode(part.insert).length
        }
      } else plainGrowth = undefined
      if (event.target === rich) {
        for (const added of event.changes.added)
          for (const item of added.content.getContent()) {
            if (!(item instanceof Y.XmlElement)) throw Error("Invalid rich block")
            touched.add(item)
          }
      } else {
        const block = rich.get(Number(event.path[0]))
        if (block instanceof Y.XmlElement) touched.add(block)
      }
    }
  }
  rich.observeDeep(observe)
  try {
    Y.applyUpdate(doc, update)
  } finally {
    rich.unobserveDeep(observe)
  }
  if (doc.store.pendingStructs || doc.store.pendingDs || doc.share.size !== 1 || !rich.length)
    throw Error("Invalid Doc state")
  let binary = previous ? previous.binary + update.length + 64 : Infinity
  if (binary > maxState) binary = Y.encodeStateAsUpdate(doc).length
  if (binary > maxState) throw Error("Invalid Doc state")
  let text = previous && !touched.size && plainGrowth === 0 ? previous.text : Infinity
  if (previous && touched.size && update.length < 64 * 1024) {
    const blocks = validateBlocks([...touched])
    let bound = 0
    blocks.forEach((block) => {
      if (block.textContent.includes("\0")) throw Error("Invalid Doc text")
      if (
        block.type.name !== "paragraph" ||
        block.childCount !== 1 ||
        !block.firstChild?.isText ||
        block.firstChild.marks.length ||
        !/^[\p{L}\p{N} !?,.]+$/u.test(block.textContent)
      )
        plainGrowth = undefined
    })
    if (plainGrowth === undefined)
      blocks.forEach((block) => {
        const md = markdownOf(block)
        if (md.includes("\0")) throw Error("Invalid Doc text")
        bound += utf8.encode(md).length + 16
      })
    text = previous.text + (plainGrowth ?? bound + update.length * 8)
  }
  if (text > maxText) {
    const node = validateFragment(rich)
    const md = markdownOf(node)
    text = utf8.encode(md).length
    if (node.textContent.includes("\0") || md.includes("\0") || text > maxText)
      throw Error("Invalid Doc text")
  }
  sizes.set(doc, { binary, text })
}

/** Invalidate the estimate when an authoritative delta bypasses validation. */
export function applyOwnerUpdate(doc: Y.Doc, update: Uint8Array) {
  sizes.delete(doc)
  Y.applyUpdate(doc, update)
}
