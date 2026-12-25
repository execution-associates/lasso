import type { Html } from "@effect/ui/html"
import { keyLabel } from "../domain/shortcuts.ts"
import { ShortcutsRow } from "./ShortcutsRow.ts"
import { themeJsonSchema } from "@throne/protocol"
import { themeVars, type ThemeDef } from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import { activeTheme, allThemes, type AppModel, draftOf, prefsOf, themeById } from "../model.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { SwitchBare } from "../ui/Switch.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { Setting, SettingControl, SettingList, SettingPage } from "./Setting.ts"
import { TextRows } from "./TextPanel.ts"
import { ThemeEditor } from "./ThemeEditor.ts"
import { backgroundRows } from "./ThemeGeneral.ts"
import { Segmented } from "../ui/Segmented.ts"

// The schema as the box shows it, made once: it never changes in a session.
let schemaJson: string | undefined
const schemaText = () => (schemaJson ??= JSON.stringify(themeJsonSchema(), null, 2))

const modes = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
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
      "preview grid overflow-hidden rounded-surface border border-line bg-surface bg-cover bg-center text-ink",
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
            .children("THRONE"),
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
            .class(
              "preview-card flex flex-col gap-1 rounded-surface border border-faint bg-surface-deep p-1",
            )
            .children(
              bar(h, "preview-line", "bg-outline", "100%", "4px"),
              bar(h, "preview-line preview-line-short", "bg-muted/70", "60%", "4px"),
              h.span
                .class("preview-chips flex gap-1")
                .children(
                  bar(
                    h,
                    "preview-chip-primary",
                    "rounded-chip border border-outline bg-strong",
                    "26px",
                    "8px",
                  ),
                  bar(h, "preview-chip", "rounded-chip border border-outline", "26px", "8px"),
                ),
            ),
          h.div
            .class(
              "preview-term mt-auto flex gap-1 rounded-surface border border-line bg-stage p-1",
            )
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

/**
 * Settings › Appearance › Themes, on a page of its own: the theme for each
 * scheme; every theme as a card drawn in its own colours, which a click puts
 * in use and a right click (or its ⋯) edits, duplicates or deletes; new themes
 * and import. A theme being edited takes the whole page (ThemeEditor), its
 * texture, backdrop and dim in its General tab.
 */
