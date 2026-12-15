import { describe, expect, it } from "vitest"
import { ask } from "../domain/chat.fixtures.ts"
import { terminal } from "../domain/fleet.fixtures.ts"
import { emptyWorld } from "../domain/world.ts"
import type { AppModel } from "../model.ts"
import { agentRoute, botRoute, nowRoute } from "../routes.ts"
import { arrivalOf, freshAsks } from "./toasts.ts"

const agentAsk = (id: string, address: string, source: "tool" | "hook" = "tool") =>
  ask(id, 100, { bot: "", agent: { address, title: address, source } })

/** Just what arrivalOf reads of the model. */
const model = (fields: Partial<AppModel>): AppModel =>
  ({
    inbox: false,
    narrow: false,
    route: nowRoute,
    agentView: {},
    world: { ...emptyWorld, terminals: [terminal("t7"), terminal("t8")] },
    ...fields,
  }) as AppModel

describe("a new ask", () => {
  it("is one open now that was not held before", () => {
    const before = [ask("a", 1), ask("b", 2)]
    const after = [ask("a", 1, { revision: 2 }), ask("c", 3), ask("d", 4, { state: "dropped" })]
    expect(freshAsks(before, after).map((one) => one.id)).toEqual(["c"])
  })

  it("raises a toast away from its asker's page, and none while the Inbox is open", () => {
    expect(arrivalOf(model({}), agentAsk("a", "t7"))).toBe("toast")
    expect(arrivalOf(model({ route: agentRoute("t8") }), agentAsk("a", "t7"))).toBe("toast")
    expect(arrivalOf(model({ inbox: true }), agentAsk("a", "t7"))).toBe("shown")
  })

  it("shows inline in its agent's chat, and raises a toast over its terminal", () => {
    const on = agentRoute("t7")
    expect(arrivalOf(model({ route: on, agentView: { t7: "chat" } }), agentAsk("a", "t7"))).toBe(
      "shown",
    )
    expect(
      arrivalOf(model({ route: on, agentView: { t7: "terminal" } }), agentAsk("a", "t7")),
    ).toBe("toast")
    // A mirrored dialog is on the page already, in either view.
    expect(
      arrivalOf(model({ route: on, agentView: { t7: "terminal" } }), agentAsk("h", "t7", "hook")),
    ).toBe("shown")
  })

  it("raises a toast on its bot's page too: the bot's chat draws no asks, they wait in the Inbox", () => {
    const asked = ask("m", 1, { bot: "kit" })
    expect(arrivalOf(model({ route: botRoute("kit", "chat") }), asked)).toBe("toast")
    expect(arrivalOf(model({ route: botRoute("kit", "terminal") }), asked)).toBe("toast")
  })
})
