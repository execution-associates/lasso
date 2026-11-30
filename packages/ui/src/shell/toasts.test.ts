import { describe, expect, it } from "vitest"
import { ask, thread } from "../domain/chat.fixtures.ts"
import { terminal } from "../domain/fleet.fixtures.ts"
import { emptyWorld } from "../domain/world.ts"
import type { AppModel } from "../model.ts"
import { agentRoute, botRoute, nowRoute, threadRoute } from "../routes.ts"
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

  it("shows inline in its agent's chat, and opens the sidebar on its terminal", () => {
    const on = agentRoute("t7")
    expect(arrivalOf(model({ route: on, agentView: { t7: "chat" } }), agentAsk("a", "t7"))).toBe(
      "shown",
    )
    expect(
      arrivalOf(model({ route: on, agentView: { t7: "terminal" } }), agentAsk("a", "t7")),
    ).toBe("sidebar")
    // A mirrored dialog is on the page already, in either view.
    expect(
      arrivalOf(model({ route: on, agentView: { t7: "terminal" } }), agentAsk("h", "t7", "hook")),
    ).toBe("shown")
  })

  it("shows inline in its bot's chat where the chat draws it, else in the sidebar", () => {
    const world = {
      ...emptyWorld,
      threads: [thread("side", { bot: "kit" }), thread("main", { bot: "kit", kind: "main" })],
    }
    const onMain = ask("m", 1, { bot: "kit", thread_id: "main" })
    const inSide = ask("s", 1, { bot: "kit", thread_id: "side" })
    const chat = model({ world, route: botRoute("kit", "threads") })
    expect(arrivalOf(chat, onMain)).toBe("shown")
    expect(arrivalOf(chat, inSide)).toBe("sidebar")
    expect(arrivalOf(model({ world, route: threadRoute("kit", "side") }), inSide)).toBe("shown")
    expect(arrivalOf(model({ world, route: botRoute("kit", "terminal") }), onMain)).toBe("sidebar")
    // Another bot's, or this bot's Jobs: a toast.
    expect(arrivalOf(chat, ask("o", 1, { bot: "other" }))).toBe("toast")
    expect(arrivalOf(model({ world, route: botRoute("kit", "jobs") }), onMain)).toBe("toast")
    // A phone's sidebar would cover the page.
    expect(
      arrivalOf(model({ world, narrow: true, route: botRoute("kit", "threads") }), inSide),
    ).toBe("toast")
  })
})
