// A row's menu, for its right click or its "⋯" button: one at a time, at
// the point it was opened, drawn on the ui-kit's headless Menu. The kit owns
// what a hand-rolled one got wrong: focus starts on the first item, the
// arrow keys, Home, End and typeahead move it, Enter picks, and Escape, Tab
// or a press anywhere outside closes it, with focus back where it was.
import type { Html } from "@effect/ui/html"
import { Menu } from "@effect/ui-kit"
import { Schema } from "effect"
import { Icon, type IconName } from "../icons.ts"

/** One item of a row's menu. `danger` items are set apart. */
export const MenuItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  danger: Schema.Boolean,
  /** An icon before the label (one of icons.ts). */
  icon: Schema.optional(
    Schema.Literals([
      "sun",
      "moon",
      "system",
      "check",
      "settings",
      "threads",
      "chevron",
      "prompt",
      "beside",
      "below",
      "folder-open",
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
    ]),
  ),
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
  /** The target of a menu its right click opens in this one's place (Archive's: Delete). */
  more: Schema.optional(Schema.String),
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

export interface RowMenuOptions<Msg> {
  /** Distinguishes one opening from the next. */
  readonly key: string
  readonly x: number
  readonly y: number
  readonly label: string
  readonly items: ReadonlyArray<MenuItem>
  readonly onChose: (id: string) => Msg
  readonly onDismissed: Msg
  /** An item's right click, for an item with `more`: open that menu at the pointer. */
  readonly onMore?: (target: string, x: number, y: number) => Msg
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
      side: "bottom",
      align: keyboard ? "end" : "start",
      sideOffset: 2,
      collisionPadding: 8,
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
              "menu min-w-menu border border-faint bg-surface-deep py-1 text-ink shadow-float outline-none",
            ),
          )
          .attr("aria-label", label)
          .children(
            runs(items).map((run) => {
              const draw = (item: MenuItem) => {
                const radio = item.checked !== undefined
                const more = item.more
                const element =
                  more !== undefined && options.onMore !== undefined
                    ? h.div
                        .key(item.id)
                        .class(...itemClass(item))
                        .attr("title", "Right-click for more")
                        .on("contextmenu", ({ x, y }) => options.onMore!(more, x, y), {
                          preventDefault: true,
                        })
                    : h.div.key(item.id).class(...itemClass(item))
                return (
                  item.href !== undefined
                    ? menu.linkItem({
                        element: h.a
                          .key(item.id)
                          .class(...itemClass(item))
                          .attr("href", item.href)
                          .attr("download", item.download === true ? "" : undefined)
                          .attr("target", item.download === true ? undefined : "_blank")
                          .attr("rel", item.download === true ? undefined : "noopener noreferrer"),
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
          ),
      ),
  })
}
