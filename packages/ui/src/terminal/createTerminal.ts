import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes"
import { Terminal, type ITerminalInitOnlyOptions, type ITerminalOptions } from "@xterm/xterm"

export function createTerminal(options: ITerminalOptions & ITerminalInitOnlyOptions) {
  const term = new Terminal({ ...options, allowProposedApi: true })
  // xterm's default Unicode 6 counts emoji in OMP's status line as one cell.
  // Use grapheme widths from the first paint, including emoji presentation (VS16).
  term.loadAddon(new UnicodeGraphemesAddon())
  return term
}
