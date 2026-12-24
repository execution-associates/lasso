import { richExtensions } from "@throne/docs"
import Collaboration from "@tiptap/extension-collaboration"
import CollaborationCaret from "@tiptap/extension-collaboration-caret"
import type { Awareness } from "y-protocols/awareness"
import { identity } from "./replica.ts"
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

const DocImage = (guest: boolean) =>
  Image.extend({
    addNodeView() {
      return ({ node }) => {
        const src = String(node.attrs["src"] ?? "")
        const alt = String(node.attrs["alt"] ?? "")
        const page = pageOfSrc(src)
        const url = guest ? undefined : externalImage(src)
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

export interface Options {
  id: string
  editable: boolean
  byline: string
  placeholder: string
  guest?: boolean
}
const ExternalLinks = (guest: boolean) =>
  Extension.create({
    name: "externalLinks",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            // Keep Tiptap’s URL validation. Override author-supplied target and rel
            // on the rendered anchor, which the native shells route to the browser.
            markViews: {
              link(mark, view, inline) {
                if (guest) {
                  const url = externalImage(String(mark.attrs.href ?? ""))
                  const dom = view.dom.ownerDocument.createElement("a")
                  if (url) dom.href = url
                  dom.target = "_blank"
                  dom.rel = "noopener noreferrer"
                  return { dom }
                }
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
    injectCSS: !options.guest,
    editable: options.editable,
    extensions: [
      // A trailing paragraph after an image would be an independent Yjs edit in
      // every replica. It also clears redo when undo removes that paragraph.
      ...richExtensions(DocImage(!!options.guest)).map((extension) =>
        extension.name === "starterKit" ? extension.configure({ trailingNode: false }) : extension,
      ),
      Collaboration.configure({ document: doc, field: "rich" }),
      CollaborationCaret.configure({ provider: { awareness }, user }),
      Placeholder.configure({ placeholder: options.placeholder }),
      PasteMarkdown,
      ExternalLinks(!!options.guest),
      Byline.configure({ text: options.byline }),
    ],
    editorProps: {
      attributes: { class: "rich-doc doc-type", spellcheck: "true", "aria-label": "Document body" },
    },
  })
