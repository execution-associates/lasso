// A count or a short label beside something: the rail's badge, everywhere.
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export type BadgeTone = "neutral" | "accent" | "outline"

export const badgeClass = (tone: BadgeTone = "neutral") =>
  cx(
    "inline-block flex-none rounded-chip px-1 font-mono text-11 font-medium tabular whitespace-nowrap",
    tone === "accent" && "bg-accent text-surface",
    tone === "neutral" && "bg-badge text-strong",
    tone === "outline" && "rounded-chip border border-faint text-muted",
  )

/** A count or a word in the badge's shape. `hook` names it for tests and nothing else. */
export const Badge = <M>(h: Html.H<M>, text: string, tone: BadgeTone = "neutral", hook = "badge") =>
  h.span.class(hook, badgeClass(tone)).children(text)

/** A category label: mono, spaced capitals, outlined (PERMISSION, MONEY, admin). */
export const Tag = <M>(
  h: Html.H<M>,
  text: string,
  options: { readonly tone?: "muted" | "accent"; readonly hook?: string } = {},
) =>
  h.span
    .class(
      options.hook ?? "tag",
      // As tall as the text beside it, not its line: the caps with a pixel above and below.
      "inline-block flex-none rounded-chip border px-1 py-px font-mono text-11 leading-none uppercase tracking-label whitespace-nowrap",
      options.tone === "accent" ? "border-accent text-accent" : "border-faint text-muted",
    )
    .children(text)
