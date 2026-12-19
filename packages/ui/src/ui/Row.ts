// A row of a list: an optional 16px gutter (a fold chevron, or empty, so every
// title lines up), a status mark, the title and at most one second line (both
// cut with an ellipsis), the meta at the right (a time, a badge), and its
// actions (the ⋯) centred on the row: on hover with a mouse, always on touch,
// where the row keeps room for them so nothing runs under them. On touch a
// page's two-line row centres them on its title line instead, with its mark. 30px with one
// line and 46px with two (44 and 56 on a phone); a child terminal is 28px and
// starts at its parent's title. In the rail a child's tint starts there too,
// not at the rail's edge, so a nested row lights only its own content; any
// rail row's tint starts at its mark, past the gutter that lines up with the
// section's caret.
import type { Renderer, View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export interface RowOptions<M> {
  readonly key: string
  readonly href?: string
  readonly mark?: View.Input<M, never>
  readonly title: View.Input<M, never>
  /** The title as text, for the tooltip. */
  readonly titleText?: string
  readonly titleTone?: "strong" | "ink" | "muted"
  /** A monospace title; a child's is, unless this is false. */
  readonly mono?: boolean
  readonly second?: View.Input<M, never>
  readonly secondTone?: "accent" | "muted"
  readonly meta?: View.Input<M, never>
  readonly actions?: View.Children<M, never>
  /** The gutter: a fold control (placed over it), or true for an empty one. Absent: no gutter. */
  readonly gutter?: true | { readonly fold: View.Input<M, never> }
  /** A nested row; "deep" one level further in, under a nested agent. */
  readonly child?: boolean | "deep"
  readonly here?: boolean
  readonly inset?: "rail" | "page"
  /** Names for tests and hooks; no style. */
  readonly hook?: string
  readonly context?: (x: number, y: number) => M
  /** Sent as its link is clicked, beside the link's own navigation. */
  readonly press?: M
  /** A row the person can move in its list: Alt+↑/↓ on its link, and how a drag shows it. */
  readonly movable?: Movable<M>
  /**
   * On a phone, the row can be swiped left (under a SwipeAway mount, which says
   * the id): the label shows on the strip it uncovers.
   */
  readonly swipe?: { readonly label: string; readonly id: string }
  /**
   * Actions wider than the ⋯ (a labelled button): wherever they always show (a
   * phone, a touch screen) they sit beside the row in flow, so however wide
   * they are the row's text is cut before them.
   */
  readonly wide?: boolean
}

/** What a row that can be moved in its list needs. */
export interface Movable<M> {
  /** Its link, for focus to follow it as it moves and to measure it for a drag. */
  readonly ref: Renderer.Ref<HTMLAnchorElement>
  /** Alt+↑ (-1) or Alt+↓ (1). */
  readonly move: (by: -1 | 1) => M
  /** The row being dragged: lifted off the list. */
  readonly lifted?: boolean
  /** Where it would land shows as a line: above this row, or below it (the last). */
  readonly drop?: "before" | "after" | undefined
}

export const Row = <M>(h: Html.H<M>, o: RowOptions<M>) => {
  const two = o.second !== undefined && o.second !== false && o.second !== null
  const gutter = o.gutter !== undefined
  const page = o.inset === "page"
  // A rail's child is moved in whole instead of padded in, so its tint begins at its title.
  const child = o.child === true || o.child === "deep"
  const nested = child && !page
  // A rail row's gutter (and its fold or grip) sits outside its tint, which
  // starts at its mark: only the section heads above reach the rail's edge.
  const grouped = gutter && !page && !nested
  const hasActions = o.actions !== undefined && o.actions.length > 0
  const wide = hasActions && o.wide === true
  // On touch a page's two-line row puts its actions on the title line (8px down, 20px tall).
  const onTitle = hasActions && two && page && !child
  const linkClass = cx(
    "row-link grid items-center gap-x-2 no-underline",
    nested ? "grid-row-nested" : gutter && !grouped ? "grid-row" : "grid-row-bare",
    o.child
      ? "min-h-child max-md:min-h-touch"
      : two
        ? cx("min-h-row-2 max-md:min-h-touch-2", page ? "py-2" : "py-1")
        : "min-h-row max-md:min-h-touch",
    page ? "px-page" : "px-2",
    // The actions float over the row's end; whenever they show, the row gives up
    // their width so the title is cut before them, never under them.
    hasActions &&
      (wide
        ? "min-w-0 flex-1 md:pointer-fine:group-hover/row:pr-actions md:pointer-fine:group-focus-within/row:pr-actions"
        : "pointer-coarse:pr-actions max-md:pr-actions group-hover/row:pr-actions group-focus-within/row:pr-actions"),
    o.here ? "bg-here text-strong" : "text-ink hover:bg-hover",
    // A rail's row lights like a control, so its tint takes the theme's corners; a page's runs edge to edge.
    !page && "rounded-control",
    !page &&
      (nested
        ? cx(o.child === "deep" ? "ml-row-grandchild" : "ml-row-child", "mr-row")
        : grouped
          ? "ml-row-grouped mr-row"
          : "mx-row"),
  )
  const cells: ReadonlyArray<View.Input<M, never>> = [
    gutter && !nested && !grouped
      ? h.span.class("row-gutter w-gutter").attr("aria-hidden", "true")
      : false,
    nested
      ? false
      : o.child || o.mark === undefined
        ? h.span.attr("aria-hidden", "true").children()
        : o.mark,
    h.span
      .class(
        "row-title truncate-1",
        o.mono === true || (o.child && o.mono !== false)
          ? "font-mono text-12"
          : o.child
            ? "text-12"
            : page
              ? "text-14"
              : "text-13",
        o.child
          ? cx("flex items-center gap-1", o.titleTone === "strong" ? "text-strong" : "text-muted")
          : o.titleTone === "strong"
            ? "font-medium text-strong"
            : o.titleTone === "muted"
              ? "text-muted"
              : "",
      )
      .children(o.title),
    o.meta !== undefined && o.meta !== false
      ? h.span
          .class(
            "row-end justify-self-end font-mono text-11 text-muted whitespace-nowrap",
            hasActions &&
              "group-hover/row:invisible group-focus-within/row:invisible pointer-coarse:visible max-md:visible",
          )
          .children(o.meta)
      : h.span.children(),
    two
      ? h.span
          .class(
            "row-ask truncate-1",
            page ? "text-13" : "text-12",
            nested ? "col-start-1" : gutter && !grouped ? "col-start-3" : "col-start-2",
            o.secondTone === "muted" ? "text-muted" : "text-accent",
          )
          .children(o.second)
      : false,
  ]
  const anchor = o.href
    ? h.a
        .class(linkClass, o.movable && "select-none")
        .attr("href", o.href)
        .attr("aria-current", o.here ? "page" : undefined)
        .attr("title", o.titleText)
        .children(...cells)
    : undefined
  const movable = o.movable
  const pressed = anchor && o.press !== undefined ? anchor.on("click", o.press) : anchor
  const link = pressed
    ? movable
      ? pressed
          .ref(movable.ref)
          // A link's own drag (its address) would take the press from the list's.
          .attr("draggable", "false")
          .attr("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown")
          .on(
            "keydown",
            ({ key, alt, ctrl, meta, shift }) =>
              alt && !ctrl && !meta && !shift && (key === "ArrowUp" || key === "ArrowDown")
                ? movable.move(key === "ArrowUp" ? -1 : 1)
                : undefined,
            { preventDefault: true },
          )
      : pressed
    : h.div
        .class(linkClass)
        .attr("title", o.titleText)
        .children(...cells)
  const li = h.li
    .key(o.key)
    .class(
      "row",
      o.hook ?? false,
      "group/row relative",
      wide &&
        cx(
          "items-center pointer-coarse:flex max-md:flex",
          onTitle && "pointer-coarse:items-start max-md:items-start",
        ),
      o.movable?.lifted && "row-lifted opacity-50",
      o.swipe && "overflow-hidden max-md:touch-pan-y",
      o.movable?.drop === "before" &&
        "row-drop-before before:absolute before:inset-x-2 before:-top-px before:z-1 before:border-t-2 before:border-accent",
      o.movable?.drop === "after" &&
        "row-drop-after after:absolute after:inset-x-2 after:-bottom-px after:z-1 after:border-t-2 after:border-accent",
    )
    .children(
      o.swipe
        ? h.span
            .class(
              "row-swipe absolute inset-y-0 right-0 flex w-0 items-center justify-end overflow-hidden bg-accent-tint text-13 font-medium whitespace-nowrap text-accent md:hidden",
              "data-armed:bg-accent data-armed:text-surface",
            )
            .attr("aria-hidden", "true")
            .children(h.span.class("px-4").children(o.swipe.label))
        : false,
      link,
      gutter && typeof o.gutter === "object"
        ? h.span
            // Centred on the title's line (on a one-line row, the row), and in the
            // rail on its gutter, left of its tint. A phone's taller two-line row
            // gives its first line 4px more.
            .class(
              "row-fold-slot absolute",
              !two
                ? "top-1/2 -translate-y-1/2"
                : page
                  ? "top-1 max-md:top-2"
                  : "top-0 max-md:top-1",
              page ? "left-1 md:left-2" : "left-gutter -translate-x-1/2",
            )
            .children(o.gutter.fold)
        : false,
      hasActions
        ? h.span
            .class(
              "row-actions absolute top-1/2 flex -translate-y-1/2 items-center gap-2",
              page ? "right-2" : "right-row",
              wide &&
                "flex-none pointer-coarse:static pointer-coarse:mr-2 pointer-coarse:translate-y-0 max-md:static max-md:mr-2 max-md:translate-y-0",
              onTitle &&
                (wide
                  ? "pointer-coarse:mt-2 pointer-coarse:h-line max-md:mt-2 max-md:h-line"
                  : "pointer-coarse:top-2 pointer-coarse:h-line pointer-coarse:translate-y-0 max-md:top-2 max-md:h-line max-md:translate-y-0"),
              "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
            )
            .children(o.actions)
        : false,
    )
  const swiping = o.swipe ? li.attr("data-swipe", o.swipe.id) : li
  return o.context
    ? swiping.attr("data-menu", "").on("contextmenu", ({ x, y }) => o.context!(x, y), {
        preventDefault: true,
      })
    : swiping
}

/** Rows under one another; `divided` draws a hairline between them. */
export const List = <M>(
  h: Html.H<M>,
  options: {
    readonly divided?: boolean
    readonly hook?: string
    readonly label?: string
  },
  ...rows: View.Children<M, never>
) =>
  h.ul
    .class(options.hook ?? "rows", "flex flex-col", options.divided ? "divide-y divide-line" : "")
    .attr("aria-label", options.label)
    .children(rows)

/** A row's fold chevron: a 32 by 28px target over the 16px gutter, turned down when open. */
export const rowFoldClass =
  "row-fold grid h-control w-8 cursor-pointer place-items-center text-muted hover:text-accent"
