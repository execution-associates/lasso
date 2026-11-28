// Tables: 8px 12px cells (the first and last flush with the panel's
// padding), hairlines between rows, one line per cell (a long value
// truncates with its text in a title; a `wrap` column is prose), numbers
// at the right.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export interface Column {
  readonly label: string
  /** Read by a screen reader only. */
  readonly hidden?: boolean
  readonly num?: boolean
  readonly wrap?: boolean
  /** Not shown when the panel is narrow. */
  readonly narrow?: false
}

export interface TableRow<M> {
  readonly key: string
  readonly cells: ReadonlyArray<View.Input<M, never>>
  readonly hook?: string
  readonly muted?: boolean
}

const cell = (column: Column | undefined) =>
  cx(
    "px-3 py-2 align-top first:pl-0 last:pr-0",
    column?.wrap ? "min-w-wrap whitespace-normal" : "whitespace-nowrap",
    column?.num && "text-right tabular",
    column?.narrow === false && "@max-narrow/panel:hidden",
  )

export const Table = <M>(
  h: Html.H<M>,
  options: {
    readonly columns: ReadonlyArray<Column>
    readonly rows: ReadonlyArray<TableRow<M>>
    readonly rowHeader?: boolean
    readonly hook?: string
    readonly label?: string
  },
) =>
  h.div.class("table-wrap max-w-full overflow-x-auto").children(
    h.table
      .class("table", options.hook ?? false, "w-full border-collapse text-13")
      .attr("aria-label", options.label)
      .children(
        h.thead.children(
          h.tr.class("border-b border-line").children(
            options.columns.map((column, index) =>
              h.th
                .key(String(index))
                .attr("scope", "col")
                .class(
                  cell(column),
                  "font-mono text-11 font-normal tracking-label text-muted",
                  column.num ? "" : "text-left",
                )
                .children(
                  column.hidden ? h.span.class("sr-only").children(column.label) : column.label,
                ),
            ),
          ),
        ),
        h.tbody.class("divide-y divide-line").children(
          options.rows.map((row) =>
            h.tr
              .key(row.key)
              .class(row.hook ?? false, row.muted ? "text-muted" : "")
              .children(
                row.cells.map((content, index) =>
                  options.rowHeader && index === 0
                    ? h.th
                        .key(String(index))
                        .attr("scope", "row")
                        .class(cell(options.columns[index]), "text-left font-normal text-strong")
                        .children(content)
                    : h.td.key(String(index)).class(cell(options.columns[index])).children(content),
                ),
              ),
          ),
        ),
      ),
  )

/** A long value, cut to one line at 28ch, its whole text in the title. */
export const Trunc = <M>(h: Html.H<M>, text: string, extra?: string) =>
  h.span
    .class("trunc block max-w-trunc truncate-1", extra ?? false)
    .attr("title", text)
    .children(text)
