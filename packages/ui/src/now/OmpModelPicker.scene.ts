import { Component } from "@effect/ui"
import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  LoadOmpModels,
  OmpModelEvents,
  OmpModelMessage,
  OmpModelPicker,
  RevealOmpModelRow,
  ompModelRows,
} from "./OmpModelPicker.ts"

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
  machine: "",
  value: "@slow",
  configured: ["@slow", "openai-codex/gpt-5.6-sol", "custom/mine"],
  aliases: { "@slow": "anthropic/claude-opus-5-5" },
}

describe("omp's model picker", () => {
  it.effect("opens a dialog over the machine's catalog, filters it and takes a pick", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OmpModelPicker, props)
      // Read as the field appears, before anyone opens it.
      s.resolve(
        LoadOmpModels,
        OmpModelMessage.Loaded({ machine: "", models: catalog, error: null }),
      )
      s.click(HtmlLocator.role("button", { name: "Model: @slow" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealOmpModelRow, Component.noop)
      s.expect(Locator.text("2 models")).toExist()
      s.expect(Locator.text("anthropic/claude-opus-5-5 · 1M ctx")).toExist()
      s.type(HtmlLocator.role("combobox", { name: "Filter models" }), "gpt sol")
      s.expect(Locator.text("Claude Opus 5.5")).toBeAbsent()
      s.click(HtmlLocator.role("option", { name: /GPT 5.6 Sol/ }))
      s.emitted(OmpModelEvents.Chose({ value: "openai-codex/gpt-5.6-sol" }))
    }),
  )

  it.effect(
    "the session switcher shows the selected model and offers no empty launch default",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OmpModelPicker, {
          ...props,
          value: "example/large",
          variant: "quiet",
          allowDefault: false,
        })
        s.resolve(
          LoadOmpModels,
          OmpModelMessage.Loaded({ machine: "", models: catalog, error: null }),
        )
        s.click(HtmlLocator.role("button", { name: "Model: example/large" }))
        s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealOmpModelRow, Component.noop)
        s.expect(Locator.text("omp's own default model")).toBeAbsent()
        s.click(HtmlLocator.role("option", { name: /@slow/ }))
        s.emitted(OmpModelEvents.Chose({ value: "@slow" }))
      }),
  )

  it.effect("says why when omp's list cannot be read, and still takes what is typed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OmpModelPicker, props)
      s.resolve(
        LoadOmpModels,
        OmpModelMessage.Loaded({ machine: "", models: [], error: "omp is not installed" }),
      )
      s.click(HtmlLocator.role("button", { name: "Model: @slow" }))
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(RevealOmpModelRow, Component.noop)
      s.expect(Locator.text("Could not read omp's models: omp is not installed")).toExist()
      s.type(HtmlLocator.role("combobox", { name: "Filter models" }), "zai/glm-6")
      s.click(HtmlLocator.role("option", { name: /Use “zai\/glm-6”/ }))
      s.emitted(OmpModelEvents.Chose({ value: "zai/glm-6" }))
    }),
  )
})

describe("ompModelRows", () => {
  it("lists default, the roles, what only the config names, then the catalog", () => {
    const rows = ompModelRows(props.configured, props.aliases, catalog, "")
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
    const rows = ompModelRows(props.configured, props.aliases, catalog, "anthropic opus")
    assert.deepStrictEqual(
      rows.map((row) => row.value),
      ["@slow", "anthropic/claude-opus-5-5", "anthropic opus"],
    )
    assert.deepStrictEqual(
      ompModelRows(props.configured, props.aliases, catalog, "@slow").map((row) => row.value),
      ["@slow"],
    )
  })
})
