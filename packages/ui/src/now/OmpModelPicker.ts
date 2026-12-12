// The new-agent dialog's Model field for omp: a button that reads the model it
// holds and opens a dialog of its own over every model omp can run on that
// machine (`omp models --json`, GET /api/omp-models), with the roles the
// machine's omp config names (@slow) first, filtered as you type. What is
// typed can be taken as it is: omp resolves fuzzy names and custom models the
// catalog does not list.
import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import * as client from "../client.ts"
import { Icon } from "../icons.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { kickerClass } from "../ui/Kicker.ts"
import { Modal } from "../ui/Modal.ts"

const CatalogModel = Schema.Struct({
  selector: Schema.String,
  name: Schema.String,
  provider: Schema.String,
  contextWindow: Schema.Number,
})
type CatalogModel = typeof CatalogModel.Type

/** One row to pick: `value` is what the Model field takes ("" passes no --model). */
interface Row {
  readonly value: string
  readonly label: string
  readonly detail: string
  readonly group: string
}

export const OmpModelMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  UpdatedQuery: { value: Schema.String },
  PressedKey: { key: Schema.String },
  HoveredRow: { index: Schema.Number },
  ClickedRow: { value: Schema.String },
  ClickedRefresh: {},
  Loaded: {
    machine: Schema.String,
    models: Schema.Array(CatalogModel),
    error: Schema.NullOr(Schema.String),
  },
})

export const OmpModelEvents = UiSchema.TaggedEnum({
  Chose: { value: Schema.String },
})

/** Reads a machine's omp catalog ("" is this machine); `refresh` has the server read it again. */
export const LoadOmpModels = Command.make(
  "creator/LoadOmpModels",
  { args: { machine: Schema.String, refresh: Schema.Boolean } },
  ({ machine, refresh }) =>
    Effect.promise(async () => {
      const read = await client.loadOmpModels(machine, refresh)
      return OmpModelMessage.Loaded({
        machine,
        models: read.ok ? [...read.value.models] : [],
        error: read.ok ? (read.value.error ?? null) : read.reason,
      })
    }),
)

/** Brings the highlighted row into view once it is drawn. */
export const RevealOmpModelRow = Command.make(
  "creator/RevealOmpModelRow",
  { args: { index: Schema.Number } },
  ({ index }) =>
    Effect.promise(
      () =>
        new Promise<typeof Component.noop>((done) =>
          requestAnimationFrame(() => {
            document
              .querySelector(`[data-omp-model-row="${index}"]`)
              ?.scrollIntoView({ block: "nearest" })
            done(Component.noop)
          }),
        ),
    ),
)

/** "1M ctx", "200K ctx": a context window short enough for a row. */
const contextOf = (tokens: number): string =>
  tokens <= 0
    ? ""
    : tokens >= 1_000_000
      ? `${+(tokens / 1_000_000).toFixed(1)}M ctx`
      : `${Math.round(tokens / 1000)}K ctx`

/** Every row, unfiltered: default, the machine's roles, what its config names, then the catalog. */
const allRows = (
  configured: ReadonlyArray<string>,
  aliases: Readonly<Record<string, string>>,
  catalog: ReadonlyArray<CatalogModel>,
  allowDefault = true,
): ReadonlyArray<Row> => {
  const listed = new Set(catalog.map((one) => one.selector))
  return [
    ...(allowDefault
      ? [{ value: "", label: "default", detail: "omp's own default model", group: "" }]
      : []),
    ...configured
      .filter((one) => one.startsWith("@"))
      .map((one) => ({ value: one, label: one, detail: aliases[one] ?? "", group: "Roles" })),
    // What the config names and the catalog lacks (not read yet, or a custom model).
    ...configured
      .filter((one) => !one.startsWith("@") && !listed.has(one))
      .map((one) => ({ value: one, label: one, detail: "", group: "Configured" })),
    ...catalog.map((one) => ({
      value: one.selector,
      label: one.name || one.selector,
      detail: [one.selector, contextOf(one.contextWindow)].filter(Boolean).join(" · "),
      group: one.provider,
    })),
  ]
}

