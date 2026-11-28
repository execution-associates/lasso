// A view's header: one row, never two. The title takes its width and
// ellipsizes; the mono meta after it gives way first and is dropped, not cut
// to a few letters, when it has no room for a dozen characters (the title's
// tooltip carries it); controls sit at the right, 28px, 8px apart. The header
// is a container: below `fold` (520px) it folds the controls marked
// `foldClass` into its ⋯ and shows the ones marked `unfoldClass`.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

/** Shown while the header has room; folded into the ⋯ below 520px. */
export const foldClass = "@max-fold/bar:hidden"
/** Shown only when the header has folded. */
export const unfoldClass = "@min-fold/bar:hidden"

export const HeaderBar = <M>(
  h: Html.H<M>,
  options: {
    readonly title: View.Input<M, never>
    readonly titleText?: string
    readonly meta?: ReadonlyArray<string>
    readonly back?: { readonly href: string; readonly label: string } | null
    readonly controls?: View.Children<M, never>
    readonly hook?: string
  },
) => {
  const meta = options.meta && options.meta.length > 0 ? options.meta.join(" · ") : ""
  const text = options.titleText ?? (typeof options.title === "string" ? options.title : "")
  return h.header
    .class(
      "bar",
      options.hook ?? false,
      "@container/bar sticky top-0 z-10 flex h-bar min-w-0 flex-none items-center gap-3 border-b border-line bg-plate pl-4 pr-3 max-md:pl-3",
    )
    .children(
      options.back
        ? h.a
            .class(
              "bar-back flex h-control flex-none items-center gap-1 pr-1 text-13 text-muted no-underline hover:text-strong",
            )
            .attr("href", options.back.href)
            .attr("aria-label", options.back.label)
            .children(
              h.span.class("chevron-back").attr("aria-hidden", "true"),
              h.span.class("bar-back-text").children(options.back.label),
            )
        : false,
      h.h1
        .class("bar-title min-w-0 shrink truncate-1 text-16 font-medium text-strong")
        .attr("title", meta === "" ? text : `${text} · ${meta}`)
        .children(options.title),
      meta !== ""
        ? h.p
            .class("bar-meta @container flex-meta font-mono text-12 text-muted")
            .attr("title", meta)
            .children(
              h.span.class("bar-meta-text block truncate-1 @max-meta:invisible").children(meta),
            )
        : h.span.class("flex-1"),
      options.controls && options.controls.length > 0
        ? h.div.class("bar-controls flex flex-none items-center gap-2").children(options.controls)
        : false,
    )
}

/** A header band's plain class list, for headers that are not a view's (Now's sentence). */
export const headerBandClass = cx(
  "sticky top-0 z-10 flex min-w-0 items-center gap-3 border-b border-line bg-plate",
)
