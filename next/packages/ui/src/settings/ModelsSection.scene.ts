import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import type { Provider } from "@lasso/protocol"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { draftOf, type ModelsDraft, settingsOf } from "../domain/models.ts"
import { SettingsSectionEvents } from "./events.ts"
import { LoadModels, ModelsSection, ModelsSectionMessage, SaveModels } from "./ModelsSection.ts"
import { NamingPanel, NamingPanelEvents } from "./NamingPanel.ts"

const settings = {
  profiles: {
    default: { session: ["opus", "deepseek/v4", "glm/5"], subagent: ["haiku"], fast: [] },
    cheap: { session: ["deepseek/v4"], subagent: [], fast: [] },
  },
  active: "default",
  agents: [{ name: "scout", model: "deepseek/v4", description: "Looks things up." }],
}

const deepseek: Provider = {
  name: "deepseek",
  baseUrl: "https://api.deepseek.com",
  api: "openai-chat",
  key: "op://vault/deepseek/key",
  models: [{ id: "v4", contextWindow: 1_000_000, maxOutputTokens: 65536, reasoning: true }],
}

const props = {
  providers: [deepseek],
  bots: [
    { name: "jessica", profile: null },
    { name: "stub", profile: "cheap" },
  ],
}

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const profile = (name: string) => HtmlLocator.role("article", { name: `Profile ${name}` })

const section = (from: unknown = settings) =>
  Effect.map(HtmlScene.make(ModelsSection, props), (s) =>
    s.resolve(LoadModels, ModelsSectionMessage.SucceededLoadModels({ draft: draftOf(from) })),
  )

/** The body the oldest pending save would send. */
const sent = (s: Effect.Success<ReturnType<typeof section>>) =>
  settingsOf(
    (
      s.pending.find((one) => one.command.name === "settings/SaveModels")!.command.args as {
        readonly draft: ModelsDraft
      }
    ).draft,
  )

describe("ModelsSection", () => {
  it.effect(
    "subagent types are rows of name, model and description, saved when a field is left, keeping what the screen does not edit",
    () =>
      Effect.gen(function* () {
        const s = yield* section({
          ...settings,
          agents: [{ ...settings.agents[0], effort: "low" }],
        })
        s.click(button("Add a subagent type"))
          .type(field("Subagent 2 name"), "writer")
          .type(combo("Subagent 2 model"), "glm/5")
          .type(field("Subagent 1 description"), "Finds things.")
          .expectNone()
          .change(field("Subagent 1 description"), "Finds things.")
          .expectExact(SaveModels)
        assert.deepStrictEqual<unknown>(sent(s).agents, [
          { name: "scout", model: "deepseek/v4", description: "Finds things.", effort: "low" },
          { name: "writer", model: "glm/5" },
        ])
        s.resolve(SaveModels, ModelsSectionMessage.FailedSaveModels({ reason: "no" }))
        s.click(button("Remove subagent 1")).expectExact(SaveModels)
        s.expect(field("Subagent 1 name")).toHaveValue("writer")
        s.resolve(SaveModels, ModelsSectionMessage.FailedSaveModels({ reason: "no" }))
      }),
  )

  it.effect("the Naming panel sits among the Models panels, and its notices reach the shell", () =>
    Effect.gen(function* () {
      const s = yield* section()
      s.childEmit(NamingPanel, NamingPanelEvents.Noticed({ text: "Saved naming." })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved naming." }),
      )
    }),
  )

  it.effect("settings that cannot be read say why", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelsSection, props)
      s.resolve(
        LoadModels,
        ModelsSectionMessage.FailedLoadModels({ reason: "lasso did not answer" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("lasso did not answer")
        .expect(profile("default"))
        .toBeAbsent()
    }),
  )
})
