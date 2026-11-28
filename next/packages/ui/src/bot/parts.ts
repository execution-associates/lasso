// The bot page's small view functions: the app's own (ui.ts), copied here
// generic over the message type so the bot's components do not depend on
// the shell's messages. Pure: `h` and data in, builders out.
import type { Html } from "@effect/ui/html"

export type MarkKind = "needs-you" | "working" | "running" | "stopped" | "starting" | "quiet"

const markWords: Record<MarkKind, string> = {
  "needs-you": "needs you",
  working: "working",
  running: "running",
  stopped: "stopped",
  starting: "starting",
  quiet: "quiet",
}

/** A status mark: a small square drawn in CSS, with its meaning as hidden text. */
export const Mark = <M>(h: Html.H<M>, kind: MarkKind) =>
  h.span
    .class("mark")
    .attr("data-kind", kind)
    .children(h.span.class("visually-hidden").children(markWords[kind]))

/** A view's header: one row. The title ellipsizes, the meta gives way first, controls sit right. */
export const Bar = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly meta: ReadonlyArray<string>
    readonly back: { readonly href: string; readonly label: string } | null
    readonly controls: ReadonlyArray<false | Html.Element<M, never, any, any, any>>
  },
) =>
  h.header
    .class("bar")
    .children(
      options.back
        ? h.a
            .class("bar-back")
            .attr("href", options.back.href)
            .attr("aria-label", options.back.label)
            .children(h.span.class("bar-back-text").children(options.back.label))
        : false,
      h.h1.class("bar-title").attr("title", options.title).children(options.title),
      options.meta.length > 0
        ? h.p
            .class("bar-meta")
            .attr("title", options.meta.join(" · "))
            .children(options.meta.join(" · "))
        : h.span.class("bar-spacer"),
      h.div.class("bar-controls").children(options.controls),
    )

/** A small segmented toggle of links, for the views of one thing. */
export const Seg = <M>(
  h: Html.H<M>,
  label: string,
  items: ReadonlyArray<{ readonly href: string; readonly label: string; readonly on: boolean }>,
) =>
  h.nav
    .class("seg")
    .attr("aria-label", label)
    .children(
      items.map((item) =>
        h.a
          .key(item.label)
          .class("seg-item", item.on && "seg-on")
          .attr("href", item.href)
          .attr("aria-current", item.on ? "page" : undefined)
          .children(item.label),
      ),
    )

/** The "⋯" button that opens a thing's menu at the button. */
export const MoreButton = <M>(
  h: Html.H<M>,
  label: string,
  open: (x: number, y: number) => M,
  extra?: string,
) =>
  h.button
    .class("icon", "more", extra)
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("aria-haspopup", "menu")
    .on("click", ({ x, y }) => open(x, y))
    .children(h.span.class("dots").attr("aria-hidden", "true"))

/** A switch: a checkbox drawn as a track, with its label and a line under it. */
export const Switch = <M>(
  h: Html.H<M>,
  options: {
    readonly on: boolean
    readonly label: string
    readonly hint: string
    readonly disabled: boolean
    readonly message: (on: boolean) => M
  },
) =>
  h.label.class("switch").children(
    h.input
      .attr("type", "checkbox")
      .attr("role", "switch")
      .class("switch-input")
      .checked(options.on)
      .disabled(options.disabled)
      .on("change", ({ checked }) => options.message(checked)),
    h.span.class("switch-track").attr("aria-hidden", "true"),
    h.span
      .class("switch-text")
      .children(
        h.span.class("switch-label").children(options.label),
        h.span.class("switch-hint").children(options.hint),
      ),
  )

/** A section that is not on the server yet: what it will hold, and that it is coming. */
export const NotYet = <M>(h: Html.H<M>, what: string) =>
  h.p.class("empty not-yet").attr("role", "note").children(`${what}: not available yet.`)
