// Waiting, drawn one way everywhere: a spinner and a line ("Loading the
// browsers…") where a short answer goes, or skeleton rows the height of the
// rows to come where a list or a table goes. Either is a live status
// (role=status, aria-busy) and shows only after 150ms (`.loading-reveal` in
// app.css), so an answer that comes at once never flashes it. An empty state
// is drawn only once the read has answered; a failure keeps its own line and
// Retry (`Failed`). A button waiting on its answer is `Button({ pending })`.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Button } from "./Button.ts"
import { cx } from "./cx.ts"
import { Spinner } from "./Spinner.ts"

export { Spinner }

export interface LoadingOptions {
  readonly hook?: string
  readonly key?: string
  /** Centred in the space it is given (a view's whole page, a dialog). */
  readonly center?: boolean
}

/** A spinner and what is being read, as one live status line. */
export const Loading = <M>(h: Html.H<M>, text: string, options: LoadingOptions = {}) => {
  const line = h.p
    .class(
      cx(
        "loading loading-reveal flex items-center gap-2 text-13 text-muted",
        options.center && "justify-center py-6",
        options.hook,
      ),
    )
    .attr("role", "status")
    .attr("aria-busy", "true")
    .attr("aria-live", "polite")
    .children(Spinner(h), text)
  return options.key ? line.key(options.key) : line
}

export interface SkeletonOptions {
  /** What is being read, for a screen reader ("Loading the browsers…"). */
  readonly label: string
  readonly rows?: number
  /** Each row's height: a table's (37px) or a card's (64px). */
  readonly row?: "table" | "card"
  readonly hook?: string
  readonly key?: string
}

// Bars of varied lengths, so the rows read as rows of text, not a grid.
const widths = ["w-2/5", "w-1/4", "w-1/3", "w-1/5"] as const

/** Placeholder rows where a list or table will be, each the height of a real one. */
export const Skeleton = <M>(h: Html.H<M>, options: SkeletonOptions) => {
  const rows = Math.max(1, options.rows ?? 3)
  const card = options.row === "card"
  const block = h.div
    .class(cx("skeleton loading-reveal flex flex-col", options.hook))
    .attr("role", "status")
    .attr("aria-busy", "true")
    .attr("aria-live", "polite")
    .attr("aria-label", options.label)
    .children(
      Array.from({ length: rows }, (_, index) =>
        h.div
          .key(`row-${index}`)
          .class(
            cx(
              "skeleton-row flex flex-col justify-center gap-2 border-b border-line last:border-b-0",
              card ? "h-card" : "h-row",
            ),
          )
          .attr("aria-hidden", "true")
          .children(
            h.span.class(cx("block h-3 animate-pulse bg-fill", widths[index % widths.length])),
            card && h.span.class("block h-2 w-3/5 animate-pulse bg-fill opacity-60"),
          ),
      ),
      h.span.class("visually-hidden").children(options.label),
    )
  return options.key ? block.key(options.key) : block
}

export interface SkeletonTilesOptions {
  readonly label: string
  readonly tiles?: number
  /** The grid's own classes (its columns), so the placeholders take the tiles' places. */
  readonly hook?: string
  readonly key?: string
}

/** Placeholder tiles where a grid of tiles will be (Now's bots): a round picture and a line each. */
export const SkeletonTiles = <M>(h: Html.H<M>, options: SkeletonTilesOptions) => {
  const tiles = Math.max(1, options.tiles ?? 6)
  const block = h.div
    .class(cx("skeleton skeleton-tiles loading-reveal grid gap-2", options.hook))
    .attr("role", "status")
    .attr("aria-busy", "true")
    .attr("aria-live", "polite")
    .attr("aria-label", options.label)
    .children(
      Array.from({ length: tiles }, (_, index) =>
        h.div
          .key(`tile-${index}`)
          .class(
            "skeleton-tile flex flex-col items-center gap-2 border border-faint bg-plate-deep px-2 py-3",
          )
          .attr("aria-hidden", "true")
          .children(
            h.span.class("block size-picture-tile animate-pulse rounded-full bg-fill"),
            h.span.class(cx("block h-3 animate-pulse bg-fill", widths[index % widths.length])),
            h.span.class("block h-2 w-1/3 animate-pulse bg-fill opacity-60"),
          ),
      ),
      h.span.class("visually-hidden").children(options.label),
    )
  return options.key ? block.key(options.key) : block
}

/** A read that failed: its reason, and Retry to ask again. */
export const Failed = <M>(
  h: Html.H<M>,
  reason: View.Input<M, never>,
  retry: M,
  options: { readonly hook?: string; readonly key?: string } = {},
) => {
  const line = h.div
    .class(cx("failed flex flex-wrap items-center gap-3", options.hook))
    .attr("role", "alert")
    .children(
      h.span.class("text-13 text-bad").children(reason),
      Button(h, { kind: "link", label: "Retry" }).on("click", retry),
    )
  return options.key ? line.key(options.key) : line
}
