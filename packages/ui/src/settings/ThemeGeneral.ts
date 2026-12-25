// The theme editor's General tab: how a theme sits on the page for this
// person (its grain, backdrop, the surfaces' opacity, the dimming), its
// contrast, and its JSON. These are the person's choices per theme, kept with
// the appearance, so throne's own themes have them too.
import type { Html } from "@effect/ui/html"
import { themeSchemaPath } from "@throne/protocol"
import { SURFACE } from "../domain/character.ts"
import { contrast, exportTheme, legibleMuted, type ThemeDef } from "../domain/themes.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, prefsOf } from "../model.ts"
import { cx } from "../ui/cx.ts"
import { areaClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Switch } from "../ui/Switch.ts"

const textures = [
  { id: "off", label: "Off" },
  { id: "subtle", label: "Subtle" },
  { id: "full", label: "Full" },
] as const

const ratio = (h: Html.H<AppMessage>, label: string, value: number, needs: number) =>
  h.span
    .class("ratio whitespace-nowrap", value < needs && "ratio-low text-bad")
    .children(`${label} ${value.toFixed(1)}:1`)

/** How a theme's background is drawn: its texture, backdrop and dim, and the glass and window every theme shares. */
export const backgroundRows = (h: Html.H<AppMessage>, model: AppModel, card: ThemeDef) => {
  const a = model.appearance
  const prefs = prefsOf(model, card)
  const backdrop = (on: boolean) =>
    cx(
      "backdrop flex-none rounded-control border bg-fill bg-cover bg-center text-12 text-muted cursor-pointer hover:border-outline",
      on ? "backdrop-on border-accent outline-2 outline-offset-2 outline-accent" : "border-faint",
    )
  const swatchSize = { width: "96px", height: "60px" }
  return [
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
          ? "Fine paper grain with soft shading in the theme's inks."
          : "Still film grain with soft light in the theme's colours.",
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
      { label: "Motion", hook: "motion-row" },
      Switch(h, {
        on: a.motion !== false,
        label: "Moving backdrop",
        hint: "Backdrops that have a loop move gently. Still on a phone, and where the system asks for less motion. For every theme.",
        message: AppMessage.ToggledBackdropMotion(),
      }),
    ),
    FormRow(
      h,
      { label: "Glass", hook: "glass-row" },
      Switch(h, {
        on: a.glass !== false,
        label: "Liquid glass",
        hint: "Dialogs, menus, lists, tips and notices are glass that frosts and bends the page behind them. For every theme.",
        message: AppMessage.ToggledGlass(),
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
      Hint(h, "How much the sidebar, bars and panels cover the picture. Terminals show it bare."),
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
  ]
}

export const generalTab = (h: Html.H<AppMessage>, model: AppModel, card: ThemeDef) => {
  return [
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
      ...backgroundRows(h, model, card),
    ),
    h.details
      .key("theme-json")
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
  ]
}
