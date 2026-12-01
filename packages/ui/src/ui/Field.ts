// Inputs, selects and text areas: 28px (an area grows), 2px radius, one border.
import type { Html } from "@effect/ui/html"
import { Icon } from "../icons.ts"
import { cx } from "./cx.ts"

export const fieldClass = (extra?: string) =>
  cx(
    "field h-control w-full min-w-0 rounded-input border border-input bg-fill px-2 text-13 text-strong",
    "placeholder:text-muted hover:border-input-hover focus:border-accent focus:outline-none disabled:opacity-50",
    extra,
  )

export const areaClass = (extra?: string) =>
  cx(
    "field w-full min-w-0 rounded-input border border-input bg-fill px-2 py-1 text-13 text-strong",
    "placeholder:text-muted hover:border-input-hover focus:border-accent focus:outline-none",
    extra,
  )

/**
 * A rename field's AI button, inside the field at its far right: the naming model
 * titles the thing instead. Put it beside the input in a `relative` wrapper and give
 * the input `pr-9` so typed text stays clear of it. The caller adds `.on("click", …)`.
 */
export const NameWithAi = <M>(h: Html.H<M>, of: string) =>
  h.button
    .class(
      "name-ai absolute inset-y-0 right-1 flex w-control cursor-pointer items-center justify-center text-muted hover:text-accent",
    )
    .attr("type", "button")
    .attr("aria-label", `Name ${of} with AI`)
    .attr("title", "Name with AI")
    // Focus stays in the field: a field that saves when it loses focus would close
    // before the click lands.
    .on("mousedown", () => undefined, { preventDefault: true })
    .children(Icon(h, "ai"))
