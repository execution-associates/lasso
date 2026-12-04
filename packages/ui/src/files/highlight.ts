// A text file's lines as highlighted pieces, for the file viewer. lowlight
// (highlight.js's grammars) gives a tree, never HTML, so the view builds its
// own spans and nothing from a file is ever parsed as markup.
import { common, createLowlight } from "lowlight"

const lowlight = createLowlight(common)

/** One run of text in a line, with the highlight.js classes it carries (or none). */
export type Piece = { readonly text: string; readonly kind: string | null }

/** Past this a file is shown plain: highlighting it would stall the page. */
const tooBig = 400_000

/** Extensions highlight.js does not know by name, as the language they are. */
const byExtension: Record<string, string> = {
  h: "c",
  hpp: "cpp",
  mdx: "markdown",
  vue: "xml",
  svelte: "xml",
  env: "bash",
  conf: "ini",
  cfg: "ini",
}

/** A file's language from its name, when one of the bundled grammars knows it. */
export const languageOf = (path: string): string | null => {
  const name = (path.split("/").pop() ?? "").toLowerCase()
  if (name === "makefile" || name === "gnumakefile") return "makefile"
  const dot = name.lastIndexOf(".")
  if (dot < 0) return null
  const ext = name.slice(dot + 1)
  const language = byExtension[ext] ?? ext
  return lowlight.registered(language) ? language : null
}

type Node = {
  readonly type: string
  readonly value?: string
  readonly properties?: { readonly className?: ReadonlyArray<string> }
  readonly children?: ReadonlyArray<Node>
}

let last: { path: string; text: string; lines: ReadonlyArray<ReadonlyArray<Piece>> } | null = null

/**
 * The file's lines, each a list of pieces. A file with no known language, or
 * too big to highlight, is one plain piece a line. The last answer is kept:
 * the view asks again on every render.
 */
export const highlightLines = (path: string, text: string): ReadonlyArray<ReadonlyArray<Piece>> => {
  if (last !== null && last.path === path && last.text === text) return last.lines
  const body = text.replace(/\n$/, "")
  const language = text.length > tooBig ? null : languageOf(path)
  const lines =
    language === null
      ? body.split("\n").map((one) => [{ text: one, kind: null }])
      : split(lowlight.highlight(language, body) as Node)
  last = { path, text, lines }
  return lines
}

/** The tree flattened to pieces, cut at each newline, so a token across lines keeps its colour on each. */
const split = (root: Node): Array<Array<Piece>> => {
  const lines: Array<Array<Piece>> = [[]]
  const walk = (node: Node, kind: string | null) => {
    if (node.type === "text") {
      node.value!.split("\n").forEach((part, at) => {
        if (at > 0) lines.push([])
        if (part !== "") lines[lines.length - 1]!.push({ text: part, kind })
      })
      return
    }
    const own = node.properties?.className
    const next = own !== undefined && own.length > 0 ? own.join(" ") : kind
    for (const child of node.children ?? []) walk(child, next)
  }
  walk(root, null)
  return lines
}
