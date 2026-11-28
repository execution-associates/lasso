import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { NamingSettings } from "./client.ts"
import {
  LoadNaming,
  NamingPanel,
  NamingPanelEvents,
  NamingPanelMessage,
  namingSample,
  SaveNaming,
  TestNaming,
} from "./NamingPanel.ts"

const naming: NamingSettings = {
  model: "deepseek/v4-flash",
  fallback: "claude",
  agents: true,
  terminals: false,
}

const props = { known: ["deepseek/v4", "deepseek/v4-flash", "glm/5"] }

const button = (name: string) => HtmlLocator.role("button", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const toggle = (name: string) => HtmlLocator.role("switch", { name })

const loaded = (from: NamingSettings = naming) =>
  Effect.map(HtmlScene.make(NamingPanel, props), (s) =>
    s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming: from })),
  )

describe("NamingPanel", () => {
  it.effect("reads the settings and shows the model, what follows it and what is named", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NamingPanel, props)
      s.expect(Locator.text("Reading the naming settings…")).toExist()
      s.resolve(LoadNaming, NamingPanelMessage.SucceededLoadNaming({ naming }))
        .expect(combo("Ask first"))
        .toHaveValue("deepseek/v4-flash")
        .expect(combo("Ask first"))
        .toHaveText(/No model: the CLIs only.*deepseek\/v4.*glm\/5/s)
        .expect(combo("Then"))
        .toHaveValue("claude")
        .expect(toggle("New agents, from their prompt"))
        .toBeChecked()
        .expect(toggle("Terminals, from their command and folder"))
        .toBeChecked(false)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Names a sample prompt and shows how long it took.")
    }),
  )

  it.effect("each change saves the whole of the settings, and the section hears of it", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.change(combo("Ask first"), "glm/5").expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, { naming: { ...naming, model: "glm/5" } })
      s.resolve(
        SaveNaming,
        NamingPanelMessage.SucceededSaveNaming({ naming: { ...naming, model: "glm/5" } }),
      ).emitted(NamingPanelEvents.Noticed({ text: "Saved naming." }))
      s.click(toggle("Terminals, from their command and folder")).expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        naming: { ...naming, model: "glm/5", terminals: true },
      })
      s.resolve(
        SaveNaming,
        NamingPanelMessage.FailedSaveNaming({ reason: "no such model", absent: false }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("no such model")
      s.change(combo("Then"), "none").expectExact(SaveNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        naming: { ...naming, model: "glm/5", terminals: true, fallback: "none" },
      })
      s.expect(HtmlLocator.role("alert")).toBeAbsent()
      s.resolve(
        SaveNaming,
        NamingPanelMessage.FailedSaveNaming({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
    }),
  )

  it.effect("Test names the sample and shows the title and how long it took", () =>
    Effect.gen(function* () {
      const s = yield* loaded()
      s.click(button("Name a sample")).expectExact(TestNaming)
      assert.deepStrictEqual(s.pending[0]?.command.args, { prompt: namingSample })
      s.expect(button("Naming…"))
        .toBeDisabled()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Asking deepseek/v4-flash…")
      s.resolve(
        TestNaming,
        NamingPanelMessage.SucceededTestNaming({ title: "Per-tab file host", ms: 840 }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/"Per-tab file host".*deepseek\/v4-flash · 840 ms/s)
        .expect(button("Name a sample"))
        .toBeDisabled(false)
    }),
  )

  it.effect("with no model and no fallback, Test asks nobody", () =>
    Effect.gen(function* () {
      const s = yield* loaded({ ...naming, model: "", fallback: "none" })
      s.click(button("Name a sample"))
        .expectNone()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Nothing to ask: agents keep their default names.")
    }),
  )

  it.effect("says not available yet when the server has no naming settings", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NamingPanel, props)
      s.resolve(
        LoadNaming,
        NamingPanelMessage.FailedLoadNaming({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        .expect(combo("Ask first"))
        .toBeAbsent()
    }),
  )
})
