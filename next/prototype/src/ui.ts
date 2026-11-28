// Small view functions every screen shares. Pure: they take `h` and data
// and return builders, so any component's view can use them.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Attention, BotState } from "./domain/fleet.ts"
import { AppMessage } from "./messages.ts"

/** What a mark can say: an agent's attention, a bot's state, or a plain terminal. */
export type MarkKind = Attention | BotState | "terminal"

const markWords: Record<MarkKind, string> = {
  "needs-you": "needs you",
  working: "working",
  done: "done",
  error: "error",
  quiet: "quiet",
  running: "running",
  stopped: "stopped",
  starting: "starting",
  terminal: "terminal",
}

/**
 * A status mark: a small square drawn in CSS, its colour and motion from
 * `kind`, with its meaning as hidden text for a screen reader.
 */
export const Mark = <M>(h: Html.H<M>, kind: MarkKind, spoken = true) =>
  h.span
    .class("mark")
    .attr("data-kind", kind)
    .children(spoken ? h.span.class("visually-hidden").children(markWords[kind]) : false)

/** Three small squares: the "more" control, drawn rather than typed. */
export const Dots = <M>(h: Html.H<M>) => h.span.class("dots").attr("aria-hidden", "true")

const words = ["Nothing", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"]

/** A count as a word, capitalised, for a sentence's first beat. */
export const countWord = (n: number): string => words[n] ?? String(n)

/**
 * A view's header: one row, never two. The title takes its width and
 * ellipsizes; the mono meta after it gives way first; controls sit at the
 * right. On a phone the same row is the app bar, with its back link.
 */
export const Bar = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly meta?: ReadonlyArray<string>
    readonly back?: { readonly href: string; readonly label: string } | null
    readonly controls?: View.Children<M, never>
  },
) =>
  h.header.class("bar").children(
    options.back
      ? h.a
          .class("bar-back")
          .attr("href", options.back.href)
          .attr("aria-label", options.back.label)
          .children(h.span.class("bar-back-text").children(options.back.label))
      : false,
    // The meta shows only where it has room for a dozen characters; the title's tooltip always carries it.
    h.h1
      .class("bar-title")
      .attr("title", options.meta && options.meta.length > 0 ? `${options.title} · ${options.meta.join(" · ")}` : options.title)
      .children(options.title),
    options.meta && options.meta.length > 0
      ? h.p.class("bar-meta").attr("title", options.meta.join(" · ")).children(h.span.class("bar-meta-text").children(options.meta.join(" · ")))
      : h.span.class("bar-spacer"),
    options.controls && options.controls.length > 0
      ? h.div.class("bar-controls").children(options.controls)
      : false,
  )

/** A small segmented toggle of links, for the views of one thing. */
export const Seg = <M>(
  h: Html.H<M>,
  label: string,
  items: ReadonlyArray<{ readonly href: string; readonly label: string; readonly on: boolean; readonly count?: number }>,
) =>
  h.nav
    .class("seg")
    .attr("aria-label", label)
    .children(
      items.map((item) =>
        h.a
          .class("seg-item", item.on && "seg-on")
          .attr("href", item.href)
          .attr("aria-current", item.on ? "page" : undefined)
          .children(
            item.label,
            item.count !== undefined && item.count > 0 ? h.span.class("seg-count").children(String(item.count)) : false,
          ),
      ),
    )

/** The "⋯" button that opens a thing's menu at the button. */
export const MoreButton = <M>(h: Html.H<M>, label: string, open: (x: number, y: number) => M, extra?: string) =>
  h.button
    .class("icon", "more", extra)
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("aria-haspopup", "menu")
    .on("click", ({ x, y }) => open(x, y))
    .children(Dots(h))

/** A plus drawn in CSS, for "New agent". */
export const Plus = <M>(h: Html.H<M>) => h.span.class("plus").attr("aria-hidden", "true")

/**
 * The square "+" that opens the new-agent dialog, with its shortcut in a
 * tooltip. It is the same everywhere: the rail's foot, its folded strip,
 * and the app bars of Now and Agents on a phone.
 */
export const NewAgentButton = (h: Html.H<AppMessage>, extra?: string) =>
  h.button
    .class("icon new-agent", extra)
    .attr("type", "button")
    .attr("aria-label", "New agent")
    .attr("aria-keyshortcuts", "Meta+O Control+O")
    .on("click", AppMessage.OpenedCreator({ kind: "last", path: "" }))
    .children(Plus(h), h.span.class("tip tip-up").attr("aria-hidden", "true").children("New agent · ", h.kbd.children("⌘O")))

/** A switch: a checkbox drawn as a track, with its label. */
export const Switch = <M>(
  h: Html.H<M>,
  options: { readonly on: boolean; readonly label: string; readonly message: M; readonly hint?: string },
) =>
  h.label.class("switch").children(
    h.input
      .attr("type", "checkbox")
      .attr("role", "switch")
      .class("switch-input")
      .checked(options.on)
      .on("change", options.message),
    h.span.class("switch-track").attr("aria-hidden", "true"),
    h.span.class("switch-text").children(
      h.span.class("switch-label").children(options.label),
      options.hint ? h.span.class("switch-hint").children(options.hint) : false,
    ),
  )
