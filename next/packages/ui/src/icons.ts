import type { Html } from "@effect/ui/html"

/** The icons the menu and the rail draw: hand-written 16px strokes in the text colour. */
export type IconName = "sun" | "moon" | "system" | "check" | "settings"

const frame = <M>(h: Html.H<M>, name: IconName) =>
  h.svg.class("glyph", `glyph-${name}`).attrs({
    viewBox: "0 0 16 16",
    width: "16",
    height: "16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  })

export const Icon = <M>(h: Html.H<M>, name: IconName) => {
  switch (name) {
    case "sun":
      // A disc and eight rays.
      return frame(h, name).children(
        h.circle.attrs({ cx: "8", cy: "8", r: "3" }),
        h.path.attr(
          "d",
          "M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1",
        ),
      )
    case "moon":
      // A crescent: an arc of the full disc, cut back by a smaller one.
      return frame(h, name).children(
        h.path.attr("d", "M13.5 9.6A5.8 5.8 0 0 1 6.4 2.5a5.8 5.8 0 1 0 7.1 7.1Z"),
      )
    case "system":
      // A circle with its left half filled: whichever the device says.
      return frame(h, name).children(
        h.circle.attrs({ cx: "8", cy: "8", r: "5.75" }),
        h.path.attrs({ d: "M8 2.25a5.75 5.75 0 0 0 0 11.5Z", fill: "currentColor" }),
      )
    case "check":
      return frame(h, name).children(h.path.attr("d", "M3.5 8.5l3 3 6-7"))
    case "settings":
      // Three sliders.
      return frame(h, name).children(
        h.path.attr("d", "M2.5 4h11M2.5 8h11M2.5 12h11"),
        h.circle.attrs({ cx: "10.5", cy: "4", r: "1.4", fill: "var(--ink-deep)" }),
        h.circle.attrs({ cx: "5.5", cy: "8", r: "1.4", fill: "var(--ink-deep)" }),
        h.circle.attrs({ cx: "9", cy: "12", r: "1.4", fill: "var(--ink-deep)" }),
      )
  }
}

export const modeIcon = { system: "system", light: "sun", dark: "moon" } as const satisfies Record<
  string,
  IconName
>
