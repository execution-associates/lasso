import { Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Icon } from "../icons.ts"
import { Schema } from "effect"
import { Mark, type MarkKind } from "../ui.ts"
import { kickerClass } from "../ui/Kicker.ts"
import { Loading } from "../ui/Loading.ts"
import { Modal } from "../ui/Modal.ts"
import { buttonClass } from "../ui/Button.ts"
import { SwitchPill } from "../ui/Switch.ts"

export const paletteGroups = [
  "Needs you",
  "Agents",
  "Bots",
  "Terminals",
  "Done",
  "Plan",
  "Tasks",
  "Settings",
  "Actions",
] as const

/** One thing the palette can jump to or do. */
export const PaletteItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** Its second line: what it is doing, what it asks; or a short note. */
  hint: Schema.String,
  /** At the right: its project and machine, or how long. */
  meta: Schema.optionalKey(Schema.String),
  /** Its status mark, for what runs. */
  mark: Schema.optionalKey(Schema.String),
  group: Schema.Literals(paletteGroups),
})
export type PaletteItem = typeof PaletteItem.Type

/** The groups shown before anything is typed: what is live, not every setting and action. */
const browsing = new Set<string>(["Needs you", "Agents", "Bots", "Terminals", "Done"])

/**
 * What matters most, in this order, whenever it matches: asks (and whatever
 * else needs the person), agents, then bots. The other groups follow, their
 * best match first.
 */
const first: ReadonlyArray<string> = ["Needs you", "Agents", "Bots"]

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

/** Which letters of `text` a query matched, as `fuzzy` takes them: for drawing them bold. */
export const matchedAt = (query: string, text: string): ReadonlySet<number> => {
  const t = text.toLowerCase()
  const at = new Set<number>()
  let from = 0
  for (const char of query.trim().toLowerCase()) {
    if (char === " ") continue
    const found = t.indexOf(char, from)
    if (found === -1) return new Set()
    at.add(found)
    from = found + 1
  }
  return at
}

/** How many done things the Done-only search reaches: all of them, near enough. */
const doneLimit = 500

/**
 * The items a query shows. With nothing typed, everything live in its
 * groups' order and Go to Now; typed, the matches kept in their groups so
 * each group reads together: asks, agents and bots first in that order, then
 * the other groups, best first.
 * Done only, it searches what is done and nothing else, newest first untyped.
 */
export const matches = (
  items: ReadonlyArray<PaletteItem>,
  query: string,
  onlyDone = false,
  limit = onlyDone ? doneLimit : 40,
): ReadonlyArray<PaletteItem> => {
  if (onlyDone) items = items.filter((item) => item.group === "Done")
  if (query.trim() === "") {
    if (onlyDone) return items.slice(0, limit)
    return items.filter((item) => browsing.has(item.group) || item.id === "now").slice(0, limit)
  }
  const scored = items
    .map((item) => ({
      item,
      score: Math.max(
        fuzzy(query, item.label) ?? Number.NEGATIVE_INFINITY,
        (fuzzy(query, `${item.label} ${item.hint} ${item.meta ?? ""}`) ??
          Number.NEGATIVE_INFINITY) - 2,
      ),
    }))
    .filter((one) => one.score > Number.NEGATIVE_INFINITY)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, limit)
  const best = new Map<string, number>()
  for (const one of scored) if (!best.has(one.item.group)) best.set(one.item.group, one.score)
  // A group's place: its rank in `first`, else after them all, by its best match.
  const rank = (group: string) => {
    const at = first.indexOf(group)
    return at === -1 ? first.length : at
  }
  return scored
    .toSorted((a, b) =>
      a.item.group === b.item.group
        ? b.score - a.score
        : rank(a.item.group) - rank(b.item.group) ||
          (best.get(b.item.group) ?? 0) - (best.get(a.item.group) ?? 0),
    )
    .map((one) => one.item)
}

/**
 * What a query shows, and, with something typed and the palette able to
 * file a task, "New task: <typed>" as the last row.
 */
