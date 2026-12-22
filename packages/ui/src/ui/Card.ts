// Now's answer cards (and the same card inside a bot's chat): one plate, a
// 12px inset, a head line (mark, kind, who and where, the wait), the
// question, its detail, and a row of choices 8px apart. The focused card has
// an accent border.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Tag } from "./Badge.ts"
import { buttonClass } from "./Button.ts"
import { cx } from "./cx.ts"
import { Icon } from "../icons.ts"
import { isArtifactLink, Prose } from "./Prose.ts"

export const cardClass = (focused: boolean, inline = false) =>
  cx(
    "card flex min-w-0 flex-col gap-3 rounded-surface border bg-plate-deep p-4 shadow-lift",
    focused ? "card-focused border-accent" : "border-faint",
    inline && "card-inline max-w-dialog",
  )

export const CardHead = <M>(
  h: Html.H<M>,
  options: {
    readonly mark: View.Input<M, never>
    readonly kind: string
    readonly step?: string
    readonly who: string
    readonly where: string
    readonly link: string | null
    readonly age: string
    readonly stay?: () => undefined
    /** Left of the age, at the card's top right: an ask's Dismiss. */
    readonly aside?: View.Input<M, never>
  },
) =>
  h.header.class("card-head flex min-w-0 items-center gap-2").children(
    // The head's line: mark, kind, step and who; then its corner.
    h.span
      .class("card-line flex h-6 min-w-0 flex-1 items-center gap-2")
      .children(
        options.mark,
        Tag(h, options.kind, { hook: "tag tag-kind", tone: "accent" }),
        options.step
          ? h.span
              .class("card-step font-mono text-11 text-muted whitespace-nowrap")
              .children(options.step)
          : false,
        options.link !== null
          ? h.a
              .class(
                "card-who group/who flex min-w-0 flex-1 items-baseline gap-2 no-underline whitespace-nowrap",
              )
              .attr("href", options.link)
              .attr("title", `${options.who} · ${options.where}`)
              .children(
                h.span
                  .class("card-who-name truncate-1 text-13 text-ink group-hover/who:text-accent")
                  .children(options.who),
                h.span
                  .class("card-who-where truncate-1 font-mono text-11 text-muted max-md:hidden")
                  .children(options.where),
              )
          : h.span
              .class("card-who flex min-w-0 flex-1")
              .children(
                h.span.class("card-who-name truncate-1 text-13 text-ink").children(options.who),
              ),
      ),
    CardCorner(
      h,
      h.span
        .class("card-age font-mono text-11 text-muted whitespace-nowrap")
        .attr("title", "Waiting for")
        .children(options.age),
      options.aside,
    ),
  )

/** A card head's right end: what sits left of its age (an ask's Dismiss), then the age. */
export const CardCorner = <M>(
  h: Html.H<M>,
  age: View.Input<M, never>,
  aside?: View.Input<M, never>,
) => h.span.class("card-corner flex h-6 flex-none items-center gap-3").children(aside ?? false, age)

export const CardTitle = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.h2
    .class("card-title min-w-0 max-w-prose wrap-anywhere text-18 font-medium text-strong")
    .children(text)

export const CardDetail = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.p
    .class("card-detail min-w-0 max-w-prose wrap-anywhere text-13 leading-relaxed text-ink")
    .children(text)

/**
 * The detail as the chat draws a message (ui/Prose.ts): an ask's `why` is
 * the bot's own Markdown, so `[#91](…)` is a link "#91", `**this**` bold and
 * `code` a chip, while plain text reads exactly as written.
 */
export const CardProse = <M>(h: Html.H<M>, text: string) =>
  h.div
    .class("card-detail min-w-0 max-w-prose text-13 leading-relaxed text-ink")
    .children(Prose(h, text))

// A bare https link in plain text, up to whitespace; closing punctuation stays text.
const linkRe = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'”’]/g

/**
 * Plain text with its bare links made real ones (a new tab; a claude.ai
 * artifact marked as the chat marks it). The rest stays text, never markup.
 */
export const Linked = <M>(h: Html.H<M>, text: string) => {
  const out: Array<string | Html.Element<M, never, any, any, any>> = []
  let at = 0
  for (const match of text.matchAll(linkRe)) {
    const url = match[0]
    const start = match.index ?? 0
    if (start > at) out.push(text.slice(at, start))
    out.push(
      h.a
        // An artifact's breaks anywhere, so its glyph stays on the address's first line.
        .class("prose-link", isArtifactLink(url) ? "break-all" : "wrap-anywhere")
        .attr("href", url)
        .attr("target", "_blank")
        .attr("rel", "noopener noreferrer")
        .children(isArtifactLink(url) ? [Icon(h, "artifact"), url] : [url]),
    )
    at = start + url.length
  }
  if (at < text.length) out.push(text.slice(at))
  return h.span.children(...out)
}

/** The choices: buttons at least 28px tall, 8px apart, wrapping; a long one takes lines of its own. */
export const CardActions = <M>(h: Html.H<M>, ...kids: View.Children<M, never>) =>
  h.div.class("card-choices flex min-w-0 flex-wrap items-center gap-2 pt-2").children(kids)

/**
 * A choice: the first is primary; a multi-select's picked ones are pressed.
 * On the focused card its key shows. Its label wraps, so a long option stays
 * inside the card at any width.
 */
export const chipClass = (primary: boolean, pressed: boolean) =>
  cx(
    "chip",
    primary && "chip-primary",
    pressed && "chip-on",
    buttonClass(primary ? "primary" : "secondary", pressed, true),
    "text-13",
  )

/** A command or a path on a card: one mono line on the stage colour. */
export const codeClass =
  "code flex min-w-0 items-baseline gap-3 rounded-control border border-line bg-stage px-2 py-1"
export const codeTextClass = "code-text min-w-0 flex-1 truncate-1 font-mono text-12 text-ink"
