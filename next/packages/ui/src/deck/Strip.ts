import type { Html } from "@effect/ui/html"
import { attention, botOf, byProject, type Terminal, titleOf } from "../domain/fleet.ts"
import { menuItems } from "./TerminalMenu.ts"
import { accessRoute, AppRoute, botsRoute, machinesRoute, modelsRoute } from "../routes.ts"

/**
 * The bar across the top: Now, then every live terminal by project, then
 * the quieter screens, and a word when herdr-core is not there or something
 * the strip did went wrong. It scrolls sideways when it runs out of room.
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
    readonly connected: boolean
    /** One line about what the strip's menu did, when it is worth saying. */
    readonly notice: { readonly text: string; readonly error: boolean } | null
    readonly onNow: M
    readonly onTerminal: (address: string) => M
    /** A right click on a terminal's chip, at that point of the viewport. */
    readonly onMenu: (address: string, x: number, y: number) => M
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
            // Only a chip with something in its menu keeps the browser's own from opening.
            .on(
              "contextmenu",
              ({ x, y }) =>
                menuItems(terminal).length > 0 ? options.onMenu(terminal.address, x, y) : undefined,
              { preventDefault: true },
            )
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
      // Empty while all is well; it is there from the start, so a screen reader hears it change.
      h.span
        .class(
          !options.connected || options.notice?.error === true
            ? "strip-status strip-status-down"
            : "strip-status",
        )
        .attr("role", "status")
        .children(
          !options.connected ? "herdr-core is not connected" : (options.notice?.text ?? ""),
        ),
    ),
  )
