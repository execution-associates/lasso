import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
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
    ]),
  ),
  /** Set on a group of choices: the item is a radio, with a check when it is the current one. */
  checked: Schema.optional(Schema.Boolean),
  /** Set the item apart with a rule above it, without the danger colour. */
  apart: Schema.optional(Schema.Boolean),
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

const MenuMessage = UiSchema.TaggedEnum({
  ClickedItem: { id: Schema.String },
  PressedKey: { key: Schema.String, index: Schema.Number },
  ClosedPopover: {},
  Scrolled: {},
})

export const MenuEvents = UiSchema.TaggedEnum({
  Chose: { id: Schema.String },
  Dismissed: {},
})

const MenuProps = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  label: Schema.String,
  items: Schema.Array(MenuItem),
})

/** One ref per place in the menu, so the arrow keys can move focus. */
const refs = Array.from({ length: 8 }, (_, index) => Html.ref(`Menu.item${index}`, "button"))

const focusAt = (index: number) =>
  HtmlCommand.focus(refs[index]!, () => Component.noop, { preventScroll: true })

/** Any scroll or resize: the point the menu was opened at means nothing any more. */
const scrolls: Stream.Stream<void> = Stream.callback<void>(
  Effect.fnUntraced(function* (queue) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const moved = () => Queue.offerUnsafe(queue, undefined)
        document.addEventListener("scroll", moved, { capture: true, passive: true })
        window.addEventListener("resize", moved)
        return () => {
          document.removeEventListener("scroll", moved, { capture: true })
          window.removeEventListener("resize", moved)
        }
      }),
      (stop) => Effect.sync(stop),
    )
  }),
)

/**
 * A small menu at the pointer, for a row's right click or its "⋯" button.
 * Focus starts on the first item and the arrow keys move it; Escape, a
 * click elsewhere or a scroll dismisses it. Ported from deck/TerminalMenu.ts,
 * with its items as data so agents and bots share it.
 */
export const Menu = Html.component({
  name: "Menu",
  props: MenuProps,
  model: Schema.Struct({}),
  message: MenuMessage,
  events: MenuEvents,
  restore: false,
}).make({
  init: ($) => $.set({}).run(focusAt(0)),
  update: {
    ClickedItem: ($, { id }) => $.emit(MenuEvents.Chose({ id })),
    PressedKey: ($, { key, index }) => {
      const items = $.props.items
      const count = Math.min(items.length, refs.length)
      const move = (to: number) =>
        count === 0 ? $.model : $.run(focusAt(((to % count) + count) % count))
      switch (key) {
        case "ArrowDown":
          return move(index + 1)
        case "ArrowUp":
          return move(index - 1)
        case "Home":
          return move(0)
        case "End":
          return move(count - 1)
        case "Enter":
        case " ": {
          const item = items[index]
          return item ? $.emit(MenuEvents.Chose({ id: item.id })) : $.model
        }
        case "Escape":
          return $.emit(MenuEvents.Dismissed())
        default:
          return $.model
      }
    },
    ClosedPopover: ($) => $.emit(MenuEvents.Dismissed()),
    Scrolled: ($) => $.emit(MenuEvents.Dismissed()),
  },
  subscriptions: () => [
    Subscription.make("scroll", "page", () =>
      scrolls.pipe(Stream.map(() => MenuMessage.Scrolled())),
    ),
  ],
  view: (h) => {
    const { x, y, label, items } = h.props
    return (
      h.div
        .class(
          "menu fixed m-0 min-w-menu border border-faint bg-surface-deep py-1 text-ink shadow-float",
        )
        .attr("role", "menu")
        .attr("aria-label", label)
        // Opened from the keyboard there is no pointer: it hangs from the header's right end.
        .style(
          x === 0 && y === 0
            ? { right: "16px", top: "52px", left: "auto" }
            : {
                left: `min(${x}px, calc(100vw - 13rem))`,
                top: `min(${y}px, calc(100dvh - ${items.length * 2.25 + 3}rem))`,
              },
        )
        .popover("auto", true)
        .on("toggle", ({ open }) => (open ? undefined : MenuMessage.ClosedPopover()))
        .children(
          h.div
            .class("menu-label truncate-1 max-w-menu px-4 py-2 text-12 text-muted")
            .children(label),
          items.map((item, index) => {
            const radio = item.checked !== undefined
            const button = h.button
              .class(
                "menu-item flex h-menu-item w-full items-center gap-3 px-4 text-left text-13 cursor-pointer",
                "hover:bg-accent-tint hover:text-accent focus-visible:bg-accent-tint focus-visible:text-accent focus-visible:outline-none",
                item.danger ? "menu-item-danger text-bad" : "text-strong",
                item.apart === true && "menu-item-apart mt-1 border-t border-line",
              )
              .attr("type", "button")
              .attr("role", item.checked !== undefined ? "menuitemradio" : "menuitem")
              .attr(
                "aria-checked",
                item.checked === undefined ? undefined : item.checked ? "true" : "false",
              )
              .on("click", MenuMessage.ClickedItem({ id: item.id }))
              .on(
                "keydown",
                ({ key, alt, ctrl, meta }) =>
                  key === "Tab" || alt || ctrl || meta
                    ? undefined
                    : MenuMessage.PressedKey({ key, index }),
                { preventDefault: true },
              )
              .children(
                item.icon !== undefined && Icon(h, item.icon as IconName),
                h.span.class("menu-item-label min-w-0 flex-1 truncate-1").children(item.label),
                radio &&
                  h.span
                    .class("menu-check size-glyph flex-none text-accent")
                    .children(item.checked === true && Icon(h, "check")),
              )
            const ref = refs[index]
            return ref ? button.ref(ref) : button
          }),
        )
    )
  },
})
