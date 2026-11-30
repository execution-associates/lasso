import type { Html } from "@effect/ui/html"
import { themeJsonSchema, themeSchemaPath } from "@lasso/protocol"
import {
  contrast,
  editableRoles,
  exportTheme,
  legibleMuted,
  themeVars,
  type ThemeDef,
} from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import { Switch } from "../ui/Switch.ts"
import { SURFACE } from "../domain/character.ts"
import { activeTheme, allThemes, type AppModel, draftOf, prefsOf, themeById } from "../model.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { TextPanel } from "./TextPanel.ts"
import { Segmented } from "../ui/Segmented.ts"

// The schema as the box shows it, made once: it never changes in a session.
let schemaJson: string | undefined
const schemaText = () => (schemaJson ??= JSON.stringify(themeJsonSchema(), null, 2))

const modes = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
] as const

const textures = [
  { id: "off", label: "Off" },
  { id: "subtle", label: "Subtle" },
  { id: "full", label: "Full" },
] as const

/** A bar of the small drawing: its size is the drawing's own, so it is set inline. */
const bar = (h: Html.H<AppMessage>, hook: string, tone: string, width: string, height: string) =>
  h.span.class(hook, "block flex-none", tone).style({ width, height })

/**
 * A theme drawn small in its own colours, over its backdrop; the one on
 * screen with its texture on is a ground, so it carries the live grain.
 */
const Preview = (h: Html.H<AppMessage>, model: AppModel, theme: ThemeDef) => {
  const prefs = prefsOf(model, theme)
  const wallpaper = theme.wallpapers.find((one) => one.id === prefs.backdrop)
  const live = activeTheme(model).id === theme.id && prefs.texture !== "off"
  const scrim = `color-mix(in srgb, ${theme.ui.panelBg} ${Math.round(prefs.dim * 100)}%, transparent)`
  return h.div
    .class(
      "preview grid overflow-hidden border border-line bg-surface bg-cover bg-center text-ink",
      live && "preview-live ground",
    )
    .attr("aria-hidden", "true")
    .style({
      ...themeVars(theme),
      gridTemplateColumns: "30% 1fr",
      height: "130px",
      backgroundImage: wallpaper
        ? `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.thumb}")`
        : undefined,
    })
    .children(
      h.div
        .class("preview-rail flex flex-col gap-1 border-r border-line bg-surface-deep px-1 py-2")
        .children(
          h.span
            .class("preview-word font-display text-11 font-extrabold tracking-label text-strong")
            .children("LASSO"),
          bar(h, "preview-row preview-row-on", "bg-ink", "80%", "5px"),
          bar(h, "preview-row", "bg-input", "80%", "5px"),
          bar(h, "preview-row preview-row-asks", "bg-accent", "60%", "5px"),
          bar(h, "preview-row", "bg-input", "80%", "5px"),
        ),
      h.div
        .class("preview-main flex min-w-0 flex-col gap-1 p-2")
        .children(
          h.span
            .class(
              "preview-title overflow-hidden whitespace-nowrap font-display text-12 font-bold text-strong",
            )
            .children("Two things need you."),
          h.div
            .class("preview-card flex flex-col gap-1 border border-faint bg-surface-deep p-1")
            .children(
              bar(h, "preview-line", "bg-outline", "100%", "4px"),
              bar(h, "preview-line preview-line-short", "bg-muted/70", "60%", "4px"),
              h.span
                .class("preview-chips flex gap-1")
                .children(
                  bar(h, "preview-chip-primary", "border border-outline bg-strong", "26px", "8px"),
                  bar(h, "preview-chip", "border border-outline", "26px", "8px"),
                ),
            ),
          h.div
            .class("preview-term mt-auto flex gap-1 border border-line bg-stage p-1")
            .children(
              [
                theme.ansi.green,
                theme.ansi.yellow,
                theme.ansi.red,
                theme.ansi.blue,
                theme.ansi.magenta,
                theme.ansi.cyan,
              ].map((colour, i) =>
                h.span
                  .key(String(i))
                  .class("preview-ansi block")
                  .style({ width: "10px", height: "6px", background: colour }),
              ),
            ),
        ),
    )
}

