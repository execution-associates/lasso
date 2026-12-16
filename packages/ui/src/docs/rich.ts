import { connectDoc } from "./socket.ts"
import type { RichEditorEvent } from "./editor.ts"
import {
  type Options,
  type RichBlock,
  type RichAction,
  type Editor,
  createEditor,
  bylineKey,
  blockOf,
  runAction,
} from "./rich-core.ts"
export * from "./rich-core.ts"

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
