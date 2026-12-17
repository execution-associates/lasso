// A row's menu, for its right click or its "⋯" button: one at a time, at
// the point it was opened, drawn on the ui-kit's headless Menu. The kit owns
// what a hand-rolled one got wrong: focus starts on the first item, the
// arrow keys, Home, End and typeahead move it, Enter picks, and Escape, Tab
// or a press anywhere outside closes it, with focus back where it was.
//
// It always fits the window: below the point, or above it when there is more
// room there, slid left or right and then up or down to stay a margin inside;
// never taller than the window less its margins, its rows scrolling within.
// A page that changes its height (a menu's "Log a past day…") is a new
// opening, placed again. A page can be a calendar's days instead of rows
// (`MenuGrid`), walked with the arrow keys.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Menu, Positioning } from "@effect/ui-kit"
import { Effect, Schema, Stream } from "effect"
import { Icon, type IconName } from "../icons.ts"
import { Glass } from "../ui/Glass.ts"

/** An item's icon before its label (one of icons.ts). */
const MenuIcon = Schema.Literals([
  "sun",
  "moon",
  "system",
  "check",
  "settings",
  "chevron",
  "prompt",
  "beside",
  "below",
  "folder",
  "folder-open",
  "changes",
  "file",
  "down",
  "download",
  "split",
  "external",
  "park",
  "close-agent",
  "start",
  "stop",
  "restart",
  "gear",
  "fork",
])

/** One item of a row's menu. `danger` items are set apart. */
export const MenuItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  danger: Schema.Boolean,
  /** An icon before the label (one of icons.ts). */
  icon: Schema.optional(MenuIcon),
  /** Set on a group of choices: the item is a radio, with a check when it is the current one. */
  checked: Schema.optional(Schema.Boolean),
  /** Set the item apart with a rule above it, without the danger colour. */
  apart: Schema.optional(Schema.Boolean),
  /**
   * A link: drawn as a real `<a>` in a new tab, so a tap, click or Enter
   * follows it natively. A window opened later, from a message, is one iOS
   * blocks (the home-screen app above all).
   */
  href: Schema.optional(Schema.String),
  /** With `href`: the link saves what it points at rather than opening it in a new tab. */
  download: Schema.optional(Schema.Boolean),
})
export type MenuItem = typeof MenuItem.Type

/**
 * Where a menu is open: what it is for, and at which point of the viewport.
 * `n` counts openings, so a menu opened again is a new instance.
 */
export const MenuAt = Schema.Struct({
  target: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  n: Schema.Number,
})
export type MenuAt = typeof MenuAt.Type

/**
 * How far a menu keeps from the window's edges, in pixels. `max-h-menu`
 * (app.css) caps its height at the window less twice this.
 */
export const menuMargin = 8

/** How the kit places a row's menu: from its point or, opened from the keyboard, the header's right end. */
const menuPositioner = (keyboard: boolean): Positioning.PositionerOptions => ({
  side: "bottom",
  align: keyboard ? "end" : "start",
  sideOffset: 2,
  collisionPadding: menuMargin,
  // Flip to the side with more room, then slide along both axes to stay inside.
  sticky: true,
})

/** The kit's own defaults for a dropdown menu, which `menuPositioner` completes. */
const menuDefaults = {
  side: "bottom",
  collisionAvoidance: Positioning.dropdownCollisionAvoidance,
} as const

export interface MenuFit {
  readonly x: number
  readonly y: number
  /** The height it is drawn at: its own, or the window's less the margins when that is less. */
  readonly height: number
  readonly side: Positioning.Side
}

/**
 * Where a menu of a size lands for a point in a window, as the kit places it
 * with `menuPositioner`, and how tall it is drawn. Pure, for the tests: the
 * view places it with the same options and the same cap.
 */
