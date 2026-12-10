// Blocks a harness wraps in tags and hands an agent as a prompt: a job's
// `<channel …>` post, a peer session's `<cross-session-message …>`, a
// `<system-reminder>`. To the reader they are metadata, not something they
// said: the chat folds each into one line (what it is, its first words), and
// the person's own words around them read as usual.

export interface Bracketed {
  /** The tag's name: channel, cross-session-message, system-reminder. */
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  /** What it wraps, trimmed. */
  readonly body: string
}

const open = /<([a-z][a-z0-9_-]*)((?:\s+[a-zA-Z_:][\w:.-]*="[^"]*")*)\s*>/g
const attrPattern = /([a-zA-Z_:][\w:.-]*)="([^"]*)"/g

/**
 * The text's tag-wrapped blocks and the words left once they are out, or
 * undefined when it has none. A block counts only from the start of a line
 * and with its closing tag after it: a tag named in passing stays as written.
 */
export const bracketedOf = (
  text: string,
): { readonly blocks: ReadonlyArray<Bracketed>; readonly rest: string } | undefined => {
  const blocks: Array<Bracketed> = []
  let rest = ""
  let at = 0
  open.lastIndex = 0
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const start = match.index
    if (start < at) continue
    if (start > 0 && text[start - 1] !== "\n") continue
    const [whole, tag = "", attrText = ""] = match
    const close = new RegExp(`</${tag}\\b[^>]*>`, "g")
    close.lastIndex = start + whole.length
    const end = close.exec(text)
    if (!end) continue
    const attrs: Record<string, string> = {}
    for (const [, name = "", value = ""] of attrText.matchAll(attrPattern)) attrs[name] = value
    blocks.push({ tag, attrs, body: text.slice(start + whole.length, end.index).trim() })
    rest += text.slice(at, start)
    at = end.index + end[0].length
    open.lastIndex = at
  }
  if (blocks.length === 0) return undefined
  rest += text.slice(at)
  return { blocks, rest: rest.trim() }
}

const words = (tag: string) => {
  const spaced = tag.replace(/[-_]+/g, " ")
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/** What a block is, in a few words: "Job exa-mail", "Message from build-bot", "System reminder". */
export const bracketedLabel = (block: Bracketed): string => {
  const { tag, attrs } = block
  if (tag === "channel") {
    if (attrs.job) return `Job ${attrs.job}${attrs.trigger ? ` · ${attrs.trigger}` : ""}`
    return attrs.user ? `Message from ${attrs.user}` : `Message from ${attrs.source || "a channel"}`
  }
  if (tag === "cross-session-message")
    return `Message from ${attrs["from-name"] || attrs.from || "another session"}`
  return words(tag)
}

/** A block's first words: its first line with text, tags left out. */
export const bracketedPreview = (block: Bracketed): string =>
  block.body
    .split("\n")
    .map((line) => line.replace(/<[^>]+>/g, "").trim())
    .find((line) => line !== "") ?? ""
