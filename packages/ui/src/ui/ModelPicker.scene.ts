import { Component } from "@effect/ui"
import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  LoadOmpModels,
  ModelPickerEvents,
  ModelPickerMessage,
  ModelPicker,
  RevealModelRow,
  modelRows,
} from "./ModelPicker.ts"

const catalog = [
  {
    selector: "anthropic/claude-opus-5-5",
    name: "Claude Opus 5.5",
    provider: "anthropic",
    contextWindow: 1_000_000,
  },
  {
    selector: "openai-codex/gpt-5.6-sol",
    name: "GPT 5.6 Sol",
    provider: "openai-codex",
    contextWindow: 400_000,
  },
]
const props = {
  id: "model",
  label: "Model",
  value: "@slow",
  source: {
    kind: "omp" as const,
    machine: "",
    configured: ["@slow", "openai-codex/gpt-5.6-sol", "custom/mine"],
    aliases: { "@slow": "anthropic/claude-opus-5-5" },
  },
}

describe("omp's model picker", () => {
  it.effect("opens a dialog over the machine's catalog, filters it and takes a pick", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPicker, props)
      // Read as the field appears, before anyone opens it.
      s.resolve(
        LoadOmpModels,
        ModelPickerMessage.Loaded({ machine: "", models: catalog, error: null }),
      )
      s.click(HtmlLocator.role("button", { name: "Model: @slow" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealModelRow, Component.noop)
      s.expect(Locator.text("2 models")).toExist()
      s.expect(Locator.text("anthropic/claude-opus-5-5 · 1M ctx")).toExist()
      s.type(HtmlLocator.role("combobox", { name: "Filter models" }), "gpt sol")
      s.expect(Locator.text("Claude Opus 5.5")).toBeAbsent()
      s.click(HtmlLocator.role("option", { name: /GPT 5.6 Sol/ }))
      s.emitted(ModelPickerEvents.Chose({ value: "openai-codex/gpt-5.6-sol" }))
    }),
  )

  it.effect("the session switcher shows the current model without the launch default", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPicker, {
        ...props,
        value: "example/large",
        variant: "quiet",
        allowDefault: false,
      })
      s.resolve(
        LoadOmpModels,
        ModelPickerMessage.Loaded({ machine: "", models: catalog, error: null }),
      )
      s.click(HtmlLocator.role("button", { name: "Model: example/large" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealModelRow, Component.noop)
      s.expect(Locator.text("omp's own default model")).toBeAbsent()
      s.click(HtmlLocator.role("option", { name: /@slow/ }))
      s.emitted(ModelPickerEvents.Chose({ value: "@slow" }))
    }),
  )

  it.effect("says why when omp's list cannot be read, and still takes what is typed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPicker, props)
      s.resolve(
        LoadOmpModels,
        ModelPickerMessage.Loaded({ machine: "", models: [], error: "omp is not installed" }),
      )
      s.click(HtmlLocator.role("button", { name: "Model: @slow" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealModelRow, Component.noop)
      s.expect(Locator.text("Could not read omp's models: omp is not installed")).toExist()
      s.type(HtmlLocator.role("combobox", { name: "Filter models" }), "zai/glm-6")
      s.click(HtmlLocator.role("option", { name: /Use “zai\/glm-6”/ }))
      s.emitted(ModelPickerEvents.Chose({ value: "zai/glm-6" }))
    }),
  )
})

describe("Claude Code models", () => {
  const source = {
    kind: "claude" as const,
    scope: "local" as const,
    description: "Claude Code and gateway models",
    empty: "default",
    providers: [
      {
        name: "claude",
        api: "subscription" as const,
        baseUrl: "",
        key: "",
        models: [{ id: "opus", available: false }],
      },
      {
        name: "codex",
        api: "codex" as const,
        baseUrl: "",
        key: "",
        models: [
          { id: "gpt-6.3-astra" },
          { id: "gpt-6.2-sol", available: false },
          { id: "retired", gone: true },
        ],
      },
    ],
  }
  it.effect("finds a provider model by separate words and selects it with Enter", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPicker, { ...props, value: "", source })
      s.click(HtmlLocator.role("button", { name: "Model: default" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealModelRow, Component.noop)
      const filter = HtmlLocator.role("combobox", { name: "Filter models" })
      s.type(filter, "Codex 6.3 Astra")
      s.expect(HtmlLocator.role("option", { name: /codex\/gpt-6.3-astra/ })).toExist()
      s.keydown(filter, "Enter")
      s.emitted(ModelPickerEvents.Chose({ value: "codex/gpt-6.3-astra" }))
    }),
  )
  const ids = (scope: "local" | "gateway" | "sdk" | "claude", query = "") =>
    modelRows({ ...source, scope }, [], query).map((one) => one.value)
  it("limits gateway and subscription choices by endpoint and keeps custom IDs", () => {
    assert.deepStrictEqual(ids("gateway"), ["", "codex/gpt-6.3-astra"])
    assert.deepStrictEqual(ids("local", "codex/gpt-6.2-sol"), [])
    assert.deepStrictEqual(ids("claude"), ["", "fable", "sonnet", "haiku"])
    assert.deepStrictEqual(ids("sdk"), ["", "sonnet", "haiku"])
    assert.deepStrictEqual(ids("claude", "claude-opus-5-5"), ["claude-opus-5-5"])
  })
})

describe("omp model rows", () => {
  it("lists default, the roles, what only the config names, then the catalog", () => {
    const rows = modelRows(props.source, catalog, "")
    assert.deepStrictEqual(
      rows.map((row) => `${row.group}:${row.value}`),
      [
        ":",
        "Roles:@slow",
        "Configured:custom/mine",
        "anthropic:anthropic/claude-opus-5-5",
        "openai-codex:openai-codex/gpt-5.6-sol",
      ],
    )
  })

  it("narrows by every word, and offers an unlisted selector as typed, last", () => {
    const rows = modelRows(props.source, catalog, "anthropic opus")
    assert.deepStrictEqual(
      rows.map((row) => row.value),
      ["@slow", "anthropic/claude-opus-5-5", "anthropic opus"],
    )
    assert.deepStrictEqual(
      modelRows(props.source, catalog, "@slow").map((row) => row.value),
      ["@slow"],
    )
  })
})
