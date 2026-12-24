import { describe, expect, it } from "vitest"
import { agentAsks, inboxLines, inboxSummary, withWholePlan } from "./agentAsks.ts"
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

  it.each(["Claude", "omp"])("puts %s's plan first, however late it came", (name) => {
    const { open } = agentAsks(
      {
        asks: [
          ask("q1", 200, of("t7")),
          ask("plan", 400, { ...of("t7", "hook"), question: `Approve ${name}'s plan?` }),
          ask("q2", 300, of("t7", "hook")),
        ],
        closedAsks: [],
      },
      terminal,
    )
    expect(open.map((one) => one.id)).toEqual(["plan", "q1", "q2"])
  })

  it("shows a plan the mod cut short whole when the chat holds it", () => {
    const how = "Pick the dialog's first option, or say what to change and Claude plans again."
    const cut = ask("plan", 400, { why: `# Plan\nfirst part\n…\n\n${how}` })
    expect(withWholePlan(cut, "# Plan\nfirst part, then the rest\n").why).toBe(
      `# Plan\nfirst part, then the rest\n\n${how}`,
    )
    const whole = ask("plan", 400, { why: `# Plan\n\n${how}` })
    expect(withWholePlan(whole, "# Plan").why).toBe(whole.why)
    expect(withWholePlan(cut, undefined).why).toBe(cut.why)
  })
})

describe("throne's Inbox lines in a prompt", () => {
  it("reads an option picked, own words, a dismissal and an expiry", () => {
    expect(inboxLines("[throne inbox] aask_F1 answered spike Spike the proxy route")).toEqual([
      { id: "aask_F1", state: "answered", choice: "spike", text: "Spike the proxy route" },
    ])
    expect(inboxLines("[throne inbox] aask_2 answered - /clear then merge it")).toEqual([
      { id: "aask_2", state: "answered", choice: undefined, text: "/clear then merge it" },
    ])
    expect(inboxLines("[throne inbox] aask_3 dismissed")?.[0]?.state).toBe("dismissed")
    expect(inboxLines("[throne inbox] aask_4 expired")?.[0]?.state).toBe("expired")
  })

  it("reads several queued into one message", () => {
    const lines = inboxLines("[throne inbox] a answered yes Yes\n[throne inbox] b dismissed\n")
    expect(lines?.map((line) => line.id)).toEqual(["a", "b"])
  })

  it("leaves a prompt that is anything more the person's own", () => {
    expect(inboxLines("[throne inbox] a answered yes Yes\nand also do X")).toBeUndefined()
    expect(inboxLines("what does [throne inbox] mean?")).toBeUndefined()
    expect(inboxLines("")).toBeUndefined()
  })

  it("says each as the chat shows it", () => {
    const say = (text: string) => inboxLines(text)!.map(inboxSummary)
    expect(say("[throne inbox] a answered build Build it")).toEqual(["Answered: Build it"])
    expect(say("[throne inbox] a answered - ship it")).toEqual(["Replied: ship it"])
    expect(say("[throne inbox] a answered yes")).toEqual(["Answered: yes"])
    expect(say("[throne inbox] a expired")).toEqual(["Expired unanswered"])
  })
})
