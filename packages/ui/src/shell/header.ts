// An agent's or a bot's header shows its view (Chat or Terminal) and one menu
// button; every other action is an item of that menu. The buttons drawn and
// the menu's items are cut from one list, so nothing shows twice.
import type { Terminal } from "@lasso/protocol"
import { archivable, parentOf, terminalOfBot } from "../domain/fleet.ts"
import type { AppModel } from "../model.ts"

/** An agent header's actions in its menu, in the menu's order. */
export const agentOverflow = (model: AppModel, terminal: Terminal): ReadonlyArray<string> => [
  // A phone has no terminal, so nothing to split beside.
  ...(parentOf(terminal) === undefined && !model.narrow ? ["split"] : []),
  ...(typeof model.remote[terminal.address] === "string" ? ["remote"] : []),
  // Archive is how an agent ends (mid-turn, it interrupts the turn first), Delete its
  // right click; a terminal that is not an agent shows Close instead.
  ...(archivable(terminal) ? ["park"] : ["close"]),
]

/** A bot header's actions in its menu, in the menu's order. */
export const botOverflow = (model: AppModel, name: string): ReadonlyArray<string> => {
  const terminal = terminalOfBot(model.world.terminals, name)
  const bot = model.world.bots.find((one) => one.name === name)
  const running = bot !== undefined && !bot.held && terminal !== undefined
  return [
    // A phone has no terminal, so nothing to split beside.
    ...(running && !model.narrow ? ["split"] : []),
    ...(terminal !== undefined && typeof model.remote[terminal.address] === "string"
      ? ["remote"]
      : []),
    "settings",
    "run",
    ...(running ? ["restart"] : []),
  ]
}