export const shownOf = (
  items: ReadonlyArray<PaletteItem>,
  query: string,
  onlyDone: boolean,
  newTask: boolean,
): ReadonlyArray<PaletteItem> => {
  const shown = matches(items, query, onlyDone)
  const typed = query.trim()
  return newTask && !onlyDone && typed !== ""
    ? [
        ...shown,
        {
          id: `newtask:${typed}`,
          label: `New task: ${typed}`,
          hint: "Files it in Plan, where the line says",
          group: "Actions",
        },
      ]
    : shown
}

/** A label with the letters the query matched in bold. */
const Highlighted = <M>(h: Html.H<M>, text: string, query: string) => {
  const at = matchedAt(query, text)
  if (at.size === 0) return text
  return [...text].map((char, index) =>
    at.has(index) ? h.b.class("font-bold text-accent").children(char) : char,
  )
}

const PaletteMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  PressedKey: { key: Schema.String },
  HoveredItem: { index: Schema.Number },
  ClickedItem: { id: Schema.String },
  ToggledDone: {},
  Cancelled: {},
})

export const PaletteEvents = UiSchema.TaggedEnum({
  Chose: { id: Schema.String },
  Dismissed: {},
})

const Field = Html.ref("Palette.field", "input")

/**
 * ⌘K, and the search button: a field over everything live (what needs you,
 * agents, bots, terminals, parked agents), every settings section and a few
 * actions, filtered as you type. The Done toggle searches only what is done.
 * The arrow keys move the highlight, Enter picks it, Escape closes.
 */
