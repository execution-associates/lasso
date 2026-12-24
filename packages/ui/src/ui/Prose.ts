// An agent's or a bot's words as Markdown, laid out like claude.ai's chat:
// paragraphs apart, lists marked and indented, code on a fill (a block with
// a copy button), real links that open beside throne. The look is app.css's
// `.prose`; this file parses and picks the elements.
import { type Html, Markdown, MarkdownParser } from "@effect/ui/html"
import { Icon } from "../icons.ts"
import { Figure, isSvgSource, tableChartSvg } from "./figures.ts"
import { htmlAsMarkdown } from "./proseHtml.ts"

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

/** `<` on one line made literal, then `[` too, except inside inline code. */
const literalLine = (line: string, special: RegExp) =>
  line.replace(/(`+)[^`]*?\1|\\.|(.)/g, (all, _ticks, one: string | undefined) =>
    one === undefined || !special.test(one) ? all : `\\${one}`,
  )

const plain = (text: string): Markdown.Document =>
  ({
    blocks: text
      .split(/\n{2,}/)
      .filter((one) => one.trim() !== "")
      .map((one) => ({ _tag: "Paragraph", content: [{ _tag: "Text", value: one }] })),
  }) as unknown as Markdown.Document

// Links. The parser takes http(s), mailto and tel and refuses every other
// scheme for the whole line, which then read as text with the link's URL
// parsed as Markdown: an `sms:` link's percent-encoded body struck through
// between two `~`. So before parsing, every link and URL-ish token is settled
// here: an app link the parser refuses (sms:, facetime:) is parked behind a
// placeholder and put back after, a link to any other refused scheme is made
// literal whole, and a bare scheme token has its `*`, `_` and `~` escaped, so
// no URL is ever read as emphasis or strikethrough.

/** A URL's scheme, lower-cased, reading past controls and spaces as browsers do. */
export const schemeOf = (url: string): string | undefined =>
  /^([a-z][a-z0-9+.-]*):/i
    .exec([...url].filter((char) => char.charCodeAt(0) > 32).join(""))?.[1]
    ?.toLowerCase()

/** Schemes that open an app: drawn as an action, never in a new tab. */
const appSchemes = new Set(["sms", "tel", "mailto", "facetime", "facetime-audio"])
/** App schemes the parser refuses, carried past it behind a placeholder. */
const parkedSchemes = new Set(["sms", "facetime", "facetime-audio"])
/** Schemes a bare token is taken for a URL by even without `//`. */
const bareSchemes = new Set([
  ...appSchemes,
  "javascript",
  "data",
  "vbscript",
  "file",
  "geo",
  "maps",
])

/** What a link's URL may be: a web page, an app, or nothing (drawn as text). */
export const linkKind = (url: string): "web" | "app" | undefined => {
  const scheme = schemeOf(url)
  if (scheme === undefined || scheme === "http" || scheme === "https") return "web"
  return appSchemes.has(scheme) ? "app" : undefined
}

const placeholder = "#throne-link-"

/** Every ASCII punctuation mark escaped, so the parser reads the text as it is. */
const literal = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, "\\$&")