export const fitMenu = (input: {
  readonly point: { readonly x: number; readonly y: number }
  readonly size: { readonly width: number; readonly height: number }
  readonly viewport: { readonly width: number; readonly height: number }
  readonly keyboard?: boolean
}): MenuFit => {
  const { point, size, viewport } = input
  const height = Math.max(0, Math.min(size.height, viewport.height - 2 * menuMargin))
  const boundary = { x: 0, y: 0, width: viewport.width, height: viewport.height }
  const placed = Positioning.place({
    anchor: { x: point.x, y: point.y, width: 0, height: 0 },
    popup: { width: size.width, height },
    arrow: null,
    boundary,
    anchorClip: boundary,
    rtl: false,
    options: Positioning.resolveOptions(menuPositioner(input.keyboard === true), menuDefaults),
  })
  return { x: placed.x, y: placed.y, height, side: placed.side }
}

/** A day of a calendar page: kept ●, missed ○, open today ◌, or one that does not count or is to come. */
export type MenuGridMark = "kept" | "missed" | "open" | "off" | "future"

export interface MenuGridCell {
  /** Its day, `YYYY-MM-DD`. */
  readonly key: string
  /** The day of the month. */
  readonly text: string
  readonly mark: MenuGridMark
  readonly today: boolean
  /** The menu item id a click picks; null for a day that cannot be marked. */
  readonly choice: string | null
  /** Its words for a reader: "Dec 12: kept. Take back". */
  readonly label: string
}

/** A page of a menu drawn as a calendar: a title, a way back, and weeks of days. */
export interface MenuGrid {
  readonly title: string
  /** The item id the back button picks. */
  readonly back: string
  /** The weekday letters over the columns. */
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<MenuGridCell>>
}

export interface RowMenuOptions<Msg> {
  /** Distinguishes one opening from the next. */
  readonly key: string
  readonly x: number
  readonly y: number
  readonly label: string
  readonly items: ReadonlyArray<MenuItem>
  /** A calendar page drawn after the items (none, for a page that is only its days). */
  readonly grid?: MenuGrid | undefined
  readonly onChose: (id: string) => Msg
  readonly onDismissed: Msg
}

const itemClass = (item: MenuItem) => [
  "menu-item flex h-menu-item w-full items-center gap-3 px-4 text-left text-13 cursor-pointer outline-none",
  "data-highlighted:bg-accent-tint data-highlighted:text-accent",
  item.danger ? "menu-item-danger text-bad" : "text-strong",
  item.apart === true && "menu-item-apart mt-1 border-t border-line",
]

/** Runs of items that are choices (`checked` set) become one radio group. */
const runs = (items: ReadonlyArray<MenuItem>) =>
  items.reduce<Array<Array<MenuItem>>>((all, item) => {
    const last = all.at(-1)
    const radio = item.checked !== undefined
    if (last !== undefined && radio && last[0]!.checked !== undefined) last.push(item)
    else all.push([item])
    return all
  }, [])

export const RowMenu = <Msg>(h: Html.H<Msg>, options: RowMenuOptions<Msg>) => {
  const { x, y, label, items } = options
  // Opened from the keyboard there is no pointer: it hangs from the header's right end.
  const keyboard = x === 0 && y === 0
  const anchor = keyboard
    ? { x: (globalThis.innerWidth ?? 1024) - 16, y: 52, width: 0, height: 0 }
    : { x, y, width: 0, height: 0 }
  return Menu(h, {
    key: options.key,
    props: {
      open: true,
      items: items.map((item) => ({
        value: item.id,
        label: item.label,
        ...(item.checked === undefined ? {} : { checked: item.checked }),
      })),
      anchor,
      ...menuPositioner(keyboard),
      openMethod: keyboard ? "keyboard" : "mouse",
    },
    onEmit: {
      Picked: ({ value }) => options.onChose(value),
      RequestedClose: () => options.onDismissed,
      RequestedOpen: () => undefined,
      RequestedQuery: () => undefined,
      Highlighted: () => undefined,
      Settled: () => undefined,
    },
    view: (menu) =>
      menu.positioner(h.div.class("menu-positioner z-30")).children(
        menu
          .popup(
            h.div.class(
              "menu flex max-h-menu min-w-menu flex-col rounded-surface border border-faint bg-surface-deep text-ink shadow-float outline-none",
            ),
          )
          .attr("aria-label", label)
          .children(
            Glass(h),
            h.div.class("menu-scroll min-h-0 overflow-y-auto overscroll-contain py-1").children(
              runs(items).map((run) => {
                const draw = (item: MenuItem) => {
                  const radio = item.checked !== undefined
                  const element = h.div.key(item.id).class(...itemClass(item))
                  return (
                    item.href !== undefined
                      ? menu.linkItem({
                          element: h.a
                            .key(item.id)
                            .class(...itemClass(item))
                            .attr("href", item.href)
                            .attr("download", item.download === true ? "" : undefined)
                            .attr("target", item.download === true ? undefined : "_blank")
                            .attr(
                              "rel",
                              item.download === true ? undefined : "noopener noreferrer",
                            ),
                          value: item.id,
                        })
                      : radio
                        ? menu.radioItem({ element, value: item.id })
                        : menu.item({ element, value: item.id })
                  ).children(
                    item.icon !== undefined && Icon(h, item.icon as IconName),
                    h.span.class("menu-item-label min-w-0 flex-1 truncate-1").children(item.label),
                    radio &&
                      h.span
                        .class("menu-check size-glyph flex-none text-accent")
                        .children(item.checked === true && Icon(h, "check")),
                  )
                }
                return run[0]!.checked === undefined
                  ? draw(run[0]!)
                  : menu.radioGroup(h.div.key(`group-${run[0]!.id}`)).children(run.map(draw))
              }),
              options.grid !== undefined && Calendar(h, options.grid, options.onChose),
            ),
          ),
      ),
  })
}