const ratio = (h: Html.H<AppMessage>, label: string, value: number, needs: number) =>
  h.span
    .class("ratio whitespace-nowrap", value < needs && "ratio-low text-bad")
    .children(`${label} ${value.toFixed(1)}:1`)

/**
 * Settings › Appearance: System, Light or Dark and the theme for each; every
 * theme as a card drawn in its own colours; the open card's texture,
 * backdrop and dim; duplicate-and-edit and import for custom themes.
 */
export const Appearance = (h: Html.H<AppMessage>, model: AppModel) => {
  const a = model.appearance
  const themes = allThemes(model)
  const card = themeById(model, model.themeCard)
  const prefs = prefsOf(model, card)
  const editing = model.editingTheme === card.id && !card.builtIn
  const importDraft = draftOf(model, "import")
  const pick = (scheme: "light" | "dark") =>
    FormRow(
      h,
      {
        label: scheme === "light" ? "Light theme" : "Dark theme",
        for: `theme-${scheme}`,
        hook: "appearance-pick",
      },
      h.select
        .id(`theme-${scheme}`)
        .class(fieldClass("max-w-field"))
        .on("change", ({ value }) => AppMessage.PickedSchemeTheme({ scheme, id: value }))
        .children(
          themes
            .filter((theme) => theme.scheme === scheme)
            .map((theme) =>
              h.option
                .key(theme.id)
                .attr("value", theme.id)
                .selected((scheme === "light" ? a.light : a.dark) === theme.id)
                .children(theme.name),
            ),
        ),
    )
  const backdrop = (on: boolean) =>
    cx(
      "backdrop flex-none border bg-fill bg-cover bg-center text-12 text-muted cursor-pointer hover:border-outline",
      on ? "backdrop-on border-accent outline-2 outline-offset-2 outline-accent" : "border-faint",
    )
  const swatchSize = { width: "96px", height: "60px" }
  return PanelStack(
    h,
    Panel(
      h,
      {
        title: "Appearance",
        description: "System follows this device's light or dark setting. ⌘⇧L cycles.",
      },
      Form(
        h,
        FormRow(
          h,
          { label: "Mode" },
          Segmented(h, {
            label: "Appearance",
            items: modes.map((mode) => ({
              label: mode.label,
              on: a.mode === mode.id,
              message: AppMessage.PickedMode({ mode: mode.id }),
            })),
          }),
        ),
        pick("light"),
        pick("dark"),
        FormRow(
          h,
          { label: "Claude Code", hook: "claude-theme-row" },
          Segmented(h, {
            label: "Claude Code's theme",
            items: [
              {
                label: "Follow lasso",
                on: a.claude !== "launch",
                message: AppMessage.PickedClaudeTheme({ choice: "follow" }),
              },
              {
                label: "Set at launch",
                on: a.claude === "launch",
                message: AppMessage.PickedClaudeTheme({ choice: "launch" }),
              },
            ],
          }),
          Hint(
            h,
            a.claude === "launch"
              ? "Each session takes the scheme on screen as it starts: agents lasso starts, and claude typed in a terminal lasso opened. Your own Claude Code theme stays as it is everywhere else."
              : "Every Claude Code session on this machine repaints when the scheme changes, however it was started. Lasso sets your Claude Code theme to its own (~/.claude/themes/lasso.json); Set at launch puts yours back.",
          ),
        ),
      ),
    ),
    Panel(
      h,
      {
        title: "Themes",
        description:
          model.appearanceStored === "present"
            ? `Lasso's two are built in; your own are files in ${model.themesDir}, one JSON file each (Copy theme schema for their shape). A file added there shows up here.`
            : "Not saved yet: the server cannot store the appearance, so it lasts until this page reloads.",
      },
      h.div.class("theme-cards grid grid-cols-3 gap-3 @max-dialog/panel:grid-cols-2").children(
        themes.map((theme) => {
          const shown = theme.id === card.id
          const used = [
            a.light === theme.id ? "light" : "",
            a.dark === theme.id ? "dark" : "",
          ].filter((one) => one !== "")
          return h.button
            .key(theme.id)
            .class(
              "theme-card flex min-w-0 flex-col gap-2 border p-2 text-left cursor-pointer",
              // In use: the accent border. The one shown below, if another: a stronger edge.
              used.length > 0
                ? "theme-card-on border-accent"
                : shown
                  ? "border-outline"
                  : "border-faint hover:border-outline",
            )
            .attr("type", "button")
            .attr("aria-pressed", used.length > 0 ? "true" : "false")
            .attr("title", `Use ${theme.name} for ${theme.scheme}`)
            .on("click", AppMessage.SelectedThemeCard({ id: theme.id }))
            .children(
              Preview(h, model, theme),
              h.span
                .class("flex min-w-0 flex-col")
                .children(
                  h.span
                    .class("flex min-w-0 items-center gap-2")
                    .children(
                      h.span
                        .class("theme-card-name truncate-1 text-13 font-medium text-strong")
                        .children(theme.name),
                      used.length > 0 &&
                        h.span
                          .class("theme-card-use flex-none text-11 font-medium text-accent")
                          .children("In use"),
                    ),
                  h.span
                    .class("theme-card-meta text-12 text-muted")
                    .children(
                      theme.scheme === "light" ? "Light" : "Dark",
                      used.length > 0 ? ` · used for ${used.join(" and ")}` : "",
                      theme.builtIn ? " · built in" : ` · ${theme.file ?? "file"}`,
                    ),
                ),
            )
        }),
      ),
      // A file in the folder that is not a theme: named, with every problem, never dropped silently.
      model.themeProblems.length > 0 &&
        h.ul
          .class("theme-problems mt-3 flex flex-col gap-1 text-12 text-bad")
          .attr("role", "alert")
          .children(
            model.themeProblems.map((one) =>
              h.li
                .key(one.file)
                .children(
                  one.file === "" ? "" : h.span.class("font-mono").children(one.file),
                  one.file === "" ? "" : ": ",
                  one.problems.join(" "),
                ),
            ),
          ),
    ),
    Panel(
      h,
      {
        title: card.name,
        hook: "setup-section theme-detail",
        actions: [
          Button(h, { kind: "link", label: "Duplicate and edit" }).on(
            "click",
            AppMessage.DuplicatedTheme({ id: card.id }),
          ),
          !card.builtIn &&
            Button(h, { kind: "link", label: "Delete" }).on(
              "click",
              AppMessage.DeletedTheme({ id: card.id }),
            ),
        ],
      },
      Form(
        h,
        FormRow(
          h,
          { label: "Contrast" },
          h.span
            .class("contrast flex flex-wrap gap-x-4 gap-y-1 font-mono text-11 text-muted")
            .children(
              ratio(h, "Text", contrast(card.ui.text, card.ui.panelBg), 4.5),
              ratio(h, "Muted", contrast(legibleMuted(card), card.ui.panelBg), 4.5),
              ratio(h, "Accent", contrast(card.ui.accent, card.ui.panelBg), 4.5),
              ratio(h, "Text on rail", contrast(card.ui.text, card.ui.surfaceDim), 4.5),
            ),
        ),
        FormRow(
          h,
          { label: "Texture" },
          Segmented(h, {
            label: "Texture",
            items: textures.map((texture) => ({
              label: texture.label,
              on: prefs.texture === texture.id,
              message: AppMessage.PickedTexture({ id: card.id, texture: texture.id }),
            })),
          }),
          Hint(
            h,
            card.scheme === "light"
              ? "Paper grain and two dithered pools of the theme's inks, lighter on paper."
              : "A still film grain and two dithered pools of light in the theme's own colours.",
          ),
        ),
        FormRow(
          h,
          { label: "Backdrop" },
          h.div
            .class("backdrops flex flex-wrap gap-3 py-1")
            .attr("role", "radiogroup")
            .attr("aria-label", "Backdrop")
            .children(
              h.button
                .class(backdrop(prefs.backdrop === "none"), "backdrop-none")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", prefs.backdrop === "none" ? "true" : "false")
                .style(swatchSize)
                .on("click", AppMessage.PickedBackdrop({ id: card.id, backdrop: "none" }))
                .children("None"),
              card.wallpapers.map((wallpaper) =>
                h.button
                  .key(wallpaper.id)
                  .class(backdrop(prefs.backdrop === wallpaper.id))
                  .attr("type", "button")
                  .attr("role", "radio")
                  .attr("aria-checked", prefs.backdrop === wallpaper.id ? "true" : "false")
                  .attr("aria-label", wallpaper.label)
                  .attr("title", wallpaper.label)
                  .style({ ...swatchSize, backgroundImage: `url("${wallpaper.thumb}")` })
                  .on("click", AppMessage.PickedBackdrop({ id: card.id, backdrop: wallpaper.id })),
              ),
            ),
        ),
        FormRow(
          h,
          { label: "Window", hook: "whole-row" },
          Switch(h, {
            on: a.whole !== false,
            label: "Backdrop across the whole window",
            hint: "The picture runs under the sidebar, the bars and the work areas, not only at their edges. For every theme.",
            message: AppMessage.ToggledWholeBackdrop(),
          }),
        ),
        FormRow(
          h,
          { label: "Surface opacity", for: "surface", hook: "surface-row" },
          h.input
            .id("surface")
            .class(
              "dim w-label max-w-full cursor-pointer accent-accent disabled:cursor-default disabled:opacity-50",
            )
            .attr("type", "range")
            .attr("min", "0")
            .attr("max", "100")
            .attr("step", "5")
            .attr("aria-valuetext", `${Math.round((prefs.surface ?? SURFACE) * 100)}%`)
            .value(String(Math.round((prefs.surface ?? SURFACE) * 100)))
            .disabled(prefs.backdrop === "none" || a.whole === false)
            .on("input", ({ value }) =>
              AppMessage.ChangedSurface({ id: card.id, surface: Number(value) / 100 }),
            ),
          h.span
            .class("font-mono text-12 text-strong tabular")
            .children(`${Math.round((prefs.surface ?? SURFACE) * 100)}%`),
          Hint(
            h,
            "How much the sidebar, bars and panels cover the picture. Terminals show it bare.",
          ),
        ),
        FormRow(
          h,
          { label: "Dimming", for: "dim", hook: "dim-row" },
          h.input
            .id("dim")
            .class(
              "dim w-label max-w-full cursor-pointer accent-accent disabled:cursor-default disabled:opacity-50",
            )
            .attr("type", "range")
            .attr("min", "0")
            .attr("max", "95")
            .attr("step", "5")
            .attr("aria-valuetext", `${Math.round(prefs.dim * 100)}%`)
            .value(String(Math.round(prefs.dim * 100)))
            .disabled(prefs.backdrop === "none")
            .on("input", ({ value }) =>
              AppMessage.ChangedDim({ id: card.id, dim: Number(value) / 100 }),
            ),
          h.span
            .class("font-mono text-12 text-strong tabular")
            .children(`${Math.round(prefs.dim * 100)}%`),
          Hint(h, "The wash between the picture and what you read."),
        ),
      ),
      editing &&
        h.div
          .class("theme-editor flex flex-col gap-3 border border-faint bg-surface-deep p-3")
          .children(
            h.div.class("theme-editor-head flex flex-wrap items-center gap-3").children(
              h.label
                .class("field-label text-12 text-muted")
                .attr("for", "theme-name")
                .children("Name"),
              h.input
                .id("theme-name")
                .class(fieldClass("max-w-field flex-1"))
                .value(card.name)
                .on("input", ({ value }) => AppMessage.RenamedTheme({ id: card.id, name: value })),
              Button(h, { kind: "quiet", label: "Done" }).on(
                "click",
                AppMessage.ClosedThemeEditor(),
              ),
            ),
            h.div
              .class(
                "swatches grid grid-cols-3 gap-x-4 gap-y-2 @max-dialog/panel:grid-cols-2 @max-fold/panel:grid-cols-1",
              )
              .children(
                editableRoles.map((role) =>
                  h.label
                    .key(role.key)
                    .class("swatch flex min-w-0 items-center gap-3 cursor-pointer")
                    .children(
                      h.input
                        .attr("type", "color")
                        .class(
                          "swatch-input h-control w-8 flex-none cursor-pointer border border-outline bg-transparent p-0",
                        )
                        .attr("aria-label", role.label)
                        .value(card.ui[role.key] ?? "#000000")
                        .on("input", ({ value }) =>
                          AppMessage.EditedRole({ id: card.id, role: role.key, value }),
                        ),
                      h.span
                        .class("swatch-text flex min-w-0 flex-col text-13 text-ink")
                        .children(
                          h.span.class("truncate-1").children(role.label),
                          h.span
                            .class("font-mono text-12 text-muted")
                            .children(card.ui[role.key] ?? ""),
                        ),
                    ),
                ),
              ),
          ),
      !editing &&
        !card.builtIn &&
        h.div
          .class("flex")
          .children(
            Button(h, { label: "Edit a copy" }).on(
              "click",
              AppMessage.DuplicatedTheme({ id: card.id }),
            ),
          ),
      h.details
        .class("theme-json border-t border-line pt-3")
        .children(
          h.summary
            .class("cursor-pointer text-12 text-muted hover:text-strong")
            .children("Theme JSON"),
          h.textarea
            .class(areaClass("theme-json-field mt-2 font-mono text-12"))
            .attr("rows", "10")
            .attr("readonly", "")
            .attr("aria-label", `${card.name} as JSON`)
            .value(exportTheme(card, themeSchemaPath)),
        ),
      // For an agent: this theme as JSON (it names its schema), to adapt.
      h.div.class("theme-copy flex flex-wrap gap-2").children(
        Button(h, { label: "Copy theme JSON", hook: "copy-theme" })
          .attr("title", `${card.name} as JSON, with the schema it meets named in "$schema"`)
          .on("click", AppMessage.CopiedTheme({ what: "theme", id: card.id })),
      ),
    ),
    TextPanel(h, model),
    Panel(
      h,
      { title: "Import a theme" },
      Intro(h, "Paste a theme's JSON, the shape Theme JSON above shows, or pick a file."),
      // For an agent: the JSON Schema a theme meets, every field described.
      h.div.class("theme-schema flex max-w-dialog flex-col gap-2").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          Button(h, { label: "Copy theme schema", hook: "copy-theme-schema" })
            .attr("title", "The JSON Schema a lasso theme meets, to hand an agent")
            .on("click", AppMessage.CopiedTheme({ what: "schema", id: null })),
          h.span
            .class("text-12 text-muted")
            .children("Hand it to an agent to write a theme, then paste the result here."),
        ),
        h.details
          .class("theme-schema-json")
          .children(
            h.summary
              .class("cursor-pointer text-12 text-muted hover:text-strong")
              .children("Theme schema"),
            h.textarea
              .class(areaClass("mt-2 font-mono text-12"))
              .attr("rows", "10")
              .attr("readonly", "")
              .attr("aria-label", "The theme JSON Schema")
              .value(schemaText()),
          ),
      ),
      h.form
        .class("theme-import flex max-w-dialog flex-col gap-2")
        .on("submit", AppMessage.ImportedTheme(), { preventDefault: true })
        .children(
          h.textarea
            .class(areaClass("font-mono text-12"))
            .attr("rows", "5")
            .attr("aria-label", "Theme JSON to import")
            .attr(
              "placeholder",
              '{ "id": "harbor-night", "name": "Harbor Night", "scheme": "dark", "ui": { ... }, "ansi": { ... } }',
            )
            .value(importDraft)
            .on("input", ({ value }) => AppMessage.UpdatedDraft({ key: "import", value })),
          model.importProblems.length > 0 &&
            h.ul
              .class("import-problems flex list-disc flex-col gap-1 pl-4 text-13 text-bad")
              .attr("role", "alert")
              .children(
                model.importProblems.map((problem, i) => h.li.key(String(i)).children(problem)),
              ),
          h.div.class("form-actions flex flex-wrap items-center gap-2").children(
            Button(h, { kind: "primary", label: "Import", type: "submit" }).disabled(
              importDraft.trim() === "",
            ),
            h.label
              .class(
                "file-button",
                buttonClass("secondary"),
                "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent",
              )
              .children(
                "Choose a file",
                h.input
                  .attr("type", "file")
                  .attr("accept", ".json,application/json")
                  .class("visually-hidden")
                  .value("")
                  .on("change", ({ files }) =>
                    files[0] ? AppMessage.PickedThemeFile({ file: files[0] }) : undefined,
                  ),
              ),
          ),
        ),
    ),
  )
}
