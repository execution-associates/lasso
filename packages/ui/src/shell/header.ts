// A header's buttons as one group: what fits stays a button, the rest folds into
// the ⋯ at its end, least used first. The rail's width and the window's decide
// it, so the buttons drawn and the ⋯'s items are cut from one list and never
// show one thing twice. The views (the dropdown, a bot's Settings) never fold.
import type { Terminal } from "@lasso/protocol"
import { parentOf, parkable, terminalOfBot } from "../domain/fleet.ts"
import type { AppModel } from "../model.ts"

/**
 * How much of a header's button group fits: all of it, the less used actions
 * folded, or only the views (a phone). The rail's width and the window's say
 * it, so the buttons and the ⋯ that takes what they leave agree.
 */
export type HeaderTier = "wide" | "medium" | "narrow"

export const headerTier = (model: AppModel): HeaderTier =>
  model.narrow ? "narrow" : model.atLeast1248 || !model.railOpen ? "wide" : "medium"

/** An agent header's buttons that fold into its ⋯ at this tier, least used first. */
export const agentOverflow = (model: AppModel, terminal: Terminal): ReadonlyArray<string> => {
  const order = [
    ...(typeof model.remote[terminal.address] === "string" ? ["remote"] : []),
    // A phone has no terminal, so nothing to split beside.
    ...(parentOf(terminal) === undefined && !model.narrow ? ["split"] : []),
    ...(parkable(terminal) ? ["park"] : []),
    "close",
  ]
  // Every action is an icon, so all fit from a tablet up; a phone folds them into the ⋯.
  const folds = { wide: [], medium: [], narrow: order }
  return order.filter((one) => (folds[headerTier(model)] as ReadonlyArray<string>).includes(one))
}

/** A bot header's buttons that fold into its ⋯ at this tier, least used first. */
export const botOverflow = (model: AppModel, name: string): ReadonlyArray<string> => {
  const terminal = terminalOfBot(model.world.terminals, name)
  const bot = model.world.bots.find((one) => one.name === name)
  const running = bot !== undefined && !bot.held && terminal !== undefined
  const order = [
    // A phone has no terminal, so nothing to split beside.
    ...(running && !model.narrow ? ["split"] : []),
    ...(running ? ["restart"] : []),
    ...(terminal !== undefined && typeof model.remote[terminal.address] === "string"
      ? ["remote"]
      : []),
    "run",
  ]
  // Every action is an icon, so all fit from a tablet up; a phone folds them into the ⋯.
  const folds = { wide: [], medium: [], narrow: order }
  return order.filter((one) => (folds[headerTier(model)] as ReadonlyArray<string>).includes(one))
}
