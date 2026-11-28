import { Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Schema } from "effect"

/** One thing the palette can jump to or do. */
export const PaletteItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** A muted second part: its project, its status. */
  hint: Schema.String,
  group: Schema.Literals(["Needs you", "Agents", "Bots", "Settings", "Actions"]),
})
export type PaletteItem = typeof PaletteItem.Type

/**
 * How well `query` matches `text` as a subsequence: higher is better, and
 * null is no match. Consecutive letters and word starts score more.
 */
export const fuzzy = (query: string, text: string): number | null => {
  const q = query.trim().toLowerCase()
  if (q === "") return 0
  const t = text.toLowerCase()
  let score = 0
  let at = -1
  let run = 0
  for (const char of q) {
    if (char === " ") continue
    const found = t.indexOf(char, at + 1)
    if (found === -1) return null
    run = found === at + 1 ? run + 1 : 0
    const wordStart = found === 0 || /[\s\-/·:]/.test(t[found - 1] ?? "")
    score += 1 + run * 2 + (wordStart ? 3 : 0) - Math.min(found - at - 1, 6) * 0.2
    at = found
  }
  return score - t.length * 0.01
}

/** The items a query shows, best first, at most `limit`. */
export const matches = (
  items: ReadonlyArray<PaletteItem>,
  query: string,
  limit = 12,
): ReadonlyArray<PaletteItem> =>
  query.trim() === ""
    ? items.slice(0, limit)
    : items
        .map((item) => ({ item, score: fuzzy(query, `${item.label} ${item.hint}`) }))
        .filter((one): one is { item: PaletteItem; score: number } => one.score !== null)
        .toSorted((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((one) => one.item)

const PaletteMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  PressedKey: { key: Schema.String },
  HoveredItem: { index: Schema.Number },
  ClickedItem: { id: Schema.String },
  Cancelled: {},
})

export const PaletteEvents = UiSchema.TaggedEnum({
  Chose: { id: Schema.String },
  Dismissed: {},
})

const Field = Html.ref("Palette.field", "input")

/**
 * ⌘K: a field over every agent, bot and settings section, and a few actions.
 * The arrow keys move the highlight, Enter picks it, Escape closes.
 */
export const Palette = Html.component({
  name: "Palette",
  props: Schema.Struct({ items: Schema.Array(PaletteItem) }),
  model: Schema.Struct({ query: Schema.String, index: Schema.Number }),
  message: PaletteMessage,
  events: PaletteEvents,
  restore: false,
}).make({
  init: ($) => $.set({ query: "", index: 0 }).run(HtmlCommand.focus(Field, () => Component.noop)),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value, index: 0 }),
    PressedKey: ($, { key }) => {
      const shown = matches($.props.items, $.model.query)
      const count = shown.length
      switch (key) {
        case "ArrowDown":
          return $.evolve({ index: (i) => (count === 0 ? 0 : (i + 1) % count) })
        case "ArrowUp":
          return $.evolve({ index: (i) => (count === 0 ? 0 : (i - 1 + count) % count) })
        case "Enter": {
          const item = shown[$.model.index]
          return item ? $.emit(PaletteEvents.Chose({ id: item.id })) : $.model
        }
        case "Escape":
          return $.emit(PaletteEvents.Dismissed())
        default:
          return $.model
      }
    },
    HoveredItem: ($, { index }) => $.evolve({ index }),
    ClickedItem: ($, { id }) => $.emit(PaletteEvents.Chose({ id })),
    Cancelled: ($) => $.emit(PaletteEvents.Dismissed()),
  },
  view: (h, model) => {
    const shown = matches(h.props.items, model.query)
    let group = ""
    return h.dialog
      .class("palette")
      .attr("aria-label", "Jump to")
      .modal(true)
      .on("cancel", PaletteMessage.Cancelled())
      .children(
        h.div.class("palette-field").children(
          h.input
            .ref(Field)
            .class("palette-input")
            .attr("type", "text")
            .attr("role", "combobox")
            .attr("aria-expanded", "true")
            .attr("aria-controls", h.id("results"))
            .attr("aria-activedescendant", shown.length > 0 ? h.id(`r${model.index}`) : undefined)
            .attr("autocomplete", "off")
            .attr("spellcheck", "false")
            .attr("placeholder", "Jump to an agent, a bot, a setting…")
            .value(model.query)
            .on("input", ({ value }) => PaletteMessage.UpdatedQuery({ value }))
            .on(
              "keydown",
              ({ key }) =>
                key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === "Escape"
                  ? PaletteMessage.PressedKey({ key })
                  : undefined,
              { preventDefault: true },
            ),
          h.kbd.class("palette-esc").children("esc"),
        ),
        h.ul
          .class("palette-list")
          .id(h.id("results"))
          .attr("role", "listbox")
          .children(
            shown.length === 0
              ? h.li.class("palette-none").children("Nothing matches.")
              : shown.flatMap((item, index) => {
                  const head =
                    item.group !== group
                      ? [
                          h.li
                            .class("palette-group")
                            .attr("role", "presentation")
                            .children(item.group),
                        ]
                      : []
                  group = item.group
                  return [
                    ...head,
                    h.li
                      .id(h.id(`r${index}`))
                      .class("palette-item", index === model.index && "palette-item-on")
                      .attr("role", "option")
                      .attr("aria-selected", index === model.index ? "true" : "false")
                      .on("pointermove", PaletteMessage.HoveredItem({ index }))
                      .on("click", PaletteMessage.ClickedItem({ id: item.id }))
                      .children(
                        h.span.class("palette-label").children(item.label),
                        h.span.class("palette-hint").children(item.hint),
                      ),
                  ]
                }),
          ),
        h.div
          .class("palette-foot")
          .children(
            h.span.children(h.kbd.children("Arrows"), " move"),
            h.span.children(h.kbd.children("Enter"), " opens"),
            h.span.children(h.kbd.children("Alt J"), " next that needs you"),
          ),
      )
  },
})
