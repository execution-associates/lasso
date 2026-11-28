// A view's mode as one dropdown: a button that reads the mode it is in
// ("Terminal ⌄") and opens the others, the current one checked, on the
// ui-kit's headless Menu, which owns the keys, focus and closing on a press
// outside. An agent's Chat or Terminal; a bot's Chat, Jobs, Terminal, Setup.
import { UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Menu } from "@effect/ui-kit"
import { Schema } from "effect"
import { Icon } from "../icons.ts"
import { buttonClass } from "./Button.ts"

const ModeMenuProps = Schema.Struct({
  /** What the modes are of, for the button's name: "Show", or a bot's name. */
  label: Schema.String,
  current: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      value: Schema.String,
      label: Schema.String,
      /** Its shortcut, shown beside it. */
      keys: Schema.optionalKey(Schema.String),
    }),
  ),
})

const ModeMenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Picked: { value: Schema.String },
})

export const ModeMenuEvents = UiSchema.TaggedEnum({
  Chose: { value: Schema.String },
})

export const ModeMenu = Html.component({
  name: "ModeMenu",
  props: ModeMenuProps,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ModeMenuMessage,
  events: ModeMenuEvents,
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    Picked: ($, { value }) => $.evolve({ open: false }).emit(ModeMenuEvents.Chose({ value })),
  },
  view: (h, model) => {
    const { label, current, items } = h.props
    const shown = items.find((item) => item.value === current)
    // The kit's part types widen the view's requirements to any; it needs none.
    return Menu(h, {
      props: {
        open: model.open,
        items: items.map((item) => ({
          value: item.value,
          label: item.label,
          checked: item.value === current,
        })),
        side: "bottom",
        align: "end",
        sideOffset: 4,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => ModeMenuMessage.RequestedOpen(),
        RequestedClose: () => ModeMenuMessage.RequestedClose(),
        Picked: ({ value }) => ModeMenuMessage.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (menu) =>
        h.span.class("mode-menu contents").children(
          menu
            .trigger({
              element: h.button.class("mode-menu-trigger gap-1", buttonClass("secondary")),
            })
            .attr("aria-label", `${label}: ${shown?.label ?? current}`)
            .children(
              shown?.label ?? current,
              h.span
                .class("rotate-90 text-muted")
                .attr("aria-hidden", "true")
                .children(Icon(h, "chevron")),
            ),
          menu.positioner(h.div.class("menu-positioner z-30")).children(
            menu
              .popup(
                h.div.class(
                  "menu min-w-menu border border-faint bg-surface-deep py-1 text-ink shadow-float outline-none",
                ),
              )
              .children(
                menu.radioGroup(h.div).children(
                  items.map((item) =>
                    menu
                      .radioItem({
                        element: h.div
                          .key(item.value)
                          .class(
                            "menu-item flex h-menu-item w-full cursor-pointer items-center gap-3 px-4 text-13 text-strong outline-none",
                            "data-highlighted:bg-accent-tint data-highlighted:text-accent",
                          ),
                        value: item.value,
                      })
                      .children(
                        h.span.class("min-w-0 flex-1 truncate-1").children(item.label),
                        item.keys !== undefined &&
                          h.kbd.class("text-11 text-muted").children(item.keys),
                        h.span
                          .class("menu-check size-glyph flex-none text-accent")
                          .children(item.value === current && Icon(h, "check")),
                      ),
                  ),
                ),
              ),
          ),
        ),
    }) as unknown as View.Child<typeof ModeMenuMessage.Type, never>
  },
})
