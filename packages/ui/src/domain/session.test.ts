import { describe, expect, it } from "vitest"
import {
  modelName,
  sessionSettingCommand,
  sessionSettingsOf,
  tokenCount,
  windowOf,
} from "./session.ts"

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
      window: 1_000_000,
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

  it("keeps the gateway model's window on both sides of 200k", () => {
    const providers = [
      {
        name: "codex",
        api: "codex" as const,
        baseUrl: "",
        key: "",
        models: [{ id: "gpt-6.3-astra", contextWindow: 872_000 }],
      },
    ]
    for (const input_tokens of [10_000, 250_000]) {
      const records = [reply("codex/gpt-6.3-astra", { input_tokens })]
      expect(sessionSettingsOf(records, null, {}, null, providers).window).toBe(872_000)
    }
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

  it("reads an omp session's current model and effort from its own change records", () => {
    const changed = (model: string) => ({ type: "model_change", model })
    const level = (thinkingLevel: string, configured: string | null = null) => ({
      type: "thinking_level_change",
      thinkingLevel,
      configured,
    })
    const settings = sessionSettingsOf(
      [
        changed("anthropic/claude-opus-5"),
        level("high"),
        {
          type: "assistant",
          message: {
            role: "assistant",
            model: "anthropic/claude-opus-5",
            usage: {
              input_tokens: 2,
              output_tokens: 180,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 48_461,
            },
          },
        },
        changed("openai-codex/gpt-5.6-sol"),
        level("high", "auto"),
      ],
      null,
      {},
    )
    expect(settings.model).toBe("openai-codex/gpt-5.6-sol")
    // What was picked (auto) is the setting; high is only what it resolved to.
    expect(settings.effort).toBe("auto")
    expect(settings.used).toBe(48_643)
  })

  it("keeps omp's last reported context fill through an empty reply and uses its own window", () => {
    const settings = sessionSettingsOf(
      [
        reply("anthropic/claude-opus-5", {
          input_tokens: 2,
          output_tokens: 180,
          cache_creation_input_tokens: 48_461,
        }),
        reply("anthropic/claude-opus-5", {}),
      ],
      { model: "anthropic/claude-opus-5", effort: "high", window: 200_000 },
      {},
    )
    expect(settings.used).toBe(48_643)
    expect(settings.window).toBe(200_000)
  })

  it("takes an omp change record over the live meta, and the meta when no record is on the page", () => {
    const picked = sessionSettingsOf(
      [{ type: "model_change", model: "zai/glm-5.3-flash" }],
      { model: "anthropic/claude-opus-5", effort: "high", window: null },
      {},
    )
    expect(picked.model).toBe("zai/glm-5.3-flash")
    const idle = sessionSettingsOf(
      [],
      {
        model: "anthropic/claude-opus-5",
        effort: "xhigh",
        window: null,
      },
      {},
    )
    expect(idle.model).toBe("anthropic/claude-opus-5")
    expect(idle.effort).toBe("xhigh")
  })

  it("keeps an omp session's settings when its change records are on an earlier page", () => {
    const settings = sessionSettingsOf(
      [{ ...reply("cloudflare-ai-gateway/anthropic/claude-opus-5"), effort: "medium" }],
      null,
      {},
    )
    expect(settings.model).toBe("cloudflare-ai-gateway/anthropic/claude-opus-5")
    expect(settings.effort).toBe("medium")
  })

  it("takes an omp switch made since the last reply over that reply", () => {
    const settings = sessionSettingsOf(
      [
        reply("anthropic/claude-opus-5"),
        { type: "model_change", model: "zai/glm-5.3-flash" },
        { type: "thinking_level_change", thinkingLevel: "low", configured: "low" },
      ],
      null,
      {},
    )
    expect(settings.model).toBe("zai/glm-5.3-flash")
    expect(settings.effort).toBe("low")
  })

  it("reads the effort Claude Code recorded on the last reply, under the tap and a newer /effort", () => {
    const records = [{ ...reply("claude-opus-5-5"), effort: "xhigh" }]
    expect(sessionSettingsOf(records, null, { "lasso.effort": "max" }).effort).toBe("xhigh")
    expect(sessionSettingsOf([typed("/effort", "low"), ...records], null, {}).effort).toBe("xhigh")
    expect(
      sessionSettingsOf(records, { model: null, effort: "high", window: null }, {}).effort,
    ).toBe("high")
    expect(sessionSettingsOf([...records, typed("/effort", "low")], null, {}).effort).toBe("low")
  })
})

describe("sessionSettingCommand", () => {
  it("switches omp's model for this session only, naming qualified selectors and roles", () => {
    expect(sessionSettingCommand(true, "model", "@slow")).toBe("/switch @slow")
    expect(sessionSettingCommand(true, "model", "openai-codex/gpt-5.6-sol")).toBe(
      "/switch openai-codex/gpt-5.6-sol",
    )
    expect(sessionSettingCommand(true, "model", "anthropic/claude-opus-5[1m]")).toBe(
      "/switch anthropic/claude-opus-5[1m]",
    )
    expect(sessionSettingCommand(true, "effort", "auto")).toBe("/effort auto")
  })

  it("refuses a value that could end the line, drive the terminal, or is not an omp level", () => {
    expect(sessionSettingCommand(true, "model", "opus\n/quit")).toBeUndefined()
    expect(sessionSettingCommand(true, "model", "opus rm -rf /")).toBeUndefined()
    expect(sessionSettingCommand(true, "model", "\u001b[31mred")).toBeUndefined()
    expect(sessionSettingCommand(true, "effort", "turbo")).toBeUndefined()
    expect(sessionSettingCommand(true, "effort", "low\n/quit")).toBeUndefined()
  })

  it("keeps Claude Code's own /model and /effort", () => {
    expect(sessionSettingCommand(false, "model", "sonnet")).toBe("/model sonnet")
    expect(sessionSettingCommand(false, "effort", "xhigh")).toBe("/effort xhigh")
    expect(sessionSettingCommand(false, "model", "anthropic/claude-opus-5")).toBeUndefined()
  })
})

describe("windowOf", () => {
  it("gives current models 1M and older ones 200k", () => {
    for (const model of [
      "claude-opus-5-5",
      "claude-opus-4-6",
      "claude-sonnet-5-5",
      "claude-sonnet-4-6",
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-mythos-5-2",
      "opus",
      "haiku",
      "claude-sonnet-4-5[1m]",
      "anthropic/claude-opus-5-5",
    ])
      expect(windowOf(model)).toBe(1_000_000)
    for (const model of [
      "claude-haiku-4-5",
      "claude-opus-4-5-20251101",
      "claude-sonnet-4-5",
      "claude-3-7-sonnet",
      "gpt-5",
      "anthropic/claude-haiku-4-5",
    ])
      expect(windowOf(model)).toBe(200_000)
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
