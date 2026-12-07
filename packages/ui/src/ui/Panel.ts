// A panel: one plate, one hairline border, a header band (title, description,
// actions at the right) with a hairline under it, and a body with the same
// padding on every side (16px; 24px from 1200px). `flush` bodies (a list, a
// table) run edge to edge and their rows bring their own padding. Panels
// stack 16px apart in a PanelStack. The panel is a container named `panel`.
import type { View } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { cx } from "./cx.ts"

export interface PanelOptions<M> {
  readonly title?: View.Input<M, never>
  readonly description?: View.Input<M, never>
  readonly actions?: View.Children<M, never>
  /** An accessible name when the title is not plain text. */
  readonly label?: string
  readonly flush?: boolean
  readonly hook?: string
  readonly key?: string
}

export const PanelHead = <M>(h: Html.H<M>, options: PanelOptions<M>) =>
  h.div
    .class(
      "section-head flex min-h-bar flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-panel py-2",
    )
    .children(
      options.title !== undefined
        ? h.h2.class("section-label text-13 font-medium text-strong").children(options.title)
        : false,
      options.description !== undefined
        ? h.span.class("text-12 text-muted").children(options.description)
        : false,
      options.actions && options.actions.length > 0
        ? h.div.class("section-actions ml-auto flex items-center gap-3").children(options.actions)
        : false,
    )

export const Panel = <M>(
  h: Html.H<M>,
  options: PanelOptions<M>,
  ...body: View.Children<M, never>
) => {
  const section = h.section
    .class(
      options.hook ?? "setup-section",
      "@container/panel min-w-0 rounded-surface border border-line bg-plate shadow-lift",
    )
    .attr("data-panel", "")
    .attr(
      "aria-label",
      options.label ?? (typeof options.title === "string" ? options.title : undefined),
    )
    .children(
      options.title !== undefined || options.actions || options.description !== undefined
        ? PanelHead(h, options)
        : false,
      h.div
        .class("panel-body", options.flush ? "" : "p-panel", "flex flex-col gap-3")
        .children(body),
    )
  return options.key ? section.key(options.key) : section
}

/** Panels, one under another, 16px apart. */
export const PanelStack = <M>(h: Html.H<M>, ...panels: View.Children<M, never>) =>
  h.div.class("panel-stack flex min-w-0 flex-col gap-4").children(panels)

/** A short paragraph under a panel's head: muted, prose width. */
export const Intro = <M>(h: Html.H<M>, ...text: View.Children<M, never>) =>
  h.p.class("section-intro max-w-prose text-13 text-muted").children(text)

export const panelClass = cx("@container/panel min-w-0 rounded-surface border border-line bg-plate")
