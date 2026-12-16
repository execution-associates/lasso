import { richExtensions } from "@lasso/docs"
import Collaboration from "@tiptap/extension-collaboration"
import CollaborationCaret from "@tiptap/extension-collaboration-caret"
import type { Awareness } from "y-protocols/awareness"
import { connectDoc, identity } from "./socket.ts"
import type { RichEditorEvent } from "./editor.ts"
import { Editor, Extension } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import { Placeholder } from "@tiptap/extensions"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import type * as Y from "yjs"
import { DOMSerializer } from "@tiptap/pm/model"

/** A Page in a Doc, `![Title](page:<id>)`: its id, or undefined for any other image. */
export const pageOfSrc = (src: string): string | undefined => {
  const match = /^page:([A-Za-z0-9_-]{1,64})$/.exec(src.trim())
  return match?.[1]
}

// Parse without a base so a relative URL can never reach a local API.
export const externalImage = (src: string, origin = window.location.origin) => {
  if (!/^https:\/\//i.test(src.trim())) return undefined
  try {
    const url = new URL(src)
    return url.protocol === "https:" && url.origin !== origin ? url.href : undefined
  } catch {
    return undefined
  }
}

const DocImage = Image.extend({
  addNodeView() {
    return ({ node }) => {
      const src = String(node.attrs["src"] ?? "")
      const alt = String(node.attrs["alt"] ?? "")
      const page = pageOfSrc(src)
      const url = externalImage(src)
      const dom = document.createElement("div")
      dom.contentEditable = "false"
      if (url) {
        dom.className = "rich-image"
        const img = document.createElement("img")
        img.alt = alt
        img.loading = "lazy"
        img.referrerPolicy = "no-referrer"
        img.src = url
        dom.append(img)
      } else {
        dom.className = "rich-embed"
        dom.textContent = page ? `Page · ${alt || page}` : alt || "Image unavailable"
        if (page) dom.title = `page:${page}`
      }
      return { dom }
    }
  },
})

/** Text pasted with no HTML beside it that reads as Markdown. */
const looksLikeMarkdown = (text: string) =>
  /^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```|~~~|\|.*\||-\s\[[ xX]\]\s)/m.test(text) ||
  /\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|`[^`]+`/.test(text)

/** Markdown pasted as plain text becomes what it says: headings, lists, tables. */
const PasteMarkdown = Extension.create({
  name: "pasteMarkdown",
  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey("pasteMarkdown"),
        props: {
          handlePaste: (_view, event) => {
            const data = event.clipboardData
            if (!data || data.types.includes("text/html")) return false
            const text = data.getData("text/plain")
            if (text === "" || !looksLikeMarkdown(text) || !editor.markdown) return false
            return editor.commands.insertContent(editor.markdown.parse(text))
          },
        },
      }),
    ]
  },
})

/** Who made the Doc and when, under its title when the Doc opens with one (`# Title`). */
export const bylineKey = new PluginKey<string>("byline")

const Byline = Extension.create<{ text: string }>({
  name: "byline",
  addOptions: () => ({ text: "" }),
  addProseMirrorPlugins() {
    const initial = this.options.text
    return [
      new Plugin<string>({
        key: bylineKey,
        state: {
          init: () => initial,
          apply: (tr, was) => (tr.getMeta(bylineKey) as string | undefined) ?? was,
        },
        props: {
          decorations: (state) => {
            const text = bylineKey.getState(state) ?? ""
            const first = state.doc.firstChild
            if (
              text === "" ||
              !first ||
              first.type.name !== "heading" ||
              first.attrs["level"] !== 1
            )
              return DecorationSet.empty
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                first.nodeSize,
                () => {
                  const line = document.createElement("p")
                  line.className = "rich-byline"
                  line.contentEditable = "false"
                  line.textContent = text
                  return line
                },
                { side: -1, key: `byline:${text}`, ignoreSelection: true },
              ),
            ])
          },
        },
      }),
    ]
  },
})

/** One thing the toolbar or the outline asks of the editor. */
export type RichAction =
  | { readonly _tag: "Focus" }
  | { readonly _tag: "FocusEnd" }
  | { readonly _tag: "Block"; readonly block: RichBlock }
  | { readonly _tag: "Table" }
  | { readonly _tag: "Checklist" }
  | { readonly _tag: "Bullets" }
  | { readonly _tag: "Numbers" }
  | { readonly _tag: "Divider" }
  | { readonly _tag: "Link"; readonly href: string }
  | { readonly _tag: "Heading"; readonly n: number }

export type RichBlock = "paragraph" | "h1" | "h2" | "h3" | "quote" | "code"

/** The kind of block the selection is in, for the toolbar's text style. */
export const blockOf = (editor: Editor): RichBlock => {
  if (editor.isActive("codeBlock")) return "code"
  if (editor.isActive("blockquote")) return "quote"
  for (const level of [1, 2, 3] as const) {
    if (editor.isActive("heading", { level })) return `h${level}`
  }
  return "paragraph"
}

