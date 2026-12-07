// The segmented control: one bordered strip of 28px items, the selected one tinted.
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "../icons.ts"
import { Badge } from "./Badge.ts"
import { cx } from "./cx.ts"

export interface SegItem<M> {
  readonly label: string
  readonly on: boolean
  /** A link item, for views of one thing … */
  readonly href?: string
  /** … or a radio, for a choice. */
  readonly message?: M
  readonly count?: number
  readonly key?: string
  /** Drawn in the label's place; the label stays its accessible name and its tooltip. */
  readonly icon?: IconName
}

const itemClass = (on: boolean) =>
  cx(
    "seg-item inline-flex items-center gap-1 px-3 text-12 font-medium no-underline whitespace-nowrap cursor-pointer not-first:border-l not-first:border-faint",
    on ? "seg-on bg-here text-strong" : "text-muted hover:text-strong",
  )

export const Segmented = <M>(
  h: Html.H<M>,
  options: {
    readonly label: string
    readonly items: ReadonlyArray<SegItem<M>>
    readonly hook?: string
  },
) => {
  const links = options.items.every((item) => item.href !== undefined)
  const kids = options.items.map((item) =>
    item.href !== undefined
      ? h.a
          .key(item.key ?? item.label)
          .class(itemClass(item.on))
          .attr("href", item.href)
          .attr("aria-current", item.on ? "page" : undefined)
          .children(
            item.label,
            item.count !== undefined && item.count > 0 ? Badge(h, String(item.count)) : false,
          )
      : h.button
          .key(item.key ?? item.label)
          .class(itemClass(item.on))
          .attr("type", "button")
          .attr("role", "radio")
          .attr("aria-checked", item.on ? "true" : "false")
          .on("click", item.message as M)
          .attr("aria-label", item.icon ? item.label : undefined)
          .attr("title", item.icon ? item.label : undefined)
          .children(
            item.icon ? Icon(h, item.icon) : item.label,
            item.count !== undefined && item.count > 0 ? Badge(h, String(item.count)) : false,
          ),
  )
  return links
    ? h.nav
        .class(
          "seg",
          options.hook ?? false,
          "inline-flex h-control flex-none overflow-hidden rounded-control border border-faint",
        )
        .attr("aria-label", options.label)
        .children(kids)
    : h.div
        .class(
          "seg",
          options.hook ?? false,
          "inline-flex h-control flex-none overflow-hidden rounded-control border border-faint",
        )
        .attr("role", "radiogroup")
        .attr("aria-label", options.label)
        .children(kids)
}
