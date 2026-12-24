// An agent's or a bot's header shows its view (Chat or Terminal), its Files
// and Changes, and one menu button; every other action is an item of that
// menu. The buttons drawn and the menu's items are cut from one list, so
// nothing shows twice.
import type { Terminal } from "@throne/protocol"
import { archivable, forkable, terminalOfBot } from "../domain/fleet.ts"
import type { AppModel } from "../model.ts"

/** An agent header's actions in its menu, in the menu's order. */
export const agentOverflow = (model: AppModel, terminal: Terminal): ReadonlyArray<string> => [
  ...(typeof model.remote[terminal.address] === "string" ? ["remote"] : []),
  // Restart: the same conversation, in a new terminal.
  ...(archivable(terminal) && forkable(terminal) ? ["restart"] : []),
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
    ...(terminal !== undefined && typeof model.remote[terminal.address] === "string"
      ? ["remote"]
      : []),
    // Fork, while it runs: a new agent that goes on from its conversation, nested under it.
    ...(running && terminal !== undefined && forkable(terminal) ? ["fork"] : []),
    "settings",
    "run",
    ...(running ? ["restart"] : []),
  ]
}
