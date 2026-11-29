import { Picker, PickerEvents } from "../ui/Picker.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { NamingSettings } from "./client.ts"
import {
  ListNamingModels,
  LoadNaming,
  NamingPanel,
  NamingPanelEvents,
  NamingPanelMessage,
  namingSample,
  SaveNaming,
  TestNaming,
} from "./NamingPanel.ts"

const naming: NamingSettings = {
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  key: "DEEPSEEK_API_KEY",
  fallback: "claude",
  agents: true,
  terminals: true,
}
const none: NamingSettings = { ...naming, baseUrl: "", model: "", key: "" }

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const toggle = (name: string) => HtmlLocator.role("switch", { name })

/** Loaded; an endpoint's models are listed as the panel opens. */
const loaded = (from: NamingSettings = naming) =>
  Effect.map(HtmlScene.make(NamingPanel, {}), (s) => {
    s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming: from }))
    if (from.baseUrl !== "")
      s.resolve(
        ListNamingModels,
        NamingPanelMessage.SucceededListModels({ models: ["deepseek-chat", "deepseek-reasoner"] }),
      )
    return s
  })

describe("NamingPanel", () => {
  it.effect("reads the settings as today's lasso's Internal AI: endpoint, key, model, state", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NamingPanel, {})
      s.expect(Locator.text("Reading the naming settings…")).toExist()
      s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming }))
      // The endpoint's models are listed as it opens.
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        baseUrl: naming.baseUrl,
        key: naming.key,
      })
      s.resolve(
        ListNamingModels,
        NamingPanelMessage.SucceededListModels({ models: ["deepseek-chat", "deepseek-reasoner"] }),
      )
        .expect(field("Endpoint"))
        .toHaveValue("https://api.deepseek.com/v1")
        .expect(field("API key"))
        .toHaveValue("DEEPSEEK_API_KEY")
        .expect(toggle("Auto-title new agents and terminals"))
        .toBeChecked()
        .expect(button("2 models"))
        .toExist()
        .expect(Locator.text("ready"))
        .toExist()
    }),
  )

  it.effect("each field saves when it loses focus, and only when it changed", () =>
    Effect.gen(function* () {
      const s = yield* loaded(none)
      s.expect(Locator.text("off")).toExist()
      s.blur(field("Endpoint")).expectNone()
      s.type(field("Endpoint"), "http://127.0.0.1:8080/v1").blur(field("Endpoint"))
      const withEndpoint = { ...none, baseUrl: "http://127.0.0.1:8080/v1" }
      // Saved, and its models listed.
      s.expectHas(SaveNaming).expectHas(ListNamingModels)
      assert.deepStrictEqual(
        s.pending.find((one) => one.command.name === SaveNaming.name)?.command.args,
        { naming: withEndpoint },
      )
      s.resolve(SaveNaming, NamingPanelMessage.SucceededSaveNaming({ naming: withEndpoint }))
        .emitted(NamingPanelEvents.Noticed({ text: "Saved naming." }))
        .resolve(ListNamingModels, NamingPanelMessage.SucceededListModels({ models: ["qwen-4"] }))
      s.expect(Locator.text("choose a model")).toExist()
      // The picker offers every listed model; choosing one saves it at once.
      s.childEmit(Picker, "naming-model", PickerEvents.Chose({ value: "qwen-4" }))
      s.expectExact(SaveNaming)
      s.resolve(
        SaveNaming,
        NamingPanelMessage.SucceededSaveNaming({ naming: { ...withEndpoint, model: "qwen-4" } }),
      ).emitted(NamingPanelEvents.Noticed({ text: "Saved naming." }))
      s.expect(Locator.text("ready")).toExist()
    }),
  )

  it.effect("one switch names agents and terminals together; a refused save is said", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(toggle("Auto-title new agents and terminals")).expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        naming: { ...naming, agents: false, terminals: false },
      })
      s.resolve(
        SaveNaming,
        NamingPanelMessage.FailedSaveNaming({ reason: "the key is a reference", absent: false }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the key is a reference")
    }),
  )

  it.effect("Test names the sample and shows the title, who named it and how long it took", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(button("Test")).expectExact(TestNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, { prompt: namingSample })
      s.resolve(
        TestNaming,
        NamingPanelMessage.SucceededTestNaming({
          title: "Per-tab file host",
          ms: 840,
          source: "model",
        }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/"Per-tab file host".*deepseek-chat · 840 ms/s)
      s.click(button("Test"))
      s.resolve(
        TestNaming,
        NamingPanelMessage.SucceededTestNaming({
          title: "Per-tab host",
          ms: 4100,
          source: "codex",
        }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/"Per-tab host".*codex · 4\.1 s/s)
    }),
  )
})
