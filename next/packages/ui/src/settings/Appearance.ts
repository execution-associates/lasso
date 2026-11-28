import type { Html } from "@effect/ui/html"
import {
  contrast,
  editableRoles,
  exportTheme,
  legibleMuted,
  themeVars,
  type ThemeDef,
} from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import { activeTheme, allThemes, type AppModel, draftOf, prefsOf, themeById } from "../model.ts"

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

/** A theme drawn small in its own colours, over its backdrop, with the live texture when it is the one on screen. */
const Preview = (h: Html.H<AppMessage>, model: AppModel, theme: ThemeDef) => {
  const prefs = prefsOf(model, theme)
  const wallpaper = theme.wallpapers.find((one) => one.id === prefs.backdrop)
  const live = activeTheme(model).id === theme.id && prefs.texture !== "off"
  const scrim = `color-mix(in srgb, ${theme.ui.panelBg} ${Math.round(prefs.dim * 100)}%, transparent)`
  return h.div
    .class("preview", live && "preview-live")
    .attr("aria-hidden", "true")
    .style({
      ...themeVars(theme),
      backgroundImage: wallpaper
        ? `linear-gradient(${scrim}, ${scrim}), url("${wallpaper.thumb}")`
        : undefined,
    })
    .children(
      h.div
        .class("preview-rail")
        .children(
          h.span.class("preview-word").children("LASSO"),
          h.span.class("preview-row preview-row-on"),
          h.span.class("preview-row"),
          h.span.class("preview-row preview-row-asks"),
          h.span.class("preview-row"),
        ),
      h.div
        .class("preview-main")
        .children(
          h.span.class("preview-title").children("Two things need you."),
          h.div
            .class("preview-card")
            .children(
              h.span.class("preview-line"),
              h.span.class("preview-line preview-line-short"),
              h.span
                .class("preview-chips")
                .children(h.span.class("preview-chip-primary"), h.span.class("preview-chip")),
            ),
          h.div
            .class("preview-term")
            .children(
              h.span.class("preview-ansi").style({ background: theme.ansi.green }),
              h.span.class("preview-ansi").style({ background: theme.ansi.yellow }),
              h.span.class("preview-ansi").style({ background: theme.ansi.red }),
              h.span.class("preview-ansi").style({ background: theme.ansi.blue }),
              h.span.class("preview-ansi").style({ background: theme.ansi.magenta }),
              h.span.class("preview-ansi").style({ background: theme.ansi.cyan }),
            ),
        ),
    )
}

