/** The action tables the People and Admin APIs dispatch through, which tools can serve too. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { toolInputSchema } from "@throne/chat-protocol"
import { adminActions, match, personActions } from "../src/index.ts"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: Awaited<ReturnType<typeof world>>
beforeEach(async () => {
  h = await harness()
  w = await world(h)
})
afterEach(() => h.close())

describe("the action tables", () => {
  for (const [label, actions] of [
    ["person", personActions],
    ["admin", adminActions],
  ] as const) {
    test(`${label}: one name and one route each, and a tool's input for every body`, async () => {
      const names = actions.map((a) => a.name)
      expect(new Set(names).size).toBe(names.length)
      for (const a of actions) {
        expect(a.name).toMatch(/^[a-z]+(_[a-z]+)*$/)
        expect(a.description.length).toBeGreaterThan(5)
        const segments = a.path.split("/")
        // The route finds this action and no other.
        expect(match(actions, a.method, segments)?.action).toBe(a)
        if (a.input) expect(toolInputSchema(a.input).type).toBe("object")
      }
    })
  }

  test("a caller who proved who they are another way is served as that person", async () => {
    const auth = await h.store.authDevice(w.annToken)
    if (!auth) throw new Error("no auth")
    await w.send(w.annToken, "jess", "hi")
    const listed = await h.app.person(
      new Request("http://throne.internal/bots/jess/messages"),
      auth,
      ["bots", "jess", "messages"],
    )
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as { bot: string; messages: { text: string }[] }
    expect(body.bot).toBe("jess")
    expect(body.messages.map((m) => m.text)).toEqual(["hi"])
    // The same one 404 as over HTTP, for a bot that is not theirs.
    const refused = await h.app.person(new Request("http://x/"), auth, [
      "bots",
      "other",
      "messages",
    ])
    const viaHttp = await h.call(w.annToken, "GET", "/v1/bots/other/messages")
    expect(refused.status).toBe(404)
    expect(await refused.text()).toBe(viaHttp.text)
  })
})
