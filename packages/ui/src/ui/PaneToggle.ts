import type { Html } from "@effect/ui/html"
import { ariaKeys, withKeyInBrackets } from "../domain/shortcuts.ts"
import { Button } from "./Button.ts"

/**
 * An agent's or a bot's header button for its pane: the side area put away
 * (its tabs kept, its terminals running) or shown again. Put away with tabs,
 * it carries their count, so what waits there is not forgotten.
 */
export const PaneToggle = <M>(
  h: Html.H<M>,
  options: {
    readonly shown: boolean
    readonly tabs: number
    readonly beside: boolean
    readonly message: M
  },
) => {
  const { shown, tabs } = options
  const waiting = !shown && tabs > 0
  const label = shown
    ? "Hide the pane"
    : tabs === 0
      ? "Show the pane: its Files"
      : `Show the pane, ${tabs} ${tabs === 1 ? "tab" : "tabs"}`
  return Button(h, {
    kind: waiting ? "secondary" : "icon",
    icon: options.beside ? "pane-beside" : "pane-below",
    hook: "toggle pane-toggle",
    ariaLabel: label,
    pressed: shown,
    ...(waiting ? { label: String(tabs) } : {}),
  })
    .attr("aria-keyshortcuts", ariaKeys("pane"))
    .attr("title", withKeyInBrackets(label, "pane"))
    .on("click", options.message)
}
