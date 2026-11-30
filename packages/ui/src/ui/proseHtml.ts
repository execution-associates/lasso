// The HTML a README is written with (a centred block, an image with a width,
// a table of screenshots, a link around a picture), turned into the Markdown
// it stands for, so a Markdown file reads in the Files viewer as it does on
// GitHub instead of showing its tags. Only tags known here are converted;
// anything else stays as written, and code (fenced or inline) is never touched.
// Nothing is ever passed on as HTML: what comes out is Markdown text.

const blockTags =
  "div|p|center|section|article|header|footer|figure|figcaption|details|summary|picture|table|thead|tbody|tfoot|tr|td|th|caption|colgroup|ul|ol|blockquote"
const voidBlocks = "source|col"
const dropInline = "sub|sup|span|small|kbd|u|font|mark|abbr|ins|samp|var"

const attrs = (text: string): Record<string, string> => {
  const found: Record<string, string> = {}
  for (const one of text.matchAll(/([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi))
    found[one[1]!.toLowerCase()] = one[2] ?? one[3] ?? one[4] ?? ""
  return found
}

/** A URL as a Markdown destination: no spaces, its parentheses escaped. */
const destination = (url: string) =>
  url
    .trim()
    .replace(/\s/g, "%20")
    .replace(/[()]/g, (one) => (one === "(" ? "%28" : "%29"))

/** Text inside a link or a heading: one line. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()

const entities: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&middot;": "·",
  "&mdash;": "—",
  "&ndash;": "–",
  "&rarr;": "→",
  "&larr;": "←",
  "&hellip;": "…",
  "&copy;": "©",
}

/** The lines that sit inside a block of HTML, which Markdown must not read as indented code. */
const insideBlocks = (lines: ReadonlyArray<string>): ReadonlyArray<boolean> => {
  const open = new RegExp(`<(?:${blockTags})\\b[^>]*>`, "gi")
  const close = new RegExp(`</(?:${blockTags})\\s*>`, "gi")
  let depth = 0
  return lines.map((line) => {
    const before = depth
    depth = Math.max(0, depth + (line.match(open)?.length ?? 0) - (line.match(close)?.length ?? 0))
    return before > 0 || depth > 0
  })
}

const convert = (text: string): string => {
  const lines = text.split("\n")
  const inside = insideBlocks(lines)
  let out = lines.map((line, at) => (inside[at] ? line.trimStart() : line)).join("\n")
  out = out.replace(/<!--[\s\S]*?-->/g, "")
  out = out.replace(/<img\b([^>]*?)\/?>/gi, (_all, rest: string) => {
    const { src, alt } = attrs(rest)
    if (!src) return ""
    return `![${oneLine(alt ?? "").replace(/[[\]\\]/g, "\\$&")}](${destination(src)})`
  })
  out = out.replace(
    /<video\b([^>]*)>[\s\S]*?<\/video>|<video\b([^>]*?)\/?>/gi,
    (_all, a: string | undefined, b: string | undefined) => {
      const { src } = attrs(a ?? b ?? "")
      return src ? `[Video](${destination(src)})` : ""
    },
  )
  out = out.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_all, rest: string, inner: string) => {
    const { href } = attrs(rest)
    const label = oneLine(inner.replace(new RegExp(`</?(?:${blockTags}|br)\\b[^>]*>`, "gi"), " "))
    if (!href) return label
    return `[${label === "" ? href : label}](${destination(href)})`
  })
  out = out.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi,
    (_all, level: string, inner: string) =>
      `\n\n${"#".repeat(Number(level))} ${oneLine(inner)}\n\n`,
  )
  out = out
    .replace(/<\/?(?:b|strong)\b[^>]*>/gi, "**")
    .replace(/<\/?(?:i|em)\b[^>]*>/gi, "*")
    .replace(/<\/?(?:s|del|strike)\b[^>]*>/gi, "~~")
    .replace(/<\/?code\b[^>]*>/gi, "`")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n\n---\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li\s*>/gi, "")
    .replace(new RegExp(`</?(?:${dropInline})\\b[^>]*>`, "gi"), "")
    .replace(new RegExp(`</?(?:${blockTags})\\b[^>]*>|<(?:${voidBlocks})\\b[^>]*>`, "gi"), "\n\n")
    .replace(/&(?:[a-z]+|#39);/gi, (one) => entities[one.toLowerCase()] ?? one)
  return out
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
}

/** Whether the text has any tag worth converting, so plain Markdown is left exactly as it is. */
const hasHtml = (text: string) =>
  new RegExp(
    `<!--|<(?:img|video|a|br|hr|li|h[1-6]|b|strong|i|em|s|del|strike|code|${dropInline}|${blockTags}|${voidBlocks})\\b`,
    "i",
  ).test(text)

/**
 * README-style HTML as Markdown. Fenced code and inline code keep every
 * character; tags this does not know stay as written.
 */
export const htmlAsMarkdown = (text: string): string => {
  if (!hasHtml(text)) return text
  // Code is set aside behind private-use tokens no text holds, converted around, and put back.
  const kept: Array<string> = []
  const keep = (code: string) => `\uE000${kept.push(code) - 1}\uE001`
  let fence: string | undefined
  let block: Array<string> = []
  const outside: Array<string> = []
  for (const line of text.split("\n")) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === undefined) {
      if (mark === undefined) outside.push(line)
      else {
        fence = mark[0]!.repeat(mark.length)
        block = [line]
      }
    } else {
      block.push(line)
      if (mark !== undefined && mark.startsWith(fence)) {
        outside.push(keep(block.join("\n")))
        fence = undefined
      }
    }
  }
  if (fence !== undefined) outside.push(keep(block.join("\n")))
  const guarded = outside.join("\n").replace(/(`+)[^`\n]*?\1/g, (code) => keep(code))
  return convert(guarded).replace(
    /\uE000(\d+)\uE001/g,
    (_all, at: string) => kept[Number(at)] ?? "",
  )
}

/** A link or picture written relative to a file, as that file's folder resolves it; undefined when it is not a path. */
export const relativeTo = (file: string, url: string): string | undefined => {
  const path = url.split(/[?#]/)[0] ?? ""
  if (path === "" || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) return undefined
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {
    // Kept as written.
  }
  // A path from the root names the repository's root on GitHub, which a file alone does not tell.
  if (decoded.startsWith("/")) return undefined
  const from = file.split("/").slice(0, -1)
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      if (from.length > 1) from.pop()
    } else from.push(part)
  }
  return from.join("/")
}
