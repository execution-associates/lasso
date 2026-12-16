// A view's header: one row, never two. The title takes its width and
// ellipsizes; the mono meta after it gives way first and is dropped, not cut
// to a few letters, when it has no room for a dozen characters (the title's
// tooltip carries it); controls sit at the right, 28px (40px on a phone),
// 8px apart. The header is a container: below `fold` (520px) it folds the
// controls marked `foldClass` into its ⋯ and shows the ones marked
// `unfoldClass`.
import { Mount, type View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Stream } from "effect"
import { cx } from "./cx.ts"
import { NameWithAi } from "./Field.ts"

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
    /**
     * A row of small links between the title and the controls, in place of the
     * meta: packed to the right, scrolling sideways when it outgrows its room.
     */
    readonly strip?: { readonly label: string; readonly items: View.Children<M, never> }
    /**
     * What takes the room left over: the strip by default, packed to the right;
     * or the title, when it holds something to read (Now's next meeting): it
     * keeps its whole width while it can, and the strip takes what is left,
     * never under three items wide (`min-w-pins`), scrolling past that.
     */
    readonly fill?: "strip" | "title"
    readonly hook?: string
    /**
     * A title that can be renamed: a double click or a right click on it starts
     * editing it in place, Enter (or leaving the field) saves, Escape cancels.
     */
    readonly rename?: {
      readonly start: M
      readonly editing: {
        readonly draft: string
        readonly typed: (text: string) => M
        readonly save: M
        readonly cancel: M
        /** The field's AI button: the naming model titles it instead. */
        readonly ai?: M
      } | null
    }
  },
) => {
  const meta = options.meta && options.meta.length > 0 ? options.meta.join(" · ") : ""
  const titleFills = options.fill === "title"
  const text = options.titleText ?? (typeof options.title === "string" ? options.title : "")
  return h.header
    .class(
      "bar",
      options.hook ?? false,
      "@container/bar sticky top-0 z-10 flex h-bar min-w-0 flex-none items-center gap-3 border-b border-line bg-plate-deep pl-4 pr-3 max-md:pl-3",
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
      options.rename?.editing
        ? h.div.class("relative min-w-0 flex-1").children(
            h.input
              .class(
                "bar-title-edit w-full min-w-0 rounded-input border border-accent bg-fill px-2 text-16 font-medium text-strong focus:outline-none",
                options.rename.editing.ai !== undefined && "pr-9",
              )
              .attr("aria-label", "New name")
              // Started empty (a shell's), the title it has now is the hint.
              .attr("placeholder", text)
              .value(options.rename.editing.draft)
              .onMount(FocusAndSelect())
              .on("input", ({ value }) => options.rename!.editing!.typed(value))
              .on("keydown", ({ key }) =>
                key === "Enter"
                  ? options.rename!.editing!.save
                  : key === "Escape"
                    ? options.rename!.editing!.cancel
                    : undefined,
              )
              .on("blur", () => options.rename!.editing!.save),
            options.rename.editing.ai !== undefined &&
              NameWithAi(h, text).on("click", options.rename.editing.ai),
          )
        : h.h1
            .class(
              "bar-title min-w-0 shrink truncate-1 text-16 font-medium text-strong",
              options.rename !== undefined && "cursor-text",
            )
            .attr(
              "title",
              `${meta === "" ? text : `${text} · ${meta}`}${options.rename ? " (double-click to rename)" : ""}`,
            )
            .on("dblclick", () => options.rename?.start)
            .on("contextmenu", () => options.rename?.start, {
              preventDefault: options.rename !== undefined,
            })
            .children(options.title),
      meta !== ""
        ? h.p
            .class("bar-meta @container flex-meta font-mono text-12 text-muted")
            .attr("title", meta)
            .children(
              h.span.class("bar-meta-text block truncate-1 @max-meta:invisible").children(meta),
            )
        : options.strip && options.strip.items.length > 0
          ? h.div
              .class(
                "bar-strip scrollbar-none flex min-w-0 overflow-x-auto",
                !titleFills
                  ? "flex-1"
                  : options.strip.items.length >= 3
                    ? "min-w-pins flex-1 basis-0"
                    : "ml-auto flex-none",
              )
              .attr("aria-label", options.strip.label)
              .children(
                // ml-auto packs it right while it fits; overflowing, it starts at the left edge and scrolls.
                h.div
                  .class("ml-auto flex flex-none items-center gap-1")
                  .children(options.strip.items),
              )
          : !titleFills && h.span.class("flex-1"),
      options.controls && options.controls.length > 0
        ? h.div.class("bar-controls flex flex-none items-center gap-2").children(options.controls)
        : false,
    )
}

/** Puts the caret in a field that has just appeared, its text selected. */
export const FocusAndSelect = Mount.makeStream("FocusAndSelect", {}, (node: HTMLInputElement) =>
  Stream.fromEffect(
    Effect.sync(() => {
      node.focus()
      node.select()
    }),
  ).pipe(Stream.drain),
)

/** A header band's plain class list, for headers that are not a view's (Now's sentence). */
export const headerBandClass = cx(
  "sticky top-0 z-10 flex min-w-0 items-center gap-3 border-b border-line bg-plate-deep",
)
