import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { isBot, parkable, startedByLasso, type Terminal } from "../domain/fleet.ts"

/** What a terminal's menu can do to it. */
export const MenuItem = Schema.Literals(["park", "close"])
export type MenuItem = typeof MenuItem.Type

/**
 * Where a terminal's menu is open: whose, and at which point of the
 * viewport. `n` counts openings, so a menu opened again is a new one.
 */
export const MenuAt = Schema.Struct({
  address: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  n: Schema.Number,
})
export type MenuAt = typeof MenuAt.Type

/**
 * What a terminal's menu offers: Park where Now offers it, and Close for a
 * terminal lasso started. A bot is stopped from its page, so it has none.
 */
export const menuItems = (terminal: Terminal): ReadonlyArray<MenuItem> =>
  isBot(terminal)
    ? []
    : [
        ...(parkable(terminal) ? (["park"] as const) : []),
        ...(startedByLasso(terminal) ? (["close"] as const) : []),
      ]

/** The key a menu is drawn under, so each opening is a new instance with its own focus. */
export const menuKey = (at: MenuAt): string => `menu-${at.n}`

const TerminalMenuMessage = UiSchema.TaggedEnum({
  ClickedItem: { item: MenuItem },
  PressedKey: { key: Schema.String, index: Schema.Number },
  ClosedPopover: {},
  Scrolled: {},
})

export const TerminalMenuEvents = UiSchema.TaggedEnum({
  /** The person picked an item. */
  Chose: { item: MenuItem },
  /** The menu went away with nothing picked: Escape, a click elsewhere, a scroll. */
  Dismissed: {},
})

const TerminalMenuProps = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  /** What the menu is for, as a screen reader names it. */
  label: Schema.String,
  items: Schema.Array(MenuItem),
})

const refs = {
  park: Html.ref("TerminalMenu.park", "button"),
  close: Html.ref("TerminalMenu.close", "button"),
} as const

const labels = { park: "Park", close: "Close" } as const

const focusOn = (item: MenuItem | undefined) =>
  item === undefined
    ? undefined
    : HtmlCommand.focus(refs[item], () => Component.noop, { preventScroll: true })

/**
 * Any scroll on the page, an inner box's included, or a resize: the point
 * the menu was opened at no longer means anything.
 */
const scrolls: Stream.Stream<void> = Stream.callback<void>(
  Effect.fnUntraced(function* (queue) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof document === "undefined") return () => {}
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
 * A small menu at the pointer for one terminal. Focus starts on its first
 * item and the arrow keys move it; Escape, a click elsewhere or a scroll
 * dismisses it. Its keys go no further, so Now's shortcuts stay quiet.
 */
export const TerminalMenu = Html.component({
  name: "TerminalMenu",
  props: TerminalMenuProps,
  model: Schema.Struct({}),
  message: TerminalMenuMessage,
  events: TerminalMenuEvents,
  restore: false,
}).make({
  init: ($) => {
    const focus = focusOn($.props.items[0])
    return focus ? $.set({}).run(focus) : $.set({})
  },
  update: {
    ClickedItem: ($, { item }) => $.emit(TerminalMenuEvents.Chose({ item })),
    PressedKey: ($, { key, index }) => {
      const items = $.props.items
      const count = items.length
      const move = (to: number) => {
        const focus = focusOn(items[((to % count) + count) % count])
        return focus ? $.run(focus) : $.model
      }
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
          return item ? $.emit(TerminalMenuEvents.Chose({ item })) : $.model
        }
        case "Escape":
          return $.emit(TerminalMenuEvents.Dismissed())
        default:
          return $.model
      }
    },
    ClosedPopover: ($) => $.emit(TerminalMenuEvents.Dismissed()),
    Scrolled: ($) => $.emit(TerminalMenuEvents.Dismissed()),
  },
  subscriptions: () => [
    Subscription.make("scroll", "page", () =>
      scrolls.pipe(Stream.map(() => TerminalMenuMessage.Scrolled())),
    ),
  ],
  view: (h) => {
    const { x, y, label, items } = h.props
    return (
      h.div
        .class("menu")
        .attr("role", "menu")
        .attr("aria-label", label)
        // Kept inside the window, however near its edge the pointer was.
        .style({
          left: `min(${x}px, calc(100vw - 9rem))`,
          top: `min(${y}px, calc(100dvh - 5rem))`,
        })
        .popover("auto", true)
        .on("toggle", ({ open }) => (open ? undefined : TerminalMenuMessage.ClosedPopover()))
        .children(
          items.map((item, index) =>
            h.button
              .class(item === "close" ? "menu-item menu-item-close" : "menu-item")
              .attr("type", "button")
              .attr("role", "menuitem")
              .ref(refs[item])
              .on("click", TerminalMenuMessage.ClickedItem({ item }))
              .on(
                "keydown",
                ({ key, alt, ctrl, meta }) =>
                  key === "Tab" || alt || ctrl || meta
                    ? undefined
                    : TerminalMenuMessage.PressedKey({ key, index }),
                { preventDefault: true },
              )
              .children(labels[item]),
          ),
        )
    )
  },
})
