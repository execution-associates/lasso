// An agent's or a bot's words as Markdown, laid out like claude.ai's chat:
// paragraphs apart, lists marked and indented, code on a fill (a block with
// a copy button), real links that open beside lasso. The look is app.css's
// `.prose`; this file parses and picks the elements.
import { type Html, Markdown, MarkdownParser } from "@effect/ui/html"
import { Icon } from "../icons.ts"

// Agents write things the parser refuses: raw HTML (`<div>`), task lists,
// footnotes, reference links, a `javascript:` link. Text must never vanish or
// crash the chat over it, so those read as text instead.

/** Lines outside fenced code, so the fixes below never touch code. */
const outsideFences = (text: string, fix: (line: string) => string): string => {
  let fence: string | undefined
  return text
    .split("\n")
    .map((line) => {
      const open = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
      if (open) {
        if (fence === undefined) fence = open[1]![0]!.repeat(open[1]!.length)
        else if (open[1]!.startsWith(fence)) fence = undefined
        return line
      }
      return fence === undefined ? fix(line) : line
    })
    .join("\n")
}

/** A task list's boxes as the glyphs they stand for. */
const taskBoxes = (line: string) =>
  line.replace(
    /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s/,
    (_all, lead: string, mark: string) => `${lead}${mark === " " ? "☐" : "☑"} `,
  )

/** A line opening with `::` is an island directive to the parser; in a chat it is text. */
const noIslands = (line: string) => line.replace(/^(\s{0,3}):(?=:)/, "$1\\:")

/** `<` and `[` on one line made literal, except inside inline code. */
const literalLine = (line: string) =>
  line.replace(/(`+)[^`]*?\1|([<[])/g, (all, _ticks, special: string | undefined) =>
    special === undefined ? all : `\\${special}`,
  )

const plain = (text: string): Markdown.Document =>
  ({
    blocks: text
      .split(/\n{2,}/)
      .filter((one) => one.trim() !== "")
      .map((one) => ({ _tag: "Paragraph", content: [{ _tag: "Text", value: one }] })),
  }) as unknown as Markdown.Document

/**
 * Markdown that always parses: what the parser refuses on a line is made
 * literal on that line, and text that still fails reads as plain paragraphs.
 */
export const parseLenient = (text: string): Markdown.Document => {
  let source = outsideFences(text, (line) => noIslands(taskBoxes(line)))
  for (let tries = 0; tries < 24; tries++) {
    try {
      return MarkdownParser.parseMarkdown(source)
    } catch (error) {
      const line = (error as { line?: number }).line
      if (typeof line !== "number") break
      const lines = source.split("\n")
      const at = line - 1
      const was = lines[at]
      if (was === undefined) break
      const now = literalLine(was)
      if (now === was) break
      lines[at] = now
      source = lines.join("\n")
    }
  }
  return plain(text)
}

const parsed = new Map<string, Markdown.Document>()

const documentOf = (text: string) => {
  let document = parsed.get(text)
  if (!document) {
    document = parseLenient(text)
    if (parsed.size > 500) parsed.clear()
    parsed.set(text, document)
  }
  return document
}

/** A claude.ai artifact, which claude.ai marks with its own small icon. */
export const isArtifactLink = (url: string) =>
  /^https:\/\/claude\.ai\/(?:artifact|code\/artifact|public\/artifacts)\//.test(url)

// The copy button of a code block: one listener for the document, since the
// button carries no message of its own (it changes nothing in the app).
let copyWired = false
const wireCopy = () => {
  if (copyWired || typeof document === "undefined") return
  copyWired = true
  document.addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest?.(".prose-copy")
    const code = button?.parentElement?.querySelector("pre")?.textContent
    if (!button || code == null) return
    const done = () => {
      button.setAttribute("data-copied", "")
      setTimeout(() => button.removeAttribute("data-copied"), 1500)
    }
    navigator.clipboard?.writeText(code).then(done, () => undefined)
  })
}

/** Text as Markdown in claude.ai's chat layout (app.css `.prose`). */
export const Prose = <M>(h: Html.H<M>, text: string) => {
  const document = documentOf(text)
  return Markdown.view(h, document, {
    views: {
      Link: (inner, link, content) =>
        inner.a
          .class("prose-link")
          .attr("href", link.url)
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .children(isArtifactLink(link.url) ? [Icon(inner, "artifact"), ...content] : content),
      CodeBlock: (inner, block) => {
        wireCopy()
        const language = block.language._tag === "Some" ? block.language.value : undefined
        return inner.div
          .class("prose-code")
          .children(
            inner.pre.children(
              inner.code
                .class(language === undefined ? undefined : `language-${language}`)
                .children(block.value.replace(/\n$/, "")),
            ),
            inner.button
              .class("prose-copy")
              .attr("type", "button")
              .attr("aria-label", "Copy the code")
              .attr("title", "Copy")
              .children(Icon(inner, "copy")),
          )
      },
      Table: (inner, _table, head, rows) =>
        inner.div
          .class("prose-table")
          .children(inner.table.children(inner.thead.children(head), inner.tbody.children(rows))),
    },
  }).class("prose")
}
