import { describe, expect, test } from "vitest"
import { askRoute, botRoute, href, threadRoute } from "./routes.ts"

describe("askRoute", () => {
  const threads = [
    { id: "t_main", kind: "main" },
    { id: "t_posts", kind: "thread" },
  ]
  test("terminal asks follow the asking bot or agent", () => {
    const destination = (page: string) => href(askRoute({ bot: "", agent: { page } }))
    expect(destination("/bot/ledger")).toBe("/bot/ledger")
    expect(destination("/agent/box~t7")).toBe("/agent/box~t7")
  })
  test("an ask filed in a named thread opens that thread", () => {
    expect(href(askRoute({ bot: "jessica", thread_id: "t_posts" }, threads))).toBe(
      href(threadRoute("jessica", "t_posts")),
    )
  })
  test("an ask on the main thread, or in a thread not known yet, opens the bot in its picked view", () => {
    const session = href(botRoute("jessica"))
    expect(session).toBe("/bot/jessica")
    expect(href(askRoute({ bot: "jessica", thread_id: "t_main" }, threads))).toBe(session)
    expect(href(askRoute({ bot: "jessica", thread_id: "t_gone" }, threads))).toBe(session)
    expect(href(askRoute({ bot: "jessica" }))).toBe(session)
  })
})
