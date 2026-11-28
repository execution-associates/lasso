import type { Html } from "@effect/ui/html"
import { attention, byProject, type Terminal, titleOf } from "../domain/fleet.ts"

/**
 * The bar across the top: Now, then every live terminal by project, then
 * whether herdr-core is there. It scrolls sideways when it runs out of room.
 */
export const Strip = <M>(
  h: Html.H<M>,
  options: {
    readonly terminals: ReadonlyArray<Terminal>
    readonly focused: string | null
    /** How many things wait in the Now queue. */
    readonly waiting: number
    readonly core: string
    readonly connected: boolean
    readonly onNow: M
    readonly onTerminal: (address: string) => M
  },
) =>
  h.nav.class("strip").children(
    h.button
      .class(options.focused === null ? "chip chip-focused" : "chip")
      .attr("data-attention", options.waiting > 0 ? "needs-you" : "quiet")
      .on("click", options.onNow)
      .children(h.span.class("dot"), options.waiting > 0 ? `Now · ${options.waiting}` : "Now"),
    byProject(options.terminals).map((project) =>
      h.div.class("strip-project").children(
        h.span.class("strip-name").children(project.name),
        project.terminals.map((terminal) =>
          h.button
            .class(terminal.address === options.focused ? "chip chip-focused" : "chip")
            .attr("data-attention", attention(terminal))
            .on("click", options.onTerminal(terminal.address))
            .children(h.span.class("dot"), titleOf(terminal)),
        ),
      ),
    ),
    h.span
      .class(options.connected ? "strip-core" : "strip-core strip-core-down")
      .attr("role", "status")
      .children(options.connected ? options.core : "herdr-core is not connected"),
  )
