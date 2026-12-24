// One searchable dialog for agent models and profile slots. Only omp reads a
// machine-specific catalog. Claude Code uses the same pool as Settings › Models.
import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Provider } from "@throne/protocol"
import { Effect, Schema } from "effect"
import * as client from "../client.ts"
import { modelAliases } from "../domain/session.ts"
import { Icon } from "../icons.ts"
import { Button } from "./Button.ts"
import { fieldClass } from "./Field.ts"
import { kickerClass } from "./Kicker.ts"
import { Modal } from "./Modal.ts"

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

const Source = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("omp"),
    machine: Schema.String,
    configured: Schema.Array(Schema.String),
    aliases: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("claude"),
    scope: Schema.Literals(["local", "gateway", "claude", "sdk", "url"]),
    providers: Schema.Array(Provider),
    description: Schema.String,
    empty: Schema.String,
  }),
])
type Source = typeof Source.Type

export const ModelPickerMessage = UiSchema.TaggedEnum({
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

export const ModelPickerEvents = UiSchema.TaggedEnum({
  Chose: { value: Schema.String },
})

/** Reads a machine's omp catalog ("" is this machine); `refresh` has the server read it again. */
export const LoadOmpModels = Command.make(
  "creator/LoadOmpModels",
  { args: { machine: Schema.String, refresh: Schema.Boolean } },
  ({ machine, refresh }) =>
    Effect.promise(async () => {
      const read = await client.loadOmpModels(machine, refresh)
      return ModelPickerMessage.Loaded({
        machine,
        models: read.ok ? [...read.value.models] : [],
        error: read.ok ? (read.value.error ?? null) : read.reason,
      })
    }),
)

/** Brings the highlighted row into view once it is drawn. */
export const RevealModelRow = Command.make(
  "ui/RevealModelRow",
  { args: { id: Schema.String, index: Schema.Number } },
  ({ id, index }) =>
    Effect.promise(
      () =>
        new Promise<typeof Component.noop>((done) =>
          requestAnimationFrame(() => {
            document.getElementById(`${id}-option-${index}`)?.scrollIntoView({ block: "nearest" })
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
const ompRows = (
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

const claudeRows = (source: Extract<Source, { kind: "claude" }>): Row[] => {
  const { scope, providers, empty } = source
  const rows: Row[] = [{ value: "", label: empty, detail: "", group: "" }]
  if (scope !== "gateway") {
    const subscription = providers.find((one) => one.api === "subscription")
    for (const value of modelAliases) {
      if (scope === "sdk" && value === "fable") continue
      const model = subscription?.models.find((one) => one.id === value)
      if (model?.available === false || model?.gone) continue
      rows.push({ value, label: value, detail: "", group: "Claude Code" })
    }
  }
  if (scope === "local" || scope === "gateway") {
    for (const provider of providers) {
      if (provider.api === "subscription") continue
      for (const model of provider.models) {
        if (model.available === false || model.gone) continue
        const value = `${provider.name}/${model.id}`
        rows.push({
          value,
          label: value,
          detail: contextOf(model.contextWindow ?? 0),
          group: provider.name,
        })
      }
    }
  }
  return rows
}

/** Match every word, in any order. Enter chooses a match before a custom id. */
export const modelRows = (
  source: Source,
  catalog: ReadonlyArray<CatalogModel>,
  query: string,
  allowDefault = true,
): ReadonlyArray<Row> => {
  const rows =
    source.kind === "omp"
      ? ompRows(source.configured, source.aliases, catalog, allowDefault)
      : claudeRows(source)
  const typed = query.trim()
  if (!typed) return rows
  const words = typed.toLowerCase().split(/\s+/)
  const hits = rows.filter((row) => {
    if (!row.value) return false
    const hay = `${row.value} ${row.label} ${row.detail} ${row.group}`.toLowerCase()
    return words.every((word) => hay.includes(word))
  })
  if (source.kind === "claude") {
    if (/\s/.test(typed)) return hits
    // A disabled model must not reappear as a custom choice.
    if (
      source.providers.some((provider) =>
        provider.models.some(
          (model) =>
            (model.available === false || model.gone) &&
            (provider.api === "subscription" ? model.id : `${provider.name}/${model.id}`) === typed,
        ),
      )
    )
      return hits
  }
  return hits.some((row) => row.value === typed)
    ? hits
    : [...hits, { value: typed, label: `Use “${typed}”`, detail: "", group: "As typed" }]
}

const Filter = Html.ref("ModelPicker.filter", "input")

export const ModelPicker = Html.component({
  name: "ModelPicker",
  props: Schema.Struct({
    id: Schema.String,
    label: Schema.String,
    value: Schema.String,
    source: Source,
    allowDefault: Schema.optionalKey(Schema.Boolean),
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
  message: ModelPickerMessage,
  events: ModelPickerEvents,
  restore: false,
}).make({
  // Read as the field appears: the read takes a second or more, so it is
  // usually there by the time someone opens the list.
  init: ($) => {
    const { source } = $.props
    const start = $.set({
      open: false,
      query: "",
      index: 0,
      catalog: [],
      loadedFor: null,
      loading: source.kind === "omp",
      error: null,
    })
    return source.kind === "omp"
      ? start.run(LoadOmpModels.make({ machine: source.machine, refresh: false }))
      : start
  },
  update: {
    Opened: ($) => {
      const { source, id } = $.props
      const rows = modelRows(source, $.model.catalog, "", $.props.allowDefault)
      const index = Math.max(
        0,
        rows.findIndex((row) => row.value === $.props.value),
      )
      const opened = $.evolve({ open: true, query: "", index }).run(
        HtmlCommand.focus(Filter, () => Component.noop),
        RevealModelRow.make({ id, index }),
      )
      // Another machine was picked since the last read.
      return source.kind !== "omp" || $.model.loadedFor === source.machine || $.model.loading
        ? opened
        : $.evolve({ open: true, query: "", index: 0, loading: true, catalog: [] }).run(
            HtmlCommand.focus(Filter, () => Component.noop),
            LoadOmpModels.make({ machine: source.machine, refresh: false }),
          )
    },
    Closed: ($) => $.evolve({ open: false }),
    UpdatedQuery: ($, { value }) => $.evolve({ query: value, index: 0 }),
    PressedKey: ($, { key }) => {
      const rows = modelRows($.props.source, $.model.catalog, $.model.query, $.props.allowDefault)
      const last = rows.length - 1
      const to = (index: number) => {
        const at = Math.max(0, Math.min(last, index))
        return $.evolve({ index: at }).run(RevealModelRow.make({ id: $.props.id, index: at }))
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
            ? $.evolve({ open: false }).emit(ModelPickerEvents.Chose({ value: row.value }))
            : $.model
        }
        default:
          return $.model
      }
    },
    HoveredRow: ($, { index }) => ($.model.index === index ? $.model : $.evolve({ index })),
    ClickedRow: ($, { value }) =>
      $.evolve({ open: false }).emit(ModelPickerEvents.Chose({ value })),
    ClickedRefresh: ($) =>
      $.model.loading || $.props.source.kind !== "omp"
        ? $.model
        : $.evolve({ loading: true }).run(
            LoadOmpModels.make({ machine: $.props.source.machine, refresh: true }),
          ),
    Loaded: ($, { machine, models, error }) => {
      const { source } = $.props
      if (source.kind !== "omp") return $.model
      return machine !== source.machine
        ? // An answer for a machine since left: read the one picked now.
          $.evolve({ loading: true }).run(
            LoadOmpModels.make({ machine: source.machine, refresh: false }),
          )
        : $.evolve({
            // A failed refresh keeps the list it had.
            catalog: error !== null && models.length === 0 ? $.model.catalog : [...models],
            loadedFor: machine,
            loading: false,
            error,
            index: 0,
          })
    },
  },
  view: (h, model) => {
    const { id, label, value, source } = h.props
    const current = value || (source.kind === "omp" ? "default" : source.empty)
    const rows = model.open
      ? modelRows(source, model.catalog, model.query, h.props.allowDefault)
      : []
    const status =
      source.kind === "claude"
        ? rows.length === 0
          ? "No matching models. Try fewer words."
          : "↑ ↓ to navigate · Enter to select"
        : model.loading
          ? "Reading omp's models…"
          : model.error !== null
            ? `Could not read omp's models: ${model.error}`
            : `${model.catalog.length} models`
    let group = ""
    return h.span.class("model-picker contents").children(
      h.button
        .id(id)
        .class(
          h.props.variant === "quiet"
            ? "model-trigger flex h-6 min-w-0 max-w-full flex-1 items-center justify-between gap-1 rounded-control border-0 bg-transparent px-1 text-12 text-muted hover:bg-fill hover:text-strong focus-visible:bg-fill focus-visible:text-strong focus-visible:outline-none"
            : fieldClass("model-trigger flex items-center justify-between gap-2 text-left"),
          "cursor-pointer",
        )
        .attr("type", "button")
        .attr("aria-haspopup", "dialog")
        .attr("aria-label", `${label}: ${current}`)
        .attr("title", current)
        .on("click", ModelPickerMessage.Opened())
        .children(
          h.span.class("min-w-0 truncate-1", value === "" && "text-muted").children(current),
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
        key: "models",
        open: model.open,
        onClose: ModelPickerMessage.Closed(),
        place: "top",
        popupClass: "model-dialog flex max-h-3/4 flex-col overflow-hidden",
        content: (dialog) => [
          h.div
            .class("flex flex-none flex-col gap-1 px-4 pt-4")
            .children(
              dialog.title(h.h2.class("text-16 font-medium text-strong")).children(label),
              h.p
                .class("text-12 text-muted")
                .children(
                  source.kind === "omp"
                    ? `Every model omp can run on ${source.machine || "this machine"}.`
                    : source.description,
                ),
            ),
          h.div.class("flex flex-none items-center gap-3 border-b border-line px-4").children(
            h.span.class("flex-none text-muted").children(Icon(h, "search")),
            dialog
              .initialFocus(h.input.ref(Filter))
              .class(
                "min-w-0 flex-1 bg-transparent py-3 text-14 text-strong placeholder:text-muted focus:outline-none",
              )
              .attr("type", "search")
              .attr("role", "combobox")
              .attr("aria-label", "Filter models")
              .attr("aria-expanded", "true")
              .attr("aria-controls", h.id("rows"))
              .attr(
                "aria-activedescendant",
                rows[model.index] ? `${id}-option-${model.index}` : undefined,
              )
              .attr("autocomplete", "off")
              .attr("autocapitalize", "off")
              .attr("spellcheck", "false")
              .attr("placeholder", "Filter models or enter a model ID…")
              .value(model.query)
              .on("input", ({ value: typed }) => ModelPickerMessage.UpdatedQuery({ value: typed }))
              .on(
                "keydown",
                ({ key }) =>
                  key === "ArrowDown" ||
                  key === "ArrowUp" ||
                  key === "PageDown" ||
                  key === "PageUp" ||
                  key === "Enter"
                    ? ModelPickerMessage.PressedKey({ key })
                    : undefined,
                { preventDefault: true },
              ),
          ),
          h.ul
            .class("min-h-0 flex-1 overflow-y-auto pb-2")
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
                          .class("px-4 pb-1 pt-4", kickerClass)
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
                    .id(`${id}-option-${index}`)
                    .class("flex min-w-0 cursor-pointer flex-col px-4 py-2", on && "bg-accent-tint")
                    .attr("role", "option")
                    .attr("aria-selected", on ? "true" : "false")
                    .on("pointermove", ModelPickerMessage.HoveredRow({ index }))
                    .on("click", ModelPickerMessage.ClickedRow({ value: row.value }))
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
            .class("flex flex-none items-center gap-3 border-t border-line px-4 py-2")
            .children(
              h.span
                .class("min-w-0 flex-1 truncate-1 text-12 text-muted")
                .attr("role", "status")
                .attr("title", status)
                .children(status),
              source.kind === "omp" &&
                Button(h, { kind: "quiet", label: "Refresh" })
                  .attr("title", "Read omp's model list again")
                  .disabled(model.loading)
                  .on("click", ModelPickerMessage.ClickedRefresh()),
            ),
        ],
      }),
    )
  },
})