const linkish = new RegExp(
  [
    // An inline link: [text](destination "title")
    /(!?)\[((?:[^[\]\\]|\\.)*)\]\((\s*)([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)((?:\s+"[^"]*")?\s*)\)/
      .source,
    // An autolink: <scheme:...>
    /<([a-z][a-z0-9+.-]{1,31}:[^<>\s]*)>/.source,
    // A bare scheme token.
    /(?<![\w\\/@.:-])([a-z][a-z0-9+.-]{1,31}:[^\s<>]+)/.source,
  ].join("|"),
  "gi",
)

/** One line's links settled (see above), outside its inline code. */
const settleLinks = (line: string, parked: Array<string>) =>
  line.replace(/(`+)[^`]*?\1|([^`]+|`+)/g, (all, _ticks, rest: string | undefined) =>
    rest === undefined
      ? all
      : rest.replace(
          linkish,
          (
            match: string,
            bang: string | undefined,
            text: string | undefined,
            space: string | undefined,
            url: string | undefined,
            title: string | undefined,
            angle: string | undefined,
            bare: string | undefined,
          ) => {
            if (url !== undefined) {
              const scheme = schemeOf(url)
              if (scheme !== undefined && parkedSchemes.has(scheme) && bang === "") {
                parked.push(url)
                return `[${text}](${space}${placeholder}${parked.length - 1}${title})`
              }
              return linkKind(url) === undefined ? literal(match) : match
            }
            if (angle !== undefined) {
              const scheme = schemeOf(angle)
              if (scheme !== undefined && parkedSchemes.has(scheme)) {
                parked.push(angle)
                return `[${literal(angle)}](${placeholder}${parked.length - 1})`
              }
              return linkKind(angle) === undefined ? literal(match) : match
            }
            if (bare === undefined) return match
            const scheme = schemeOf(bare)
            if (scheme === "http" || scheme === "https") return match
            if (!bareSchemes.has(scheme ?? "") && !/^[^:]+:\/\//.test(bare)) return match
            // Emphasis closing right after it stays Markdown: "**Real data:** …" is a
            // word before a colon, not a data: URL, and its `**` closes the bold.
            const [, body = bare, tail = ""] = /^(.*?)([*_~]*)$/s.exec(bare) ?? []
            if (body.endsWith(":")) return match
            return body.replace(/[*_~]/g, "\\$&") + tail
          },
        ),
  )

/** The parked URLs put back into the links that stand for them. */
const unpark = (node: unknown, parked: ReadonlyArray<string>): unknown => {
  if (Array.isArray(node)) return node.map((one) => unpark(one, parked))
  // Only the parser's plain records: an Option (a link's title) stays itself.
  if (node === null || typeof node !== "object" || Object.getPrototypeOf(node) !== Object.prototype)
    return node
  const copy = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, unpark(value, parked)]),
  ) as Record<string, unknown>
  if (copy._tag === "Link" && typeof copy.url === "string" && copy.url.startsWith(placeholder)) {
    copy.url = parked[Number(copy.url.slice(placeholder.length))] ?? copy.url
  }
  return copy
}

/**
 * Markdown that always parses: what the parser refuses on a line is made
 * literal on that line, and text that still fails reads as plain paragraphs.
 */
export const parseLenient = (text: string): Markdown.Document => {
  const parked: Array<string> = []
  let source = outsideFences(text, (line) => settleLinks(noIslands(taskBoxes(line)), parked))
  for (let tries = 0; tries < 24; tries++) {
    try {
      const document = MarkdownParser.parseMarkdown(source)
      return parked.length === 0 ? document : (unpark(document, parked) as Markdown.Document)
    } catch (error) {
      const line = (error as { line?: number }).line
      if (typeof line !== "number") break
      const lines = source.split("\n")
      const at = line - 1
      const was = lines[at]
      if (was === undefined) break
      let now = literalLine(was, /</)
      if (now === was) {
        // A parked link made literal shows its own URL, never the placeholder.
        now = literalLine(was, /\[/).replace(/\(#throne-link-(\d+)\)/g, (all, index: string) => {
          const url = parked[Number(index)]
          return url === undefined ? all : `\\(${literal(url)}\\)`
        })
      }
      if (now === was) break
      lines[at] = now
      source = lines.join("\n")
    }
  }
  return plain(text)
}

/** The message an `sms:` link would put in the compose box, decoded. */
export const smsBody = (url: string): string | undefined => {
  if (schemeOf(url) !== "sms") return undefined
  const found = /[?&;]body=([^&]*)/i.exec(url)?.[1]
  if (found === undefined || found === "") return undefined
  try {
    return decodeURIComponent(found)
  } catch {
    return found
  }
}

const parsed = new Map<string, Markdown.Document>()

const documentOf = (text: string, html: boolean) => {
  const key = html ? `html\u0000${text}` : text
  let document = parsed.get(key)
  if (!document) {
    document = parseLenient(html ? htmlAsMarkdown(text) : text)
    if (parsed.size > 500) parsed.clear()
    parsed.set(key, document)
  }
  return document
}

/** How a file's Markdown differs from a chat's (the Files viewer). */
export interface ProseOptions<M> {
  /** README-style HTML is read as the Markdown it stands for (proseHtml.ts) instead of shown as text. */
  readonly html?: boolean
  /** Where a picture's URL is fetched from; undefined leaves it as written, null shows only alt text. */
  readonly image?: (url: string) => string | undefined | null
  /** A link drawn by the caller (one to another file, say); undefined draws it as a chat does. */
  readonly link?: (
    h: Html.H<M>,
    url: string,
    content: ReadonlyArray<unknown>,
  ) => unknown | undefined
  /** A class for each word, as its own element: a live reply's words fade in as they are added. */
  readonly words?: string
  /** Draw the agent's figures in chat: table charts and SVG code fences as images. */
  readonly figures?: boolean
}

/** A claude.ai artifact, which claude.ai marks with its own small icon. */
export const isArtifactLink = (url: string) =>
  /^https:\/\/claude\.ai\/(?:artifact|code\/artifact|public\/artifacts)\//.test(url)

// The copy buttons, of a code block and of an `sms:` link's message: one
// listener for the document, since they carry no message of their own (they
// change nothing in the app).
let copyWired = false
const wireCopy = () => {
  if (copyWired || typeof document === "undefined") return
  copyWired = true
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null
    const button = target?.closest?.(".prose-copy, .prose-copy-text")
    if (!button) return
    const text = button.classList.contains("prose-copy-text")
      ? button.getAttribute("data-text")
      : button.parentElement?.querySelector("pre")?.textContent
    if (text == null) return
    const done = () => {
      button.setAttribute("data-copied", "")
      setTimeout(() => button.removeAttribute("data-copied"), 1500)
    }
    navigator.clipboard?.writeText(text).then(done, () => undefined)
  })
}

/** A link whose text is its own address. */
const bareUrl = (link: Markdown.Link) =>
  link.content.length === 1 &&
  link.content[0]!._tag === "Text" &&
  link.content[0]!.value === link.url

const appIcon = (url: string) => {
  const scheme = schemeOf(url)
  return scheme === "sms"
    ? "link-sms"
    : scheme === "tel"
      ? "link-tel"
      : scheme === "mailto"
        ? "link-mailto"
        : "link-facetime"
}

/** Text as Markdown in claude.ai's chat layout (app.css `.prose`). */
export const Prose = <M>(h: Html.H<M>, text: string, options: ProseOptions<M> = {}) => {
  const document = documentOf(text, options.html === true)
  return Markdown.view(h, document, {
    views: {
      ...(options.words === undefined
        ? {}
        : {
            Text: (inner: Html.H<M>, text: Markdown.Text) =>
              inner.span.children(
                text.value
                  .split(/(\s+)/)
                  .map((part) =>
                    part === "" || /^\s+$/.test(part)
                      ? part
                      : inner.span.class(options.words!).children(part),
                  ),
              ),
          }),
      Image: (inner, image) => {
        const src = options.image?.(image.url)
        if (src === null) return inner.span.children(image.alt)
        return inner.img
          .class("prose-img")
          .attr("src", src ?? image.url)
          .attr("alt", image.alt)
          .attr("loading", "lazy")
      },
      Link: (inner, link, content) => {
        const own = options.link?.(inner as Html.H<M>, link.url, content)
        if (own !== undefined) return own as never
        const kind = linkKind(link.url)
        // A scheme nothing here opens reads as its text, never a link.
        if (kind === undefined) return inner.span.children(content)
        if (kind === "web")
          return (
            inner.a
              // A bare artifact address breaks anywhere, so its glyph stays on its first line
              // instead of waiting alone above an address too long to share it.
              .class("prose-link", isArtifactLink(link.url) && bareUrl(link) && "break-all")
              .attr("href", link.url)
              .attr("target", "_blank")
              .attr("rel", "noopener noreferrer")
              .children(isArtifactLink(link.url) ? [Icon(inner, "artifact"), ...content] : content)
          )
        // An app link (Messages, a call, Mail, FaceTime) opens in place, its
        // href exactly as written; an `sms:` one can copy its message too, for
        // a desktop with no Messages set up.
        const action = inner.a
          .class("prose-link prose-action")
          .attr("href", link.url)
          .children(Icon(inner, appIcon(link.url)), inner.span.children(content))
        const body = smsBody(link.url)
        if (body === undefined) return action
        wireCopy()
        return inner.span
          .class("prose-actions")
          .children(
            action,
            inner.button
              .class("prose-copy-text")
              .attr("type", "button")
              .attr("data-text", body)
              .attr("title", "Copy the message, to paste wherever you send it")
              .children(Icon(inner, "copy"), inner.span.children("Copy message")),
          )
      },
      CodeBlock: (inner, block) => {
        wireCopy()
        const language = block.language._tag === "Some" ? block.language.value : undefined
        if (options.figures === true && language?.trim() === "svg" && isSvgSource(block.value))
          return Figure(inner, block.value, "prose-svg-figure")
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
      Table: (inner, table, head, rows) => {
        const rendered = inner.div
          .class("prose-table")
          .children(inner.table.children(inner.thead.children(head), inner.tbody.children(rows)))
        const chart = options.figures === true ? tableChartSvg(table) : undefined
        return chart === undefined
          ? rendered
          : inner.div
              .class("prose-figure-group flex min-w-0 flex-col gap-2")
              .children(rendered, Figure(inner, chart, "prose-chart"))
      },
    },
  }).class("prose")
}
