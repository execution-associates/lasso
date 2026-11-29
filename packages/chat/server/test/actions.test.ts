/** The action tables the People and Admin APIs dispatch through, which tools can serve too. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { toolInputSchema } from "@lasso/chat-protocol"
import { adminActions, match, personActions } from "../src/index.ts"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness()
  w = world(h)
})
afterEach(() => h.close())

describe("the action tables", () => {
  for (const [label, actions] of [
    ["person", personActions],
    ["admin", adminActions],
  ] as const) {
    test(`${label}: one name and one route each, and a tool's input for every body`, () => {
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
    const auth = h.store.authDevice(w.annToken)
    if (!auth) throw new Error("no auth")
    const threads = await h.app.person(new Request("http://lasso.internal/threads"), auth, [
      "threads",
    ])
    expect(threads.status).toBe(200)
    const listed = (await threads.json()) as { threads: { bot: string }[] }
    expect(listed.threads.map((t) => t.bot).toSorted()).toEqual(["jess"])
    // The same one 404 as over HTTP, for a thread that is not theirs.
    const other = await w.mainThread(w.bobToken, "other")
    const refused = await h.app.person(new Request("http://x/"), auth, ["threads", other])
    const viaHttp = await h.call(w.annToken, "GET", `/v1/threads/${other}`)
    expect(refused.status).toBe(404)
    expect(await refused.text()).toBe(viaHttp.text)
  })
})
