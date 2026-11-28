import { describe, expect, it } from "vitest"
import {
  added,
  draftOf,
  knownModels,
  moved,
  type ModelsDraft,
  profileNameProblem,
  settingsOf,
} from "./models.ts"

const answer = {
  gateway: { url: "https://gw.example", region: "eu" },
  profiles: {
    default: { session: ["opus", "deepseek/v4"], subagent: ["haiku"], fast: [] },
    cheap: { session: ["deepseek/v4"], subagent: [], fast: ["haiku"] },
  },
  active: "default",
  agents: [
    { name: "scout", model: "deepseek/v4", description: "Looks things up.", effort: "low" },
    { name: "plain", model: "glm/5" },
  ],
}

describe("model settings", () => {
  it("survive the trip through the screen, with the keys it does not edit", () => {
    expect(settingsOf(draftOf(answer))).toEqual(answer)
  })

  it("refuse an answer that makes no sense", () => {
    expect(() => draftOf({ gateway: {}, profiles: {}, active: null, agents: [] })).toThrow()
    expect(() => draftOf(null)).toThrow()
  })

  it("leave an empty agent row out, and trim what was typed", () => {
    const draft: ModelsDraft = {
      ...draftOf(answer),
      gatewayUrl: " https://gw.example ",
      agents: [
        { name: " scout ", model: " opus ", description: "  ", rest: {} },
        { name: "", model: " ", description: "", rest: {} },
      ],
    }
    expect(settingsOf(draft)).toMatchObject({
      gateway: { url: "https://gw.example" },
      agents: [{ name: "scout", model: "opus" }],
    })
  })

  it("move a model one place, and nowhere past either end", () => {
    expect(moved(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"])
    expect(moved(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"])
    expect(moved(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"])
    expect(moved(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"])
  })

  it("add a model at the end, once", () => {
    expect(added(["a"], " b ")).toEqual(["a", "b"])
    expect(added(["a"], "a")).toEqual(["a"])
    expect(added(["a"], "  ")).toEqual(["a"])
  })

  it("suggest the models the settings already name, each once", () => {
    expect(knownModels(draftOf(answer))).toEqual(["opus", "deepseek/v4", "haiku", "glm/5"])
  })

  it("refuse a profile name the server would refuse, or one that is taken", () => {
    const draft = draftOf(answer)
    expect(profileNameProblem(draft, "night-shift")).toBeNull()
    expect(profileNameProblem(draft, "Night")).toMatch(/lowercase/)
    expect(profileNameProblem(draft, "")).toMatch(/lowercase/)
    expect(profileNameProblem(draft, "cheap")).toBe("There is already a profile named cheap.")
  })
})
