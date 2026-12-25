import type { Html } from "@effect/ui/html"
import type { Terminal } from "@throne/protocol"
import { xtermTheme } from "../domain/themes.ts"
import type { AppMessage } from "../messages.ts"
import { activeTheme, type AppModel } from "../model.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"

/**
 * A terminal on the page: xterm over its attach stream, taken over at this
 * pane's size and painted in the theme. Keyed by address, so a pane that
 * moves keeps its terminal. The box is a flex child with no minimum, so the
 * fit only ever shrinks to it. Liquid glass leaves it out of the page it
 * frosts (data-glass-skip): a terminal keeps the palette it was opened with,
 * and its dark blocks must not tint a dialog over the current theme.
 */
export const Screen = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  h.div
    .class("term flex min-h-0 min-w-0 flex-1 cursor-text flex-col bg-stage")
    .attr("data-glass-skip", "")
    .children(
      TerminalPane(h, {
        key: terminal.address,
        props: {
          address: terminal.address,
          watching: false,
          cols: 0,
          rows: 0,
          painting: xtermTheme(activeTheme(model), model.appearance.text),
          program: terminal.program,
        },
      }),
    )
