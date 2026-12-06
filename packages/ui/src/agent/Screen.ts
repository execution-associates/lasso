import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import { xtermTheme } from "../domain/themes.ts"
import type { AppMessage } from "../messages.ts"
import { activeTheme, type AppModel } from "../model.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"
import { isPage } from "../domain/fleet.ts"
import { PageScreen } from "./PageScreen.ts"

/**
 * A terminal on the page: xterm over its attach stream, taken over at this
 * pane's size and painted in the theme. Keyed by address, so a pane that
 * moves keeps its terminal. The box is a flex child with no minimum, so the
 * fit only ever shrinks to it.
 */
export const Screen = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  isPage(terminal)
    ? PageScreen(h, terminal)
    : h.div.class("term flex min-h-0 min-w-0 flex-1 cursor-text flex-col bg-stage").children(
        TerminalPane(h, {
          key: terminal.address,
          props: {
            address: terminal.address,
            watching: false,
            cols: 0,
            rows: 0,
            painting: xtermTheme(activeTheme(model), model.appearance.text),
          },
        }),
      )
