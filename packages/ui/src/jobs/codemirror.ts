// The Code tab's editor: CodeMirror 6 with TypeScript, in the app's own
// colours and type. Loaded only when a Code tab opens (editor.ts), so the
// rest of the app does not carry it.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { javascript } from "@codemirror/lang-javascript"
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language"
import { EditorState } from "@codemirror/state"
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"

export interface CodeSession {
  /** Puts `code` in the editor, as when the job is loaded again. */
  readonly reset: (code: string) => void
  readonly close: () => void
}

// Its colours are the app's own classes, so they follow every theme as the
// rest of the page does; the editor itself only lays out.
const theme = EditorView.theme({
  "&": { color: "inherit", backgroundColor: "transparent", fontSize: "13px", height: "100%" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "currentColor", padding: "12px 0" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "inherit",
    opacity: "0.5",
    border: "none",
    borderRight: "1px solid currentColor",
  },
  ".cm-activeLine": { backgroundColor: "transparent" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", fontWeight: "600" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor": { borderLeftColor: "currentColor" },
})

const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword],
    class: "text-strong font-semibold",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], class: "text-good" },
  { tag: [tags.number, tags.bool, tags.null], class: "text-warn" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: "text-muted italic" },
  { tag: [tags.typeName, tags.className, tags.namespace], class: "text-working" },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    class: "text-strong",
  },
  { tag: [tags.operator, tags.punctuation, tags.bracket], class: "text-muted" },
])

/** What an editor holds: a script, JSON (a UI's json-render spec), a UI's HTML, or other text. */
export type CodeLanguage = "ts" | "json" | "html" | "text"

/** Opens the editor in `node` with `code`; `changed` hears each edit, `save` Mod-s. */
export const openCode = (
  node: HTMLElement,
  code: string,
  changed: (code: string) => void,
  save: () => void,
  language: CodeLanguage = "ts",
  label = "main.ts",
): CodeSession => {
  const view = new EditorView({
    parent: node,
    state: EditorState.create({
      doc: code,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        // JSON reads as JavaScript; the rest is left plain (no other grammar is bundled).
        ...(language === "html" || language === "text"
          ? []
          : [javascript({ typescript: language === "ts" })]),
        syntaxHighlighting(highlight),
        theme,
        EditorState.tabSize.of(2),
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              save()
              return true
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) changed(update.state.doc.toString())
        }),
        EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false" }),
      ],
    }),
  })
  return {
    reset: (next) => {
      if (next === view.state.doc.toString()) return
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } })
    },
    close: () => view.destroy(),
  }
}