export const runAction = (editor: Editor, action: RichAction) => {
  if (action._tag === "FocusEnd") return editor.commands.focus("end")
  const chain = editor.chain().focus()
  switch (action._tag) {
    case "Focus":
      return chain.run()
    case "Block": {
      const block = action.block
      if (block === "paragraph") return chain.setParagraph().run()
      if (block === "quote") return chain.toggleBlockquote().run()
      if (block === "code") return chain.toggleCodeBlock().run()
      return chain.setHeading({ level: Number(block.slice(1)) as 1 | 2 | 3 }).run()
    }
    case "Table":
      return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    case "Checklist":
      return chain.toggleTaskList().run()
    case "Bullets":
      return chain.toggleBulletList().run()
    case "Numbers":
      return chain.toggleOrderedList().run()
    case "Divider":
      return chain.setHorizontalRule().run()
    case "Link":
      return action.href.trim() === ""
        ? chain.extendMarkRange("link").unsetLink().run()
        : chain.extendMarkRange("link").setLink({ href: action.href.trim() }).run()
    case "Heading": {
      let seen = 0
      let at: number | undefined
      editor.state.doc.descendants((node, pos) => {
        if (at !== undefined) return false
        if (node.type.name === "heading") {
          if (seen === action.n) at = pos
          seen++
          return false
        }
        return true
      })
      if (at === undefined) return false
      const dom = editor.view.nodeDOM(at)
      if (dom instanceof HTMLElement) dom.scrollIntoView({ behavior: "smooth", block: "start" })
      return true
    }
  }
}

export { Editor }

interface Options {
  id: string
  editable: boolean
  byline: string
  placeholder: string
}
const ExternalLinks = Extension.create({
  name: "externalLinks",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          // Keep Tiptap’s URL validation. Override author-supplied target and rel
          // on the rendered anchor, which the native shells route to the browser.
          markViews: {
            link(mark, view, inline) {
              const { dom } = DOMSerializer.renderSpec(
                view.dom.ownerDocument,
                mark.type.spec.toDOM!(mark, inline),
              )
              dom.setAttribute("target", "_blank")
              dom.setAttribute("rel", "noopener noreferrer")
              return { dom }
            },
          },
        },
      }),
    ]
  },
})

export const createEditor = (
  element: HTMLElement,
  doc: Y.Doc,
  awareness: Awareness,
  options: Options,
  user = identity(),
) =>
  new Editor({
    element,
    editable: options.editable,
    extensions: [
      // A trailing paragraph after an image would be an independent Yjs edit in
      // every replica. It also clears redo when undo removes that paragraph.
      ...richExtensions(DocImage).map((extension) =>
        extension.name === "starterKit" ? extension.configure({ trailingNode: false }) : extension,
      ),
      Collaboration.configure({ document: doc, field: "rich" }),
      CollaborationCaret.configure({ provider: { awareness }, user }),
      Placeholder.configure({ placeholder: options.placeholder }),
      PasteMarkdown,
      ExternalLinks,
      Byline.configure({ text: options.byline }),
    ],
    editorProps: {
      attributes: { class: "rich-doc doc-type", spellcheck: "true", "aria-label": "Document body" },
    },
  })

export function openEditor(
  node: HTMLElement,
  options: Options,
  emit: (event: RichEditorEvent) => void,
) {
  let editor: Editor | undefined
  let level = "view"
  const close = connectDoc(options.id, {
    ready(doc, awareness, access) {
      level = access
      const made = createEditor(node, doc, awareness, {
        ...options,
        editable: level !== "view" && options.editable,
      })
      editor = made
      let lastOutline = ""
      let lastBlock: RichBlock | undefined
      const outline = () => {
        const headings: Array<{ level: number; text: string }> = []
        const first = made.state.doc.firstChild
        const ownTitle = first?.type.name === "heading" && first.attrs["level"] === 1
        made.state.doc.descendants((n) => {
          if (n.type.name === "heading")
            headings.push({
              level: Number(n.attrs["level"]),
              text: n.textContent || "Untitled heading",
            })
          return !n.isTextblock
        })
        const key = JSON.stringify([ownTitle, headings])
        if (key !== lastOutline) {
          lastOutline = key
          emit({ _tag: "Outline", headings, ownTitle })
        }
      }
      const block = () => {
        const next = blockOf(made)
        if (next !== lastBlock) {
          lastBlock = next
          emit({ _tag: "Block", block: next })
        }
      }
      const people = () => {
        const names: string[] = []
        for (const [id, state] of awareness.getStates()) {
          const name = state["user"]?.name
          if (id !== doc.clientID && typeof name === "string" && name.trim())
            names.push(name.slice(0, 64))
        }
        emit({ _tag: "People", names })
      }
      awareness.on("change", people)
      made.on("destroy", () => awareness.off("change", people))
      made.on("update", outline).on("transaction", block)
      outline()
      block()
      people()
    },
    blocked() {
      level = "view"
      editor?.setEditable(false, false)
      emit({ _tag: "Live", level })
      emit({ _tag: "People", names: [] })
    },
    reset() {
      editor?.destroy()
      editor = undefined
    },
    status(message) {
      if (!message) emit({ _tag: "Live", level })
      else if (message === "offline") emit({ _tag: "Offline" })
      else if (message === "missing") emit({ _tag: "Gone" })
      else emit({ _tag: "Refused", reason: message })
    },
  })
  return {
    close,
    act(action: RichAction) {
      if (editor && (editor.isEditable || action._tag === "Heading")) runAction(editor, action)
    },
    update(next: Options) {
      options = next
      if (!editor) return
      const editable = options.editable && level !== "view"
      if (editor.isEditable !== editable) editor.setEditable(editable, false)
      if (bylineKey.getState(editor.state) !== options.byline) {
        editor.view.dispatch(
          editor.state.tr.setMeta(bylineKey, options.byline).setMeta("addToHistory", false),
        )
      }
    },
  }
}
