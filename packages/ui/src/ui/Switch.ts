// A switch: a checkbox drawn as a track (the track is in app.css, a drawn
// glyph), its label and an optional hint beside it.
import type { Html } from "@effect/ui/html"

export const Switch = <M>(
  h: Html.H<M>,
  options: {
    readonly on: boolean
    readonly label: string
    readonly message: M
    readonly hint?: string
    readonly disabled?: boolean
  },
) =>
  h.label.class("switch relative flex items-start gap-3 cursor-pointer").children(
    h.input
      .attr("type", "checkbox")
      .attr("role", "switch")
      .class("switch-input peer absolute size-control opacity-0")
      .checked(options.on)
      .disabled(options.disabled === true)
      .on("change", options.message),
    h.span.class("switch-track").attr("aria-hidden", "true"),
    h.span
      .class("flex min-w-0 flex-col")
      .children(
        h.span.class("switch-label text-13 text-strong").children(options.label),
        options.hint
          ? h.span.class("switch-hint text-12 text-muted").children(options.hint)
          : false,
      ),
  )

/** The track alone, for a switch whose label is elsewhere (a table row). */
export const SwitchBare = <M>(
  h: Html.H<M>,
  options: { readonly on: boolean; readonly label: string; readonly message: M },
) =>
  h.label
    .class("switch switch-bare relative inline-flex cursor-pointer")
    .children(
      h.input
        .attr("type", "checkbox")
        .attr("role", "switch")
        .attr("aria-label", options.label)
        .class("switch-input peer absolute size-control opacity-0")
        .checked(options.on)
        .on("change", options.message),
      h.span.class("switch-track").attr("aria-hidden", "true"),
    )

/**
 * A short label drawn inside the track, opposite the knob, for a switch
 * tucked beside a field (the palette's Done). The word swaps sides with it.
 */
export const SwitchPill = <M>(
  h: Html.H<M>,
  options: { readonly on: boolean; readonly label: string; readonly message: M },
) =>
  h.label
    .class("switch switch-pill relative inline-flex flex-none cursor-pointer")
    .children(
      h.input
        .attr("type", "checkbox")
        .attr("role", "switch")
        .attr("aria-label", options.label)
        .class("switch-input peer absolute size-full opacity-0")
        .checked(options.on)
        .on("change", options.message),
      h.span
        .class("switch-track font-sans text-11 font-medium")
        .attr("aria-hidden", "true")
        .children(options.label),
    )