const markGlyph: Record<MenuGridMark, string> = {
  kept: "●",
  missed: "○",
  open: "◌",
  off: "",
  future: "",
}

const markTone: Record<MenuGridMark, string> = {
  kept: "text-ink",
  missed: "text-muted",
  open: "text-accent",
  off: "text-faint",
  future: "text-faint",
}

/** The cell focus starts on: today when it can be marked, else the latest day that can. */
export const startCell = (grid: MenuGrid): string | null => {
  const cells = grid.rows.flat()
  const today = cells.find((cell) => cell.today && cell.choice !== null)
  return today?.key ?? cells.findLast((cell) => cell.choice !== null)?.key ?? null
}

/**
 * Where an arrow key moves in a calendar of `columns` days a row, from cell
 * `at` of `count`: a day left or right, a week up or down; null past an edge.
 */
export const stepCell = (key: string, at: number, count: number, columns: number) => {
  const to =
    key === "ArrowLeft"
      ? at - 1
      : key === "ArrowRight"
        ? at + 1
        : key === "ArrowUp"
          ? at - columns
          : key === "ArrowDown"
            ? at + columns
            : key === "Home"
              ? at - (at % columns)
              : key === "End"
                ? at - (at % columns) + columns - 1
                : null
  return to === null || to < 0 || to >= count ? null : to
}

/**
 * A calendar's keys: the arrows walk its days (Up from the first week goes
 * to the back button, Down from it into the days), Enter or Space marks the
 * one with focus. Focus starts on `startCell` once the menu has settled its own.
 * Escape and Tab are left to the menu, which closes.
 */
const CalendarKeys = Mount.makeStream(
  "MenuCalendarKeys",
  { args: { start: Schema.NullOr(Schema.String), columns: Schema.Number } },
  (node: HTMLElement, { start, columns }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const cells = () => [...node.querySelectorAll<HTMLElement>("[data-cell]")]
          const back = () => node.querySelector<HTMLElement>("[data-back]")
          const first = () =>
            cells().find((cell) => cell.dataset["cell"] === start) ??
            cells().find((cell) => cell.getAttribute("aria-disabled") !== "true") ??
            back()
          const frame = requestAnimationFrame(() => first()?.focus())
          const key = (event: KeyboardEvent) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
            const target = event.target instanceof HTMLElement ? event.target : null
            if (target === null) return
            const all = cells()
            const at = all.indexOf(target)
            let to: HTMLElement | null | undefined = null
            if (target.hasAttribute("data-back")) {
              if (event.key === "ArrowDown") to = first()
              else if (event.key === "Enter" || event.key === " ") to = target
              else return
              event.preventDefault()
              event.stopPropagation()
              if (to === target) target.click()
              else to?.focus()
              return
            }
            if (at < 0) return
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              event.stopPropagation()
              if (target.getAttribute("aria-disabled") !== "true") target.click()
              return
            }
            const next = stepCell(event.key, at, all.length, columns)
            if (next === null && event.key === "ArrowUp") to = back()
            else if (next !== null) to = all[next]
            else if (!event.key.startsWith("Arrow") && event.key !== "Home" && event.key !== "End")
              return
            event.preventDefault()
            event.stopPropagation()
            to?.focus()
          }
          node.addEventListener("keydown", key)
          return () => {
            cancelAnimationFrame(frame)
            node.removeEventListener("keydown", key)
          }
        }),
        (stop) => Effect.sync(stop),
      ),
    ),
)

