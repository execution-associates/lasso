// Small view functions every screen shares. Pure: they take `h` and data
// and return builders, so any component's view can use them.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Attention, BotState } from "./domain/fleet.ts"

/** A status mark: a small square drawn in CSS, its colour and motion from `kind`. */
export const Mark = <M>(h: Html.H<M>, kind: Attention | BotState, label?: string) =>
  h.span
    .class("mark")
    .attr("data-kind", kind)
    .attr("role", label === undefined ? undefined : "img")
    .attr("aria-label", label)
    .attr("aria-hidden", label === undefined ? "true" : undefined)

/** A mono, uppercase label: section heads, column heads, tags. */
export const Label = <M>(h: Html.H<M>, text: string) => h.span.class("label").children(text)

const words = ["Nothing", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"]

/** A count as a word, capitalised, for a title's first beat. */
export const countWord = (n: number): string => words[n] ?? String(n)

/** The view's title bar: a two-beat title in Archivo, a mono line beneath, actions at the right. */
export const ViewHead = <M>(
  h: Html.H<M>,
  options: {
    readonly title: string
    readonly meta?: ReadonlyArray<string>
    readonly back?: { readonly href: string; readonly label: string } | null
    readonly status?: View.Input<M>
    readonly actions?: View.Children<M, never>
  },
) =>
  h.header.class("view-head").children(
    options.back
      ? h.a.class("back").attr("href", options.back.href).children(options.back.label)
      : false,
    h.div.class("view-head-main").children(
      h.h1.class("view-title").children(options.title),
      options.meta && options.meta.length > 0
        ? h.p.class("view-meta").children(
            options.meta.map((part, index) =>
              h.span.class("view-meta-part").children(index === 0 ? part : [h.span.class("sep").attr("aria-hidden", "true").children("·"), part]),
            ),
          )
        : false,
      options.status ?? false,
    ),
    options.actions && options.actions.length > 0
      ? h.div.class("view-actions").children(options.actions)
      : false,
  )

/** A row of tabs as links; the current one is marked for the eye and for screen readers. */
export const Tabs = <M>(
  h: Html.H<M>,
  label: string,
  tabs: ReadonlyArray<{ readonly href: string; readonly label: string; readonly on: boolean; readonly count?: number }>,
) =>
  h.nav
    .class("tabs")
    .attr("aria-label", label)
    .children(
      tabs.map((tab) =>
        h.a
          .class("tab", tab.on && "tab-on")
          .attr("href", tab.href)
          .attr("aria-current", tab.on ? "page" : undefined)
          .children(
            tab.label,
            tab.count !== undefined && tab.count > 0
              ? h.span.class("tab-count").children(String(tab.count))
              : false,
          ),
      ),
    )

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