export const Palette = Html.component({
  name: "Palette",
  props: Schema.Struct({
    items: Schema.Array(PaletteItem),
    /** The fleet has not answered yet: "Nothing is running" would not be true yet. */
    loading: Schema.optionalKey(Schema.Boolean),
    /** Throne has Plan: what is typed can be filed as a new task, the last row. */
    newTask: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({ query: Schema.String, index: Schema.Number, done: Schema.Boolean }),
  message: PaletteMessage,
  events: PaletteEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ query: "", index: 0, done: false }).run(HtmlCommand.focus(Field, () => Component.noop)),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value, index: 0 }),
    PressedKey: ($, { key }) => {
      const shown = shownOf($.props.items, $.model.query, $.model.done, $.props.newTask === true)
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
        default:
          return $.model
      }
    },
    HoveredItem: ($, { index }) => $.evolve({ index }),
    ClickedItem: ($, { id }) => $.emit(PaletteEvents.Chose({ id })),
    ToggledDone: ($) =>
      $.evolve({ done: (on) => !on, index: 0 }).run(HtmlCommand.focus(Field, () => Component.noop)),
    Cancelled: ($) => $.emit(PaletteEvents.Dismissed()),
  },
  view: (h, model) => {
    const shown = shownOf(h.props.items, model.query, model.done, h.props.newTask === true)
    let group = ""
    // The ui-kit's Dialog closes it on Escape, a press outside the panel, the
    // esc button and Android's back; the field takes focus as it opens.
    return Modal(h, {
      key: "palette",
      open: true,
      onClose: PaletteMessage.Cancelled(),
      place: "top",
      popupClass: "palette palette-panel flex max-h-3/4 flex-col overflow-hidden",
      content: (dialog) => [
        h.div
          .class("palette-field flex flex-none items-center gap-3 border-b border-line px-4")
          .children(
            h.span.class("flex-none text-muted").children(Icon(h, "search")),
            dialog
              .initialFocus(h.input.ref(Field))
              .class(
                "palette-input min-w-0 flex-1 bg-transparent py-4 text-16 text-strong placeholder:text-muted focus:outline-none",
              )
              .attr("type", "search")
              .attr("role", "combobox")
              .attr("aria-label", "Search")
              .attr("aria-expanded", "true")
              .attr("aria-controls", h.id("results"))
              .attr("aria-activedescendant", shown.length > 0 ? h.id(`r${model.index}`) : undefined)
              .attr("autocomplete", "off")
              .attr("spellcheck", "false")
              .attr(
                "placeholder",
                model.done
                  ? "Search what is done…"
                  : h.props.newTask === true
                    ? "Agents, bots, Plan, tasks, settings…"
                    : "Agents, terminals, bots, settings…",
              )
              .value(model.query)
              .on("input", ({ value }) => PaletteMessage.UpdatedQuery({ value }))
              .on(
                "keydown",
                ({ key }) =>
                  key === "ArrowDown" || key === "ArrowUp" || key === "Enter"
                    ? PaletteMessage.PressedKey({ key })
                    : undefined,
                { preventDefault: true },
              ),
            h.div
              .class("palette-done flex-none")
              .attr("title", "Search only the agents and asks that are done")
              .children(
                SwitchPill(h, {
                  on: model.done,
                  label: "Done",
                  message: PaletteMessage.ToggledDone(),
                }),
              ),
            dialog
              .close(
                h.button.class(
                  "palette-esc flex-none cursor-pointer rounded-control border border-faint px-2 font-mono text-11 text-muted hover:text-strong max-md:hidden",
                ),
              )
              .attr("aria-label", "Close")
              .children("esc"),
            // A phone has no Escape key: an × in its place.
            dialog
              .close(h.button.class(buttonClass("icon"), "palette-close -mr-2 flex-none md:hidden"))
              .attr("aria-label", "Close")
              .children(Icon(h, "close")),
          ),
        h.ul
          .class("palette-list min-h-0 flex-1 overflow-y-auto pb-2")
          .id(h.id("results"))
          .attr("role", "listbox")
          .attr("aria-label", "Results")
          .children(
            shown.length === 0 &&
              h.props.loading === true &&
              model.query.trim() === "" &&
              !model.done
              ? h.li.class("palette-none px-4 py-6").children(Loading(h, "Loading the agents…"))
              : shown.length === 0
                ? h.li
                    .class("palette-none px-4 py-6 text-14 text-muted")
                    .children(
                      model.query.trim() === ""
                        ? model.done
                          ? "Nothing is done yet."
                          : "Nothing is running."
                        : model.done
                          ? `Nothing done matches “${model.query.trim()}”.`
                          : `Nothing matches “${model.query.trim()}”.`,
                    )
                : shown.flatMap((item, index) => {
                    const head =
                      item.group !== group
                        ? [
                            h.li
                              .class("palette-group px-4 pb-1 pt-4", kickerClass)
                              .attr("role", "presentation")
                              .children(item.group),
                          ]
                        : []
                    group = item.group
                    const on = index === model.index
                    return [
                      ...head,
                      h.li
                        .id(h.id(`r${index}`))
                        .class(
                          "palette-item grid min-w-0 cursor-pointer grid-row-bare items-center gap-x-3 px-4 py-2",
                          on && "palette-item-on bg-accent-tint",
                        )
                        .attr("role", "option")
                        .attr("aria-selected", on ? "true" : "false")
                        .on("pointermove", PaletteMessage.HoveredItem({ index }))
                        .on("click", PaletteMessage.ClickedItem({ id: item.id }))
                        .children(
                          item.mark !== undefined
                            ? Mark(h, item.mark as MarkKind)
                            : h.span.attr("aria-hidden", "true"),
                          h.span
                            .class("palette-label truncate-1 text-14 font-medium text-strong")
                            .children(Highlighted(h, item.label, model.query)),
                          h.span
                            .class(
                              "palette-meta max-w-trunc justify-self-end truncate-1 font-mono text-11 text-muted",
                            )
                            .children(item.meta ?? ""),
                          item.hint !== "" &&
                            h.span
                              .class(
                                "palette-hint col-start-2 col-span-2 truncate-1 text-12 text-muted",
                              )
                              .children(item.hint),
                        ),
                    ]
                  }),
          ),
      ],
    })
  },
})