/**
 * The rows a query leaves: every word of it somewhere in the row, so "opus 5"
 * and "anthropic fable" both narrow. A typed selector no row holds is offered
 * as itself, last, so Enter on a query that matches something takes the match.
 */
export const ompModelRows = (
  configured: ReadonlyArray<string>,
  aliases: Readonly<Record<string, string>>,
  catalog: ReadonlyArray<CatalogModel>,
  query: string,
  allowDefault = true,
): ReadonlyArray<Row> => {
  const rows = allRows(configured, aliases, catalog, allowDefault)
  const typed = query.trim()
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return rows
  const hits = rows.filter((row) => {
    if (row.value === "") return false
    const hay = `${row.value} ${row.label} ${row.detail}`.toLowerCase()
    return words.every((word) => hay.includes(word))
  })
  return rows.some((row) => row.value === typed)
    ? hits
    : [...hits, { value: typed, label: `Use “${typed}”`, detail: "", group: "As typed" }]
}

const Filter = Html.ref("OmpModelPicker.filter", "input")

export const OmpModelPicker = Html.component({
  name: "OmpModelPicker",
  props: Schema.Struct({
    /** The id the field's label points at. */
    id: Schema.String,
    /** Whose omp: "" is this machine. */
    machine: Schema.String,
    value: Schema.String,
    /** What that machine's omp config names: its @roles, then selectors. */
    configured: Schema.Array(Schema.String),
    /** @role -> the model it resolves to. */
    aliases: Schema.Record(Schema.String, Schema.String),
    /** Whether the list offers omp's own default (a new agent's "no model"); a session's switch does not. */
    allowDefault: Schema.optionalKey(Schema.Boolean),
    /** A field in a form (default), or one quiet control in a row (a chat's session bar). */
    variant: Schema.optionalKey(Schema.Literals(["field", "quiet"])),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    query: Schema.String,
    index: Schema.Number,
    catalog: Schema.Array(CatalogModel),
    /** The machine the catalog is for; null before any read has answered. */
    loadedFor: Schema.NullOr(Schema.String),
    loading: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: OmpModelMessage,
  events: OmpModelEvents,
  restore: false,
}).make({
  // Read as the field appears: the read takes a second or more, so it is
  // usually there by the time someone opens the list.
  init: ($) =>
    $.set({
      open: false,
      query: "",
      index: 0,
      catalog: [],
      loadedFor: null,
      loading: true,
      error: null,
    }).run(LoadOmpModels.make({ machine: $.props.machine, refresh: false })),
  update: {
    Opened: ($) => {
      const rows = ompModelRows(
        $.props.configured,
        $.props.aliases,
        $.model.catalog,
        "",
        $.props.allowDefault !== false,
      )
      const index = Math.max(
        0,
        rows.findIndex((row) => row.value === $.props.value),
      )
      const opened = $.evolve({ open: true, query: "", index }).run(
        HtmlCommand.focus(Filter, () => Component.noop),
        RevealOmpModelRow.make({ index }),
      )
      // Another machine was picked since the last read.
      return $.model.loadedFor === $.props.machine || $.model.loading
        ? opened
        : $.evolve({ open: true, query: "", index: 0, loading: true, catalog: [] }).run(
            HtmlCommand.focus(Filter, () => Component.noop),
            LoadOmpModels.make({ machine: $.props.machine, refresh: false }),
          )
    },
    Closed: ($) => $.evolve({ open: false }),
    UpdatedQuery: ($, { value }) => $.evolve({ query: value, index: 0 }),
    PressedKey: ($, { key }) => {
      const rows = ompModelRows(
        $.props.configured,
        $.props.aliases,
        $.model.catalog,
        $.model.query,
        $.props.allowDefault !== false,
      )
      const last = rows.length - 1
      const to = (index: number) => {
        const at = Math.max(0, Math.min(last, index))
        return $.evolve({ index: at }).run(RevealOmpModelRow.make({ index: at }))
      }
      switch (key) {
        case "ArrowDown":
          return to($.model.index + 1)
        case "ArrowUp":
          return to($.model.index - 1)
        case "PageDown":
          return to($.model.index + 10)
        case "PageUp":
          return to($.model.index - 10)
        case "Enter": {
          const row = rows[$.model.index]
          return row
            ? $.evolve({ open: false }).emit(OmpModelEvents.Chose({ value: row.value }))
            : $.model
        }
        default:
          return $.model
      }
    },
    HoveredRow: ($, { index }) => ($.model.index === index ? $.model : $.evolve({ index })),
    ClickedRow: ($, { value }) => $.evolve({ open: false }).emit(OmpModelEvents.Chose({ value })),
    ClickedRefresh: ($) =>
      $.model.loading
        ? $.model
        : $.evolve({ loading: true }).run(
            LoadOmpModels.make({ machine: $.props.machine, refresh: true }),
          ),
    Loaded: ($, { machine, models, error }) =>
      machine !== $.props.machine
        ? // An answer for a machine since left: read the one picked now.
          $.evolve({ loading: true }).run(
            LoadOmpModels.make({ machine: $.props.machine, refresh: false }),
          )
        : $.evolve({
            // A failed refresh keeps the list it had.
            catalog: error !== null && models.length === 0 ? $.model.catalog : [...models],
            loadedFor: machine,
            loading: false,
            error,
            index: 0,
          }),
  },
  view: (h, model) => {
    const { id, machine, value, configured, aliases } = h.props
    const rows = model.open
      ? ompModelRows(
          configured,
          aliases,
          model.catalog,
          model.query,
          h.props.allowDefault !== false,
        )
      : []
    const status = model.loading
      ? "Reading omp's models…"
      : model.error !== null
        ? `Could not read omp's models: ${model.error}`
        : `${model.catalog.length} models`
    let group = ""
    return h.span.class("omp-model contents").children(
      h.button
        .id(id)
        .class(
          h.props.variant === "quiet"
            ? "omp-model-trigger flex h-6 min-w-0 max-w-full flex-1 cursor-pointer items-center justify-between gap-1 rounded-control border-0 bg-transparent px-1 text-12 text-muted hover:bg-fill hover:text-strong focus-visible:bg-fill focus-visible:text-strong focus-visible:outline-none"
            : fieldClass(
                "omp-model-trigger flex cursor-pointer items-center justify-between gap-2 text-left",
              ),
        )
        .attr("type", "button")
        .attr("aria-haspopup", "dialog")
        .attr("aria-label", `Model: ${value || "default"}`)
        .attr("title", value || "default")
        .on("click", OmpModelMessage.Opened())
        .children(
          h.span
            .class("min-w-0 truncate-1", value === "" && "text-muted")
            .children(value || "default"),
          // The Repository picker's mark: this opens a list to pick from, too.
          h.span
            .class("picker-chevron flex flex-none flex-col text-muted")
            .attr("aria-hidden", "true")
            .children(
              h.span.class("-rotate-90 scale-75").children(Icon(h, "chevron")),
              h.span.class("-mt-2 rotate-90 scale-75").children(Icon(h, "chevron")),
            ),
        ),
      Modal(h, {
        key: "omp-models",
        open: model.open,
        onClose: OmpModelMessage.Closed(),
        place: "top",
        popupClass: "omp-models flex max-h-3/4 flex-col overflow-hidden",
        content: (dialog) => [
          h.div
            .class("omp-models-head flex flex-none flex-col gap-1 px-4 pt-4")
            .children(
              dialog.title(h.h2.class("text-16 font-medium text-strong")).children("Model"),
              h.p
                .class("text-12 text-muted")
                .children(
                  `Every model omp can run on ${machine === "" ? "this machine" : machine}.`,
                ),
            ),
          h.div
            .class("omp-models-field flex flex-none items-center gap-3 border-b border-line px-4")
            .children(
              h.span.class("flex-none text-muted").children(Icon(h, "search")),
              dialog
                .initialFocus(h.input.ref(Filter))
                .class(
                  "omp-models-input min-w-0 flex-1 bg-transparent py-3 text-14 text-strong placeholder:text-muted focus:outline-none",
                )
                .attr("type", "search")
                .attr("role", "combobox")
                .attr("aria-label", "Filter models")
                .attr("aria-expanded", "true")
                .attr("aria-controls", h.id("rows"))
                .attr(
                  "aria-activedescendant",
                  rows.length > 0 ? h.id(`r${model.index}`) : undefined,
                )
                .attr("autocomplete", "off")
                .attr("autocapitalize", "off")
                .attr("spellcheck", "false")
                .attr("placeholder", "Filter models, or type any selector…")
                .value(model.query)
                .on("input", ({ value: typed }) => OmpModelMessage.UpdatedQuery({ value: typed }))
                .on(
                  "keydown",
                  ({ key }) =>
                    key === "ArrowDown" ||
                    key === "ArrowUp" ||
                    key === "PageDown" ||
                    key === "PageUp" ||
                    key === "Enter"
                      ? OmpModelMessage.PressedKey({ key })
                      : undefined,
                  { preventDefault: true },
                ),
            ),
          h.ul
            .class("omp-models-list min-h-0 flex-1 overflow-y-auto pb-2")
            .id(h.id("rows"))
            .attr("role", "listbox")
            .attr("aria-label", "Models")
            .children(
              rows.flatMap((row, index) => {
                const head =
                  row.group !== "" && row.group !== group
                    ? [
                        h.li
                          .key(`group:${row.group}`)
                          .class("omp-models-group px-4 pb-1 pt-4", kickerClass)
                          .attr("role", "presentation")
                          .children(row.group),
                      ]
                    : []
                group = row.group
                const on = index === model.index
                return [
                  ...head,
                  h.li
                    .key(`${row.group}:${row.value}`)
                    .id(h.id(`r${index}`))
                    .class(
                      "omp-models-row flex min-w-0 cursor-pointer flex-col px-4 py-2",
                      on && "omp-models-row-on bg-accent-tint",
                    )
                    .attr("role", "option")
                    .attr("aria-selected", on ? "true" : "false")
                    .attr("data-omp-model-row", String(index))
                    .on("pointermove", OmpModelMessage.HoveredRow({ index }))
                    .on("click", OmpModelMessage.ClickedRow({ value: row.value }))
                    .children(
                      h.span
                        .class("flex min-w-0 items-center gap-2")
                        .children(
                          h.span
                            .class("min-w-0 flex-1 truncate-1 text-14 font-medium text-strong")
                            .children(row.label),
                          row.value === value &&
                            h.span
                              .class("flex-none font-mono text-11 text-muted")
                              .children("current"),
                        ),
                      row.detail !== "" &&
                        h.span
                          .class("truncate-1 font-mono text-11 text-muted")
                          .children(row.detail),
                    ),
                ]
              }),
            ),
          h.div
            .class(
              "omp-models-foot flex flex-none items-center gap-3 border-t border-line px-4 py-2",
            )
            .children(
              h.span
                .class("min-w-0 flex-1 truncate-1 text-12 text-muted")
                .attr("role", "status")
                .attr("title", status)
                .children(status),
              Button(h, { kind: "quiet", label: "Refresh" })
                .attr("title", "Read omp's model list again")
                .disabled(model.loading)
                .on("click", OmpModelMessage.ClickedRefresh()),
            ),
        ],
      }),
    )
  },
})
