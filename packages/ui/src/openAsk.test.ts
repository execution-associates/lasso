import { askLink } from "@throne/protocol"
import { describe, expect, it } from "vitest"
import { initialModel, openedAsk } from "./App.ts"
import { ask } from "./domain/chat.fixtures.ts"
import type { AppModel } from "./model.ts"
import { nowRoute } from "./routes.ts"

/** Now as a notification opens it at `id`, with the world read as far as `world` says. */
const opened = (
  id: string,
  where: "now" | "inbox",
  world: Partial<AppModel["world"]>,
): AppModel => {
  const plain = initialModel(nowRoute, 0)
  return {
    ...plain,
    openAsk: { id, in: where },
    world: { ...plain.world, ...world },
  }
}

const asks = [ask("a1", 1), ask("a2", 2), ask("a3", 3)]

describe("an ask's notification", () => {
  it("links to Now at that ask", () => {
    expect(askLink("q 9")).toBe("/now?ask=q%209")
  })

  it("waits until both the fleet and the asks are read", () => {
    const early = opened("a2", "inbox", { fleetLoaded: false, chat: "present", asks })
    expect(openedAsk(early)).toBe(early)
    const noAsks = opened("a2", "inbox", { fleetLoaded: true, chat: "unknown" })
    expect(openedAsk(noAsks)).toBe(noAsks)
  })

  it("opens the Inbox's carousel at its card on a desk", () => {
    const next = openedAsk(opened("a2", "inbox", { fleetLoaded: true, chat: "present", asks }))
    expect(next.focusCard).toBe(1)
    expect(next.inbox).toBe(true)
    expect(next.openAsk).toBeNull()
  })

  it("focuses its card in Now's carousel on a phone, with no Inbox over it", () => {
    const next = openedAsk(opened("a3", "now", { fleetLoaded: true, chat: "present", asks }))
    expect(next.focusCard).toBe(2)
    expect(next.inbox).toBe(false)
    expect(next.openAsk).toBeNull()
  })

  it("opens nothing for an ask answered meanwhile, or with no chat", () => {
    const gone = openedAsk(opened("zz", "inbox", { fleetLoaded: true, chat: "present", asks }))
    expect(gone.inbox).toBe(false)
    expect(gone.focusCard).toBe(0)
    expect(gone.openAsk).toBeNull()
    expect(openedAsk(opened("a1", "inbox", { chat: "absent" })).openAsk).toBeNull()
  })
})
