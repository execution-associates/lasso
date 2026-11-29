// A header's buttons as one group: what fits stays a button, the rest folds into
// the ⋯ at its end, least used first. The rail's width and the window's decide
// it, so the buttons drawn and the ⋯'s items are cut from one list and never
// show one thing twice. The views (the dropdown, a bot's Settings) never fold.
import type { Terminal } from "@lasso/protocol"
import { parentOf, terminalOfBot } from "../domain/fleet.ts"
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
    ...((model.world.changes[terminal.address]?.files.length ?? 0) > 0 ? ["changes"] : []),
    // A phone has no terminal, so nothing to split beside.
    ...(parentOf(terminal) === undefined && !model.narrow ? ["split"] : []),
  ]
  // Between a phone and a wide window the link and Changes fold; Split folds on a phone.
  const folds = { wide: [], medium: ["remote", "changes"], narrow: order }
  return order.filter((one) => (folds[headerTier(model)] as ReadonlyArray<string>).includes(one))
}

/** A bot header's buttons that fold into its ⋯ at this tier, least used first. */
export const botOverflow = (model: AppModel, name: string): ReadonlyArray<string> => {
  const terminal = terminalOfBot(model.world.terminals, name)
  const bot = model.world.bots.find((one) => one.name === name)
  const running = bot !== undefined && !bot.held && terminal !== undefined
  const order = [
    ...(running ? ["restart"] : []),
    ...(terminal !== undefined && typeof model.remote[terminal.address] === "string"
      ? ["remote"]
      : []),
    "run",
  ]
  // Between a phone and a wide window Restart and the link fold; Start or Stop on a phone.
  const folds = { wide: [], medium: ["restart", "remote"], narrow: order }
  return order.filter((one) => (folds[headerTier(model)] as ReadonlyArray<string>).includes(one))
}
