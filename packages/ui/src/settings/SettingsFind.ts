// The search in Settings' header: every row and field by its words
// (rows.ts), in a list under the box. Choosing one opens its row and marks the
// field for a moment.
import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { href, SettingsSection, settingsRoute } from "../routes.ts"
import { cx } from "../ui/cx.ts"
import { fieldClass } from "../ui/Field.ts"
import { findSettings, type FoundSetting, sectionLabel } from "./rows.ts"

const shownMost = 12

export const SettingsFindMessage = UiSchema.TaggedEnum({
  Edited: { value: Schema.String },
  Moved: { by: Schema.Number },
  Entered: {},
  Chose: { at: Schema.Number },
  Closed: {},
  Marked: {},
  Pressed: {},
})
const M = SettingsFindMessage

/** Where the person chose to go: the shell takes them. */
export const SettingsFindEvents = UiSchema.TaggedEnum({
  Went: { section: SettingsSection, row: Schema.String },
})

/**
 * Waits for the row to open and its panel to be read, then brings the field
 * into view and marks it. A field that is not drawn (its setting is not set up)
 * leaves the row as it is.
 */
export const MarkSetting = Command.make(
  "settings/MarkSetting",
  { args: { path: Schema.String, field: Schema.NullOr(Schema.String) } },
  ({ path, field }) =>
    Effect.promise(async () => {
      for (let tries = 0; tries < 30; tries += 1) {
        const row = document.querySelector(`[data-setting="${path}"]`)
        const named =
          row && field !== null
            ? Array.from(
                row.querySelectorAll("dt, .switch-label, .setting-more > summary, label"),
              ).find((one) => one.textContent?.trim() === field)
            : undefined
        const found = field === null ? row : named?.closest(".dl-row, .switch, summary, label")
        if (found) {
          const more = found.closest("details")
          if (more) more.open = true
          found.scrollIntoView({ block: "center" })
          found.classList.remove("setting-hit")
          // Read between the two, so the mark plays again on a field found twice.
          void (found as HTMLElement).offsetWidth
          found.classList.add("setting-hit")
          break
        }
        await new Promise((next) => setTimeout(next, 100))
      }
      return M.Marked()
    }),
)

const routeOf = ({ row }: FoundSetting) => settingsRoute(row.section, row.id)

export const SettingsFind = Html.component({
  name: "SettingsFind",
  props: Schema.Struct({}),
  model: Schema.Struct({ query: Schema.String, at: Schema.Number }),
  message: SettingsFindMessage,
  events: SettingsFindEvents,
  restore: false,
}).make({
  init: ($) => $.set({ query: "", at: 0 }),
  update: ($, message) => {
    const found = findSettings($.model.query).slice(0, shownMost)
    const choose = (at: number) => {
      const one = found[at]
      if (one === undefined) return $.model
      return $.set({ query: "", at: 0 })
        .run(MarkSetting.make({ path: `${one.row.section}/${one.row.id}`, field: one.field }))
        .emit(SettingsFindEvents.Went({ section: one.row.section, row: one.row.id }))
    }
    switch (message._tag) {
      case "Edited":
        return $.set({ query: message.value, at: 0 })
      case "Moved":
        return found.length === 0
          ? $.model
          : $.evolve({ at: (at) => (at + message.by + found.length) % found.length })
      case "Entered":
        return choose($.model.at)
      case "Chose":
        return choose(message.at)
      case "Closed":
        return $.set({ query: "", at: 0 })
      case "Marked":
      case "Pressed":
        return $.model
    }
  },
  view: (h, { query, at }) => {
    const found = findSettings(query).slice(0, shownMost)
    const list = h.id("found")
    return h.div.class("settings-find relative w-label max-md:w-auto").children(
      h.input
        .class(fieldClass())
        .attr("type", "search")
        .attr("role", "combobox")
        .attr("aria-label", "Find a setting")
        .attr("aria-expanded", query.trim() === "" ? "false" : "true")
        .attr("aria-controls", list)
        .attr("aria-activedescendant", found.length > 0 ? `${list}-${at}` : undefined)
        .attr("placeholder", "Find a setting")
        .attr("autocomplete", "off")
        .attr("spellcheck", "false")
        .value(query)
        .on("input", ({ value }) => M.Edited({ value }))
        .on("blur", M.Closed())
        .on("keydown", ({ key }) =>
          key === "ArrowDown"
            ? M.Moved({ by: 1 })
            : key === "ArrowUp"
              ? M.Moved({ by: -1 })
              : key === "Enter"
                ? M.Entered()
                : key === "Escape"
                  ? M.Closed()
                  : undefined,
        ),
      query.trim() !== "" &&
        h.div
          .id(list)
          .class(
            "settings-found absolute right-0 top-full z-20 mt-1 flex w-80 max-w-dialog flex-col overflow-y-auto rounded-surface border border-line bg-surface-raised py-1 shadow-float",
          )
          .attr("role", "listbox")
          .attr("aria-label", "Settings found")
          .children(
            found.length === 0
              ? h.p
                  .class("px-3 py-2 text-13 text-muted")
                  .attr("role", "status")
                  .children("Nothing found. Try another word, such as theme, key or bot.")
              : found.map((one, i) =>
                  h.a
                    .key(`${one.row.section}/${one.row.id}/${one.field ?? ""}`)
                    .id(`${list}-${i}`)
                    .class(
                      cx(
                        "flex min-w-0 flex-col px-3 py-2 no-underline hover:bg-hover",
                        i === at && "bg-here",
                      ),
                    )
                    .attr("role", "option")
                    .attr("aria-selected", i === at ? "true" : "false")
                    .attr("tabindex", "-1")
                    .attr("href", href(routeOf(one)))
                    // A press keeps the focus in the box: leaving it closes the list before the click.
                    .on("mousedown", M.Pressed(), { preventDefault: true })
                    .on("click", M.Chose({ at: i }), { preventDefault: true })
                    .children(
                      h.span
                        .class("truncate-1 text-13 text-strong")
                        .children(one.field ?? one.row.title),
                      h.span
                        .class("truncate-1 text-12 text-muted")
                        .children(
                          one.field === null
                            ? sectionLabel(one.row.section)
                            : `${sectionLabel(one.row.section)} › ${one.row.title}`,
                        ),
                    ),
                ),
          ),
    )
  },
})