export const Themes = (h: Html.H<AppMessage>, model: AppModel) => {
  const a = model.appearance
  const themes = allThemes(model)
  const card = themeById(model, model.themeCard)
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
  return PanelStack(
    h,
    Panel(
      h,
      {
        title: "Themes",
        actions: [
          Button(h, { label: "New theme", hook: "new-theme" }).on(
            "click",
            AppMessage.CreatedTheme(),
          ),
        ],
        description:
          model.appearanceStored === "present"
            ? `Click a theme to use it; right-click it to edit, duplicate or delete it. Throne's two are built in; your own are files in ${model.themesDir}, one JSON file each. A file added there shows up here.`
            : "Not saved yet: the server cannot store the appearance, so it lasts until this page reloads.",
      },
      Form(h, pick("light"), pick("dark")),
      h.div.class("theme-cards grid grid-cols-3 gap-3 @max-dialog/panel:grid-cols-2").children(
        themes.map((theme) => {
          const shown = theme.id === card.id
          const used = [
            a.light === theme.id ? "light" : "",
            a.dark === theme.id ? "dark" : "",
          ].filter((one) => one !== "")
          const face = h.button
            .class(
              "theme-card flex w-full min-w-0 flex-col gap-2 rounded-surface border p-2 text-left cursor-pointer",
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
            .on(
              "contextmenu",
              ({ x, y }) => AppMessage.OpenedMenu({ target: `theme:${theme.id}`, x, y }),
              {
                preventDefault: true,
              },
            )
          // The menu by touch too: its ⋯, and Edit in plain sight.
          return h.div
            .key(theme.id)
            .class("theme-card-wrap flex min-w-0 flex-col gap-1")
            .children(
              face,
              h.div.class("flex items-center justify-end gap-1").children(
                Button(h, { kind: "quiet", label: "Edit" })
                  .attr(
                    "title",
                    theme.builtIn
                      ? `${theme.name}'s backdrop and texture; duplicate it to change its colours`
                      : `Edit ${theme.name}`,
                  )
                  .on("click", AppMessage.OpenedThemeEditor({ id: theme.id })),
                Button(h, { kind: "quiet", label: "⋯" })
                  .attr("aria-label", `More for ${theme.name}`)
                  .attr("aria-haspopup", "menu")
                  .on("click", ({ x, y }) =>
                    AppMessage.OpenedMenu({ target: `theme:${theme.id}`, x, y }),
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
      { title: "Import a theme" },
      Intro(h, "Paste a theme's JSON, the shape Theme JSON above shows, or pick a file."),
      // For an agent: the JSON Schema a theme meets, every field described.
      h.div.class("theme-schema flex max-w-dialog flex-col gap-2").children(
        h.div.class("flex flex-wrap items-center gap-2").children(
          Button(h, { label: "Copy theme schema", hook: "copy-theme-schema" })
            .attr("title", "The JSON Schema a throne theme meets, to hand an agent")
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

/** The theme on the editor's bench, when one is: it takes the whole page. */
export const ThemeBench = (h: Html.H<AppMessage>, model: AppModel) => {
  const card = themeById(model, model.themeCard)
  return model.editingTheme === card.id ? ThemeEditor(h, model, card) : null
}

/** Settings › Appearance: the mode, how the theme in use is drawn, the text, and what follows it. */
export const Appearance = (h: Html.H<AppMessage>, model: AppModel, open: string | null) => {
  const a = model.appearance
  const themes = allThemes(model)
  const nameOf = (id: string) => themes.find((one) => one.id === id)?.name ?? id
  const theme = activeTheme(model)
  const prefs = prefsOf(model, theme)
  const wallpaper = theme.wallpapers.find((one) => one.id === prefs.backdrop)
  const section = "appearance"
  return SettingList(
    h,
    SettingControl(
      h,
      {
        section,
        row: "mode",
        open,
        hint:
          keyLabel("mode") === ""
            ? "System follows this device's light or dark setting."
            : `System follows this device's light or dark setting. ${keyLabel("mode")} cycles.`,
      },
      Segmented(h, {
        label: "Appearance",
        items: modes.map((mode) => ({
          label: mode.label,
          on: a.mode === mode.id,
          message: AppMessage.PickedMode({ mode: mode.id }),
        })),
      }),
    ),
    SettingPage(h, {
      section,
      row: "themes",
      summary: `${nameOf(a.light)} in light, ${nameOf(a.dark)} in dark`,
    }),
    Setting(
      h,
      {
        section,
        row: "background",
        open,
        title: "Background",
        summary: `${wallpaper?.label ?? "No backdrop"}, ${prefs.texture === "off" ? "no" : prefs.texture} texture, glass ${a.glass === false ? "off" : "on"}`,
        description: `${theme.name}, the theme on screen now. Every theme keeps its own backdrop and texture.`,
      },
      Form(h, ...backgroundRows(h, model, theme)),
    ),
    ...TextRows(h, model, open),
    ShortcutsRow(h, model, open),
    SettingControl(
      h,
      {
        section,
        row: "claude-theme",
        open,
        hook: "claude-theme-row",
        hint:
          a.claude === "launch"
            ? "Each session takes the scheme on screen as it starts: agents throne starts, and claude typed in a terminal throne opened. Your own Claude Code theme stays as it is everywhere else."
            : "Every Claude Code session on this machine repaints when the scheme changes, however it was started. Throne sets your Claude Code theme to its own (~/.claude/themes/throne.json); Set at launch puts yours back.",
      },
      Segmented(h, {
        label: "Claude Code's theme",
        items: [
          {
            label: "Follow throne",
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
    ),
    SettingControl(
      h,
      {
        section,
        row: "codex-usage",
        open,
        hook: "codex-usage-row",
        hint: "In the footer: Codex's 5-hour and weekly windows beside Claude Code's, from this machine's ChatGPT login for Codex (~/.codex). A dash while it has none.",
      },
      SwitchBare(h, {
        on: a.codexUsage === true,
        label: "Show Codex usage",
        message: AppMessage.ToggledCodexUsage(),
      }),
    ),
  )
}
