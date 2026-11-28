import type { Html } from "@effect/ui/html"
import { attention, botOf, byProject, type Terminal, titleOf } from "../domain/fleet.ts"
import { accessRoute, AppRoute, botsRoute, machinesRoute, modelsRoute } from "../routes.ts"

/**
 * The bar across the top: Now, then every live terminal by project, then
 * the quieter screens and whether herdr-core is there. It scrolls sideways when it runs out of room.
 */
export const Strip = <M>(
  h: Html.H<M>,
  options: {
    readonly terminals: ReadonlyArray<Terminal>
    readonly focused: string | null
    /** The screen the person is on, when it is one the strip links to. */
    readonly here: "now" | "bots" | "access" | "machines" | "models" | null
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
      .class(options.here === "now" ? "chip chip-focused" : "chip")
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
            .children(h.span.class("dot"), botOf(terminal) ?? titleOf(terminal)),
        ),
      ),
    ),
    h.div.class("strip-end").children(
      h.a
        .class(options.here === "bots" ? "strip-link strip-link-here" : "strip-link")
        .attr("href", AppRoute.print(botsRoute))
        .children("Bots"),
      h.a
        .class(options.here === "access" ? "strip-link strip-link-here" : "strip-link")
        .attr("href", AppRoute.print(accessRoute))
        .children("Access"),
      h.a
        .class(options.here === "machines" ? "strip-link strip-link-here" : "strip-link")
        .attr("href", AppRoute.print(machinesRoute))
        .children("Machines"),
      h.a
        .class(options.here === "models" ? "strip-link strip-link-here" : "strip-link")
        .attr("href", AppRoute.print(modelsRoute))
        .children("Models"),
      h.span
        .class(options.connected ? "strip-core" : "strip-core strip-core-down")
        .attr("role", "status")
        .children(options.connected ? options.core : "herdr-core is not connected"),
    ),
  )
