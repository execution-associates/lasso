import { describe, expect, it } from "vitest"
import { modelName, sessionSettingsOf, tokenCount } from "./session.ts"

const reply = (model: string, usage: Record<string, number> = {}) => ({
  type: "assistant",
  message: { role: "assistant", model, usage, content: [{ type: "text", text: "ok" }] },
})
const typed = (name: string, args: string) => ({
  type: "user",
  message: {
    role: "user",
    content: `<command-name>${name}</command-name>\n<command-message>${name.slice(1)}</command-message>\n<command-args>${args}</command-args>`,
  },
})

describe("sessionSettingsOf", () => {
  it("reads the last reply's model and the context it filled", () => {
    const settings = sessionSettingsOf(
      [
        reply("claude-sonnet-4-5", { input_tokens: 5 }),
        reply("claude-opus-5-5", {
          input_tokens: 10,
          cache_creation_input_tokens: 2000,
          cache_read_input_tokens: 40_000,
          output_tokens: 300,
        }),
      ],
      null,
      {},
    )
    expect(settings).toEqual({
      model: "claude-opus-5-5",
      effort: undefined,
      used: 42_310,
      window: 200_000,
    })
  })

  it("takes a /model or /effort typed since the last reply over the tap and the reply", () => {
    const settings = sessionSettingsOf(
      [reply("claude-opus-5-5"), typed("/model", "sonnet"), typed("/effort", "low")],
      { model: "claude-opus-5-5", effort: "high", window: null },
      { "lasso.effort": "max" },
    )
    expect(settings.model).toBe("sonnet")
    expect(settings.effort).toBe("low")
  })

  it("takes the tap's word over an earlier /effort, and that over the launch label", () => {
    const records = [typed("/effort", "medium"), reply("claude-opus-5-5")]
    expect(
      sessionSettingsOf(records, { model: null, effort: "xhigh", window: null }, {}).effort,
    ).toBe("xhigh")
    expect(sessionSettingsOf(records, null, { "lasso.effort": "max" }).effort).toBe("medium")
    expect(sessionSettingsOf([reply("x")], null, { "lasso.effort": "max" }).effort).toBe("max")
  })

  it("falls back to the effort Claude Code's settings start the model on", () => {
    const efforts = { default: "high", models: { "claude-opus-5-5": "medium" } }
    expect(sessionSettingsOf([reply("claude-opus-5-5")], null, {}, efforts).effort).toBe("medium")
    expect(sessionSettingsOf([reply("claude-sonnet-5")], null, {}, efforts).effort).toBe("high")
    expect(
      sessionSettingsOf([reply("claude-opus-5-5")], null, { "lasso.effort": "max" }, efforts)
        .effort,
    ).toBe("max")
  })

  it("skips side chains and synthetic replies", () => {
    const side = { ...reply("claude-haiku-4-5"), isSidechain: true }
    const settings = sessionSettingsOf(
      [reply("claude-opus-5-5"), side, reply("<synthetic>")],
      null,
      {},
    )
    expect(settings.model).toBe("claude-opus-5-5")
  })

  it("widens the window for 1M: the tap's beta, a [1m] model, or a context past 200k", () => {
    expect(sessionSettingsOf([], { model: null, effort: null, window: 1_000_000 }, {}).window).toBe(
      1_000_000,
    )
    expect(sessionSettingsOf([], null, { "lasso.model": "opus[1m]" }).window).toBe(1_000_000)
    expect(
      sessionSettingsOf([reply("claude-opus-5-5", { cache_read_input_tokens: 250_000 })], null, {})
        .window,
    ).toBe(1_000_000)
  })
})

describe("modelName", () => {
  it("names ids and aliases as people say them", () => {
    expect(modelName("claude-opus-5-5")).toBe("Opus 5.5")
    expect(modelName("claude-sonnet-4-5-20250929")).toBe("Sonnet 4.5")
    expect(modelName("claude-fable-5")).toBe("Fable 5")
    expect(modelName("opus")).toBe("Opus")
    expect(modelName("opus[1m]")).toBe("Opus 1M")
    expect(modelName("gpt-5")).toBe("gpt-5")
  })
})

describe("tokenCount", () => {
  it("shortens", () => {
    expect(tokenCount(950)).toBe("950")
    expect(tokenCount(42_310)).toBe("42k")
    expect(tokenCount(1_234_000)).toBe("1.2M")
  })
})
