import { describe, expect, it } from "vitest"
import { agentAsks } from "./agentAsks.ts"
import { ask, at, epoch } from "./chat.fixtures.ts"

const of = (address: string, source: "tool" | "hook" = "tool") => ({
  bot: "",
  agent: { address, title: address, source },
})

describe("an agent's asks", () => {
  const terminal = { address: "t7", createdMs: epoch + 100_000 }

  it("holds only this terminal's, asked since it started: open oldest first, settled newest first", () => {
    const { open, closed } = agentAsks(
      {
        asks: [ask("o2", 300, of("t7")), ask("o1", 200, of("t7")), ask("x", 200, of("t8"))],
        closedAsks: [
          ask("c1", 150, { ...of("t7"), state: "answered", closed_at: at(160) }),
          ask("c2", 170, { ...of("t7"), state: "dropped", closed_at: at(400) }),
          // An earlier agent at the same address.
          ask("old", 10, { ...of("t7"), state: "answered", closed_at: at(20) }),
          ask("bot", 150, { state: "answered", closed_at: at(160) }),
        ],
      },
      terminal,
    )
    expect(open.map((one) => one.id)).toEqual(["o1", "o2"])
    expect(closed.map((one) => one.id)).toEqual(["c2", "c1"])
  })

  it("keeps a dialog's mirror open but out of the settled list, and the held copy of a dismissal wins", () => {
    const held = ask("d", 200, { ...of("t7"), state: "dropped", reopen_until: at(900) })
    const { open, closed } = agentAsks(
      {
        asks: [ask("h", 200, of("t7", "hook")), held],
        closedAsks: [
          ask("d", 200, { ...of("t7"), state: "dropped" }),
          ask("h2", 200, { ...of("t7", "hook"), state: "answered" }),
        ],
      },
      terminal,
    )
    expect(open.map((one) => one.id)).toEqual(["h"])
    expect(closed.map((one) => one.reopen_until)).toEqual([at(900)])
  })
})
