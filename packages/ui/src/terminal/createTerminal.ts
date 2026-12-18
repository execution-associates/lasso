import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { Terminal, type ITerminalInitOnlyOptions, type ITerminalOptions } from "@xterm/xterm"
import { openLink } from "./links.ts"

export function createTerminal(options: ITerminalOptions & ITerminalInitOnlyOptions) {
  const term = new Terminal({ ...options, allowProposedApi: true })
  // xterm's default Unicode 6 counts emoji in OMP's status line as one cell.
  // Use grapheme widths from the first paint, including emoji presentation (VS16).
  term.loadAddon(new UnicodeGraphemesAddon())
  // Plain URLs are links too: programs that do not print OSC 8 hyperlinks
  // (omp's TUI underlines a URL without one) still get clickable URLs.
  term.loadAddon(new WebLinksAddon((_event, uri) => openLink(uri)))
  return term
}
