// An agent's or a bot's header shows its view (Chat or Terminal), its Files
// and Changes, and one menu button; every other action is an item of that
// menu. The buttons drawn and the menu's items are cut from one list, so
// nothing shows twice.
import type { Terminal } from "@lasso/protocol"
import { archivable, parentOf, terminalOfBot } from "../domain/fleet.ts"
import type { AppModel } from "../model.ts"

/** An agent header's actions in its menu, in the menu's order. */
export const agentOverflow = (model: AppModel, terminal: Terminal): ReadonlyArray<string> => [
  // A phone has no terminal, so no new one beside it.
  ...(parentOf(terminal) === undefined && !model.narrow ? ["terminal"] : []),
  ...(typeof model.remote[terminal.address] === "string" ? ["remote"] : []),
  // Archive keeps it to resume (mid-turn, it interrupts the turn first); Delete asks first.
  ...(archivable(terminal) ? ["park"] : []),
  "close",
]

/** A bot header's actions in its menu, in the menu's order. */
export const botOverflow = (model: AppModel, name: string): ReadonlyArray<string> => {
  const terminal = terminalOfBot(model.world.terminals, name)
  const bot = model.world.bots.find((one) => one.name === name)
  const running = bot !== undefined && !bot.held && terminal !== undefined
  return [
    // A phone has no terminal, so no new one beside it.
    ...(running && !model.narrow ? ["terminal"] : []),
    ...(terminal !== undefined && typeof model.remote[terminal.address] === "string"
      ? ["remote"]
      : []),
    "settings",
    "run",
    ...(running ? ["restart"] : []),
  ]
}
