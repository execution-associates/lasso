// A selector: a button that reads the value it holds, with an up/down
// chevron, and opens a list to pick from, with a field at its top that
// filters it as you type. The ui-kit's headless Combobox with its input in
// the popup owns the keys, the highlight, focus and closing on a press
// outside. With `custom`, what is typed can be taken as it is, such as a
// branch the list does not hold (origin/release-2).
import { Mount, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Combobox } from "@effect/ui-kit"
import { Effect, Schema, Stream } from "effect"
import { Icon } from "../icons.ts"
import { fieldClass } from "./Field.ts"
import { Glass } from "./Glass.ts"

const PickerItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  /** Quiet text after the label: a path, "current". */
  note: Schema.optionalKey(Schema.String),
})
export type PickerItem = typeof PickerItem.Type

const PickerProps = Schema.Struct({
  /** The field's name, for the trigger and the list. */
  label: Schema.String,
  /** The id the field's label points at. */
  id: Schema.String,
  value: Schema.String,
  /** What the trigger reads while nothing is picked. */
  placeholder: Schema.String,
  items: Schema.Array(PickerItem),
  /** What is typed may be taken as it is, not only an item. */
  custom: Schema.Boolean,
  disabled: Schema.Boolean,
})

const PickerMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  Typed: { query: Schema.String },
  Picked: { value: Schema.NullOr(Schema.String) },
})

export const PickerEvents = UiSchema.TaggedEnum({
  Chose: { value: Schema.String },
})

/**
 * Keeps a press on the trigger from moving focus. WebKit on a Mac (Safari,
 * the desktop app) focuses no button on a click: after the kit has opened the
 * list and put focus in its filter, the press's default focuses the nearest
 * focusable element around the trigger (a dialog's panel, or the page), and
 * that blur closes the list at once. The kit cancels the trigger's mousedown
 * only when its input is not in the popup, and a second mousedown handler on
 * the trigger would replace the kit's, so this listens on the picker's box.
 */
export const HoldFocusOnTrigger = Mount.makeStream("PickerHoldFocus", {}, (node: HTMLElement) =>
  Stream.callback<never>(
    Effect.fnUntraced(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const press = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target : null
            if (event.button === 0 && target?.closest("[data-combobox-trigger]") != null)
              event.preventDefault()
          }
          node.addEventListener("mousedown", press)
          return () => node.removeEventListener("mousedown", press)
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)

const matches = (item: PickerItem, query: string) => {
  const q = query.trim().toLowerCase()
  return q === "" || `${item.label} ${item.note ?? ""}`.toLowerCase().includes(q)
}

export const Picker = Html.component({
  name: "Picker",
  props: PickerProps,
  model: Schema.Struct({ open: Schema.Boolean, query: Schema.String }),
  message: PickerMessage,
  events: PickerEvents,
  restore: false,
}).make({
  init: () => ({ open: false, query: "" }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true, query: "" }),
    RequestedClose: ($) => $.evolve({ open: false }),
    Typed: ($, { query }) => $.evolve({ query }),
    Picked: ($, { value }) =>
      value === null
        ? $.model
        : $.evolve({ open: false, query: "" }).emit(PickerEvents.Chose({ value })),
  },
  view: (h, model) => {
    const { label, id, value, placeholder, items, custom, disabled } = h.props
    const typed = model.query.trim()
    const shown = items.filter((item) => matches(item, model.query))
    // A typed ref the list lacks is offered as itself, first.
    const extra =
      custom && typed !== "" && !items.some((item) => item.value === typed)
        ? [{ value: typed, label: typed, note: "use as typed" }]
        : []
    const listed = [...extra, ...shown]
    const current = items.find((item) => item.value === value)
    return Combobox(h, {
      props: {
        open: model.open,
        inputValue: model.query,
        value: value === "" ? null : value,
        items: listed.map((item) => ({ value: item.value, label: item.label })),
        filter: "none",
        inputInPopup: true,
        autoHighlight: true,
        disabled,
        id,
        side: "bottom",
        align: "start",
        sideOffset: 4,
        collisionPadding: 8,
      },
      onEmit: {
        RequestedOpen: () => PickerMessage.RequestedOpen(),
        RequestedClose: () => PickerMessage.RequestedClose(),
        RequestedInputValue: ({ inputValue }) => PickerMessage.Typed({ query: inputValue }),
        Picked: ({ value: picked }) =>
          PickerMessage.Picked({ value: typeof picked === "string" ? picked : null }),
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: (combobox) =>
        h.span
          .class("picker contents")
          .onMount(HoldFocusOnTrigger())
          .children(
            combobox
              .trigger(
                h.button.class(
                  fieldClass("picker-trigger flex items-center justify-between gap-2 text-left"),
                  "cursor-pointer disabled:cursor-default disabled:opacity-50",
                ),
              )
              .attr("aria-label", label)
              .children(
                h.span
                  .class(
                    "min-w-0 truncate-1",
                    current === undefined && value === "" && "text-muted",
                  )
                  .children(current?.label ?? (value === "" ? placeholder : value)),
                h.span
                  .class("picker-chevron flex flex-none flex-col text-muted")
                  .attr("aria-hidden", "true")
                  .children(
                    h.span.class("-rotate-90 scale-75").children(Icon(h, "chevron")),
                    h.span.class("-mt-2 rotate-90 scale-75").children(Icon(h, "chevron")),
                  ),
              ),
            combobox.positioner(h.div.class("picker-positioner z-30")).children(
              combobox
                .popup(
                  h.div.class(
                    "picker-popup flex w-field max-w-full flex-col overflow-hidden rounded-surface border border-faint bg-surface-deep text-ink shadow-float outline-none",
                  ),
                )
                .children(
                  Glass(h),
                  combobox
                    .input(
                      h.input.class(
                        "picker-input flex-none border-b border-line bg-transparent px-3 py-2 text-13 text-strong placeholder:text-muted focus:outline-none",
                      ),
                    )
                    .attr("aria-label", `Filter ${label.toLowerCase()}`)
                    .attr("placeholder", custom ? "Filter, or type any ref…" : "Filter…"),
                  combobox
                    .list(h.div.class("picker-list max-h-pre min-h-0 overflow-y-auto py-1"))
                    .children(
                      listed.map((item) =>
                        combobox
                          .item({
                            element: h.div
                              .key(item.value)
                              .class(
                                "picker-item flex cursor-pointer items-baseline gap-3 px-3 py-1 text-13 text-strong",
                                "data-highlighted:bg-accent-tint data-highlighted:text-accent",
                              ),
                            value: item.value,
                          })
                          .children(
                            h.span
                              .class("size-glyph flex-none self-center text-accent")
                              .children(item.value === value && Icon(h, "check")),
                            h.span.class("min-w-0 flex-1 truncate-1").children(item.label),
                            item.note !== undefined &&
                              h.span
                                .class("picker-note flex-none font-mono text-11 text-muted")
                                .children(item.note),
                          ),
                      ),
                    ),
                  listed.length === 0 &&
                    combobox
                      .empty(h.div.class("picker-empty px-3 py-2 text-13 text-muted"))
                      .children("Nothing matches."),
                ),
            ),
          ),
    }) as unknown as View.Child<typeof PickerMessage.Type, never>
  },
})