const ratio = (h: Html.H<AppMessage>, label: string, value: number, needs: number) =>
  h.span.class("ratio", value < needs && "ratio-low").children(`${label} ${value.toFixed(1)}:1`)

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
    h.label.class("appearance-pick").children(
      h.span.class("field-label").children(scheme === "light" ? "Light theme" : "Dark theme"),
      h.select
        .class("field field-inline")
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
  return h.div.class("settings-body").children(
    h.section.class("setup-section").children(
      h.div
        .class("section-head")
        .children(
          h.h2.class("section-label").children("Appearance"),
          h.span
            .class("muted small")
            .children("System follows this device's light or dark setting. ⌘⇧L cycles."),
        ),
      h.div.class("appearance-modes").children(
        h.div
          .class("seg seg-large")
          .attr("role", "radiogroup")
          .attr("aria-label", "Appearance")
          .children(
            modes.map((mode) =>
              h.button
                .key(mode.id)
                .class("seg-item", a.mode === mode.id && "seg-on")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", a.mode === mode.id ? "true" : "false")
                .on("click", AppMessage.PickedMode({ mode: mode.id }))
                .children(mode.label),
            ),
          ),
        pick("light"),
        pick("dark"),
      ),
    ),
    h.section.class("setup-section").children(
      h.div
        .class("section-head")
        .children(
          h.h2.class("section-label").children("Themes"),
          h.span
            .class("muted small")
            .children(
              model.appearanceStored === "present"
                ? "Kept on the server, the same in every browser."
                : "Not saved yet: the server cannot store the appearance, so it lasts until this page reloads.",
            ),
        ),
      h.div.class("theme-cards").children(
        themes.map((theme) => {
          const on = theme.id === card.id
          const used = [
            a.light === theme.id ? "light" : "",
            a.dark === theme.id ? "dark" : "",
          ].filter((one) => one !== "")
          return h.button
            .key(theme.id)
            .class("theme-card", on && "theme-card-on")
            .attr("type", "button")
            .attr("aria-pressed", on ? "true" : "false")
            .on("click", AppMessage.SelectedThemeCard({ id: theme.id }))
            .children(
              Preview(h, model, theme),
              h.span.class("theme-card-name").children(theme.name),
              h.span
                .class("theme-card-meta")
                .children(
                  theme.scheme === "light" ? "Light" : "Dark",
                  used.length > 0 ? ` · used for ${used.join(" and ")}` : "",
                  theme.builtIn ? "" : " · custom",
                ),
            )
        }),
      ),
    ),
    h.section
      .class("setup-section theme-detail")
      .attr("aria-label", card.name)
      .children(
        h.div.class("section-head").children(
          h.h2.class("section-label").children(card.name),
          h.span.class("section-actions").children(
            h.button
              .class("link-button")
              .attr("type", "button")
              .on("click", AppMessage.PickedSchemeTheme({ scheme: card.scheme, id: card.id }))
              .children(`Use for ${card.scheme}`),
            h.button
              .class("link-button")
              .attr("type", "button")
              .on("click", AppMessage.DuplicatedTheme({ id: card.id }))
              .children("Duplicate and edit"),
            !card.builtIn &&
              h.button
                .class("link-button")
                .attr("type", "button")
                .on("click", AppMessage.DeletedTheme({ id: card.id }))
                .children("Delete"),
          ),
        ),
        h.div
          .class("contrast")
          .children(
            ratio(h, "Text", contrast(card.ui.text, card.ui.panelBg), 4.5),
            ratio(h, "Muted", contrast(legibleMuted(card), card.ui.panelBg), 4.5),
            ratio(h, "Accent", contrast(card.ui.accent, card.ui.panelBg), 4.5),
            ratio(h, "Text on rail", contrast(card.ui.text, card.ui.surfaceDim), 4.5),
          ),
        h.dl.class("dl").children(
          h.div.class("dl-row").children(
            h.dt.children("Texture"),
            h.dd.children(
              h.div
                .class("seg")
                .attr("role", "radiogroup")
                .attr("aria-label", "Texture")
                .children(
                  textures.map((texture) =>
                    h.button
                      .key(texture.id)
                      .class("seg-item", prefs.texture === texture.id && "seg-on")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr("aria-checked", prefs.texture === texture.id ? "true" : "false")
                      .on("click", AppMessage.PickedTexture({ id: card.id, texture: texture.id }))
                      .children(texture.label),
                  ),
                ),
              h.span
                .class("muted small texture-hint")
                .children(
                  card.scheme === "light"
                    ? "Paper grain and two dithered pools of the theme's inks, lighter on paper."
                    : "A still film grain and two dithered pools of light in the theme's own colours.",
                ),
            ),
          ),
          h.div.class("dl-row").children(
            h.dt.children("Backdrop"),
            h.dd.children(
              h.div
                .class("backdrops")
                .attr("role", "radiogroup")
                .attr("aria-label", "Backdrop")
                .children(
                  h.button
                    .class("backdrop backdrop-none", prefs.backdrop === "none" && "backdrop-on")
                    .attr("type", "button")
                    .attr("role", "radio")
                    .attr("aria-checked", prefs.backdrop === "none" ? "true" : "false")
                    .on("click", AppMessage.PickedBackdrop({ id: card.id, backdrop: "none" }))
                    .children("None"),
                  card.wallpapers.map((wallpaper) =>
                    h.button
                      .key(wallpaper.id)
                      .class("backdrop", prefs.backdrop === wallpaper.id && "backdrop-on")
                      .attr("type", "button")
                      .attr("role", "radio")
                      .attr("aria-checked", prefs.backdrop === wallpaper.id ? "true" : "false")
                      .attr("aria-label", wallpaper.label)
                      .attr("title", wallpaper.label)
                      .style({ backgroundImage: `url("${wallpaper.thumb}")` })
                      .on(
                        "click",
                        AppMessage.PickedBackdrop({ id: card.id, backdrop: wallpaper.id }),
                      ),
                  ),
                ),
            ),
          ),
          h.div.class("dl-row").children(
            h.dt.children(h.label.attr("for", "dim").children("Dimming")),
            h.dd.class("dim-row").children(
              h.input
                .id("dim")
                .class("dim")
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
              h.span.class("mono small").children(`${Math.round(prefs.dim * 100)}%`),
              h.span
                .class("muted small")
                .children("The wash between the picture and what you read."),
            ),
          ),
        ),
        editing &&
          h.div.class("theme-editor").children(
            h.div.class("theme-editor-head").children(
              h.label.class("field-label").attr("for", "theme-name").children("Name"),
              h.input
                .id("theme-name")
                .class("field")
                .value(card.name)
                .on("input", ({ value }) => AppMessage.RenamedTheme({ id: card.id, name: value })),
              h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .on("click", AppMessage.ClosedThemeEditor())
                .children("Done"),
            ),
            h.div.class("swatches").children(
              editableRoles.map((role) =>
                h.label
                  .key(role.key)
                  .class("swatch")
                  .children(
                    h.input
                      .attr("type", "color")
                      .class("swatch-input")
                      .attr("aria-label", role.label)
                      .value(card.ui[role.key] ?? "#000000")
                      .on("input", ({ value }) =>
                        AppMessage.EditedRole({ id: card.id, role: role.key, value }),
                      ),
                    h.span
                      .class("swatch-text")
                      .children(
                        h.span.children(role.label),
                        h.span.class("mono small muted").children(card.ui[role.key] ?? ""),
                      ),
                  ),
              ),
            ),
          ),
        !editing &&
          !card.builtIn &&
          h.button
            .class("button button-small")
            .attr("type", "button")
            .on("click", AppMessage.DuplicatedTheme({ id: card.id }))
            .children("Edit a copy"),
        h.details
          .class("theme-json")
          .children(
            h.summary.children("Theme JSON"),
            h.textarea
              .class("field mono theme-json-field")
              .attr("rows", "10")
              .attr("readonly", "")
              .attr("aria-label", `${card.name} as JSON`)
              .value(exportTheme(card)),
          ),
      ),
    h.section.class("setup-section").children(
      h.div.class("section-head").children(h.h2.class("section-label").children("Import a theme")),
      h.p
        .class("section-intro")
        .children("Paste a theme's JSON, the shape Theme JSON above shows, or pick a file."),
      h.form
        .class("theme-import")
        .on("submit", AppMessage.ImportedTheme(), { preventDefault: true })
        .children(
          h.textarea
            .class("field mono")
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
              .class("import-problems")
              .attr("role", "alert")
              .children(
                model.importProblems.map((problem, i) => h.li.key(String(i)).children(problem)),
              ),
          h.div.class("form-actions").children(
            h.button
              .class("button button-primary button-small")
              .attr("type", "submit")
              .disabled(importDraft.trim() === "")
              .children("Import"),
            h.label.class("button button-small file-button").children(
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