/** A menu page drawn as a calendar: its title with a way back, the weekdays, and its days. */
const Calendar = <Msg>(h: Html.H<Msg>, grid: MenuGrid, onChose: (id: string) => Msg) => {
  const titleId = `menu-grid-${grid.back}`
  return h.div
    .class("menu-grid flex flex-col gap-1 px-2 pb-1")
    .onMount(CalendarKeys({ start: startCell(grid), columns: grid.columns.length }))
    .children(
      h.div
        .class("flex h-control items-center gap-1")
        .children(
          h.button
            .class(
              "menu-grid-back flex size-control flex-none cursor-pointer items-center justify-center rounded-control text-13 text-muted outline-none hover:bg-hover hover:text-strong focus-visible:bg-accent-tint focus-visible:text-accent",
            )
            .attr("type", "button")
            .attr("data-back", "")
            .attr("tabindex", "-1")
            .attr("aria-label", "Back")
            .attr("title", "Back")
            .on("click", onChose(grid.back))
            .children("‹"),
          h.span
            .class("menu-grid-title min-w-0 flex-1 truncate-1 text-12 text-muted")
            .attr("id", titleId)
            .children(grid.title),
        ),
      h.div
        .class("menu-grid-days flex flex-col gap-1")
        .attr("role", "grid")
        .attr("aria-labelledby", titleId)
        .children(
          h.div
            .class("flex")
            .attr("role", "row")
            .children(
              grid.columns.map((column, index) =>
                h.span
                  .key(String(index))
                  .class("menu-grid-cell flex-1 text-center text-11 text-muted")
                  .attr("role", "columnheader")
                  .children(column),
              ),
            ),
          grid.rows.map((row, index) =>
            h.div
              .key(`week-${index}`)
              .class("flex")
              .attr("role", "row")
              .children(
                row.map((cell) =>
                  h.span
                    .key(cell.key)
                    .class("flex flex-1 justify-center")
                    .attr("role", "gridcell")
                    .children(
                      (cell.choice === null ? h.button : h.button.on("click", onChose(cell.choice)))
                        .class(
                          "menu-grid-day flex flex-col items-center rounded-chip outline-none",
                          cell.choice === null
                            ? "cursor-default"
                            : "cursor-pointer hover:bg-hover focus-visible:bg-accent-tint",
                          cell.mark === "off" && "opacity-50",
                          cell.today
                            ? "rounded-chip border border-accent"
                            : "rounded-chip border border-transparent",
                        )
                        .attr("type", "button")
                        .attr("tabindex", "-1")
                        .attr("data-cell", cell.key)
                        .attr("data-mark", cell.mark)
                        .attr("aria-disabled", cell.choice === null ? "true" : undefined)
                        .attr("aria-current", cell.today ? "date" : undefined)
                        .attr("aria-label", cell.label)
                        .attr("title", cell.label)
                        .children(
                          h.span
                            .class(
                              "text-11",
                              cell.today
                                ? "text-accent"
                                : cell.choice === null
                                  ? "text-faint"
                                  : "text-strong",
                            )
                            .attr("aria-hidden", "true")
                            .children(cell.text),
                          h.span
                            .class("menu-grid-mark font-mono text-12", markTone[cell.mark])
                            .attr("aria-hidden", "true")
                            .children(markGlyph[cell.mark]),
                        ),
                    ),
                ),
              ),
          ),
        ),
    )
}
