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
  pool: "",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  key: "DEEPSEEK_API_KEY",
  fallback: "claude",
  agents: true,
  terminals: false,
}
const none: NamingSettings = { ...naming, baseUrl: "", model: "", key: "" }

const button = (name: string) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const toggle = (name: string) => HtmlLocator.role("switch", { name })

const loaded = (from: NamingSettings = naming) =>
  Effect.map(HtmlScene.make(NamingPanel, { models: [], chains: {} }), (s) =>
    s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming: from })),
  )

describe("NamingPanel", () => {
  it.effect("reads the settings: the endpoint, its key's reference, its model, the fallback", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NamingPanel, { models: [], chains: {} })
      s.expect(Locator.text("Reading the naming settings…")).toExist()
      s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming }))
        .expect(field("Endpoint"))
        .toHaveValue("https://api.deepseek.com/v1")
        .expect(field("API key"))
        .toHaveValue("DEEPSEEK_API_KEY")
        .expect(combo("Endpoint model"))
        .toHaveValue("deepseek-chat")
        .expect(combo("Then"))
        .toHaveValue("claude")
        .expect(toggle("New agents, from their prompt"))
        .toBeChecked()
        .expect(button("Save endpoint"))
        .toBeDisabled()
    }),
  )

  it.effect("an endpoint is saved whole with Save, and removed with Remove", () =>
    Effect.gen(function* () {
      const s = yield* loaded(none)
      s.type(field("Endpoint"), "https://api.openai.com/v1")
        .type(field("API key"), "op://vault/openai/key")
        .type(combo("Endpoint model"), "gpt-5-mini")
        .click(button("Save endpoint"))
        .expectExact(SaveNaming)
      const saved = {
        ...none,
        baseUrl: "https://api.openai.com/v1",
        key: "op://vault/openai/key",
        model: "gpt-5-mini",
      }
      assert.deepStrictEqual(s.pending[0]?.command.args, { naming: saved })
      s.resolve(SaveNaming, NamingPanelMessage.SucceededSaveNaming({ naming: saved })).emitted(
        NamingPanelEvents.Noticed({ text: "Saved naming." }),
      )
      s.click(button("Remove endpoint")).expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, { naming: none })
      s.resolve(SaveNaming, NamingPanelMessage.SucceededSaveNaming({ naming: none })).emitted(
        NamingPanelEvents.Noticed({ text: "Saved naming." }),
      )
    }),
  )

  it.effect("List models asks the endpoint and offers what it lists", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(button("List models")).expectExact(ListNamingModels)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        baseUrl: naming.baseUrl,
        key: naming.key,
      })
      s.resolve(
        ListNamingModels,
        NamingPanelMessage.SucceededListModels({ models: ["deepseek-chat", "deepseek-reasoner"] }),
      )
        .expect(Locator.text("2 models listed; any id may be typed."))
        .toExist()
    }),
  )

  it.effect("a refused save is said, and the fallback and toggles save at once", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(toggle("Terminals, from their command and folder")).expectExact(SaveNaming)
      s.resolve(
        SaveNaming,
        NamingPanelMessage.FailedSaveNaming({ reason: "the key is a reference", absent: false }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the key is a reference")
      s.change(combo("Then"), "none").expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        naming: { ...naming, terminals: true, fallback: "none" },
      })
      s.resolve(
        SaveNaming,
        NamingPanelMessage.SucceededSaveNaming({
          naming: { ...naming, terminals: true, fallback: "none" },
        }),
      ).emitted(NamingPanelEvents.Noticed({ text: "Saved naming." }))
    }),
  )

  it.effect("Test names the sample and shows the title and how long it took", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(button("Name a sample")).expectExact(TestNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, { prompt: namingSample })
      s.expect(HtmlLocator.role("status")).toHaveText("Asking deepseek-chat…")
      s.resolve(
        TestNaming,
        NamingPanelMessage.SucceededTestNaming({ title: "Per-tab file host", ms: 840 }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/"Per-tab file host".*deepseek-chat · 840 ms/s)
    }),
  )

  it.effect("with no endpoint and no fallback, Test asks nobody", () =>
    Effect.gen(function* () {
      const s = yield* loaded({ ...none, fallback: "none" })
      s.click(button("Name a sample"))
        .expectNone()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Nothing to ask: agents keep their default names.")
    }),
  )

  it.effect(
    "a pool model is picked over the endpoint, which then hides, and its fallbacks are named",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(NamingPanel, {
          models: ["refuseless/glm-5.3", "codex/gpt-6.2-sol"],
          chains: { "refuseless/glm-5.3": ["codex/gpt-6.2-sol"] },
        })
        s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming }))
        s.change(combo("Model"), "refuseless/glm-5.3").expectExact(SaveNaming)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          naming: { ...naming, pool: "refuseless/glm-5.3" },
        })
        s.resolve(
          SaveNaming,
          NamingPanelMessage.SucceededSaveNaming({
            naming: { ...naming, pool: "refuseless/glm-5.3" },
          }),
        ).emitted(NamingPanelEvents.Noticed({ text: "Saved naming." }))
        s.expect(field("Endpoint")).toBeAbsent()
        s.expect(
          Locator.text(
            "Asked through lasso's gateway; its fallbacks: codex/gpt-6.2-sol, then claude -p.",
          ),
        ).toExist()
      }),
  )
})
