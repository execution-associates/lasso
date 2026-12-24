import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import type { Provider } from "@throne/protocol"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  type Fallbacks,
  FallbacksPanel,
  FallbacksPanelEvents,
  FallbacksPanelMessage,
  SaveFallbacks,
} from "./FallbacksPanel.ts"
import { poolOf } from "./pool.ts"
import {
  ProbeModels,
  ProvidersPanel,
  ProvidersPanelMessage,
  SaveProviders,
  SetAvailable,
} from "./ProvidersPanel.ts"
import {
  ListSubagents,
  SaveSubagent,
  SetSubagentProvider,
  SubagentsPanel,
  SubagentsPanelMessage,
} from "./SubagentsPanel.ts"

const claude: Provider = {
  name: "claude",
  baseUrl: "https://api.anthropic.com",
  api: "subscription",
  key: "",
  detected: true,
  models: [
    { id: "opus", available: true },
    { id: "haiku", available: false },
  ],
}
const codex: Provider = {
  name: "codex",
  baseUrl: "https://chatgpt.com/backend-api/codex",
  api: "codex",
  key: "",
  detected: true,
  models: [{ id: "gpt-6.2-sol", available: true }],
}
const refuseless: Provider = {
  name: "refuseless",
  baseUrl: "https://api.refuseless.ai/v1",
  api: "openai-chat",
  key: "op://vault/refuseless/credential",
  models: [{ id: "glm-5.3", contextWindow: 200_000, available: true }],
}
const providers = [claude, codex, refuseless]

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })

const fallbacks: Fallbacks = {
  policy: {
    triggers: {
      rateLimit: true,
      usageLimit: true,
      overloaded: true,
      stalled: true,
      authRefused: true,
      refusal: false,
    },
    retries: 2,
    afterwards: "return",
    restMinutes: 5,
  },
  chains: { "claude/opus": ["codex/gpt-6.2-sol", "refuseless/glm-5.3"] },
  rests: {},
  recent: [
    {
      at: 1_000_000 - 3_600_000,
      requested: "claude/opus",
      failed: "claude/opus",
      reason: "usageLimit",
      answered: "codex/gpt-6.2-sol",
    },
  ],
}

describe("Settings › Models", () => {
  it("the pool is every model switched on, the subscription's among them", () => {
    assert.deepStrictEqual(poolOf(providers), [
      "claude/opus",
      "codex/gpt-6.2-sol",
      "refuseless/glm-5.3",
    ])
  })

  it.effect(
    "providers: detected ones need nothing, an added one shows its endpoint, a model switches off",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProvidersPanel, { providers })
        s.expect(HtmlLocator.role("table", { name: "Providers" })).toHaveText(
          /Claude Code subscription.*Detected on this machine.*1 of 2 on.*ChatGPT \/ Codex.*Detected on this machine.*refuseless.*Added.*api\.refuseless\.ai/s,
        )
        s.expect(button("Edit claude")).toBeAbsent()
        s.click(button("Show claude's models"))
        s.click(HtmlLocator.role("checkbox", { name: "claude/haiku available" })).expectExact(
          SetAvailable,
        )
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          model: "claude/haiku",
          available: true,
        })
        s.resolve(
          SetAvailable,
          ProvidersPanelMessage.SucceededAvailable({ model: "claude/haiku", available: true }),
        ).emitted(
          SettingsSectionEvents.Changed({ what: "providers" }),
          SettingsSectionEvents.Noticed({ text: "claude/haiku is on" }),
        )
      }),
  )

  it.effect(
    "adding a provider reads its models from the endpoint, sends the saved ones whole, and switches off the unticked",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProvidersPanel, { providers })
        s.click(button("Add a provider"))
        s.type(field("Name"), "openrouter")
          .type(field("Endpoint"), "https://openrouter.ai/api/v1")
          .type(field("API key"), "env:OPENROUTER_API_KEY")
        s.click(button("Find its models")).expectExact(ProbeModels)
        assert.deepStrictEqual(s.pending[0]!.command.args, {
          baseUrl: "https://openrouter.ai/api/v1",
          api: "openai-chat",
          key: "env:OPENROUTER_API_KEY",
        })
        s.resolve(ProbeModels, ProvidersPanelMessage.SucceededFind({ ids: ["kimi-k3", "glm-5"] }))
        s.expect(Locator.text("2 of 2 on")).toExist()
        s.click(HtmlLocator.role("checkbox", { name: "glm-5" }))
        s.expect(Locator.text("1 of 2 on")).toExist()
        s.click(button("Add provider")).expectExact(SaveProviders)
        const args = s.pending[0]!.command.args as {
          providers: ReadonlyArray<Provider>
          off: ReadonlyArray<string>
        }
        assert.deepStrictEqual(
          args.providers.map((one) => one.name),
          ["refuseless", "openrouter"],
        )
        // Every model found is saved, so a refresh never offers the unticked one as new.
        assert.deepStrictEqual(args.providers[1]?.models, [{ id: "kimi-k3" }, { id: "glm-5" }])
        assert.deepStrictEqual(args.off, ["openrouter/glm-5"])
        s.resolve(
          SaveProviders,
          ProvidersPanelMessage.SucceededSave({ text: "Saved openrouter" }),
        ).emitted(
          SettingsSectionEvents.Changed({ what: "providers" }),
          SettingsSectionEvents.Noticed({ text: "Saved openrouter" }),
        )
      }),
  )

  it.effect("an endpoint with no model list falls back to ids by hand", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProvidersPanel, { providers })
      s.click(button("Add a provider"))
      s.type(field("Name"), "local")
        .type(field("Endpoint"), "http://127.0.0.1:8000/v1")
        .type(field("API key"), "env:LOCAL_KEY")
      s.click(button("Find its models"))
      s.resolve(
        ProbeModels,
        ProvidersPanelMessage.FailedFind({ reason: "127.0.0.1:8000 has no model list" }),
      )
      s.expect(Locator.text("127.0.0.1:8000 has no model list")).toExist()
      s.type(field("By hand"), "qwen-4, llama-5")
      s.click(button("Add provider")).expectExact(SaveProviders)
      const sent = (s.pending[0]!.command.args as { providers: ReadonlyArray<Provider> }).providers
      assert.deepStrictEqual(sent[1]?.models, [{ id: "qwen-4" }, { id: "llama-5" }])
      s.resolve(
        SaveProviders,
        ProvidersPanelMessage.SucceededSave({ text: "Saved local" }),
      ).emitted(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({ text: "Saved local" }),
      )
    }),
  )

  it.effect(
    "subagents: listed as throne:<name> with their fallbacks; one is added on a pool model",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SubagentsPanel, {
          providers: [],
          models: poolOf(providers),
          chains: fallbacks.chains,
        })
        s.resolve(
          ListSubagents,
          SubagentsPanelMessage.SucceededList({
            subagents: [
              {
                name: "opus-worker",
                model: "claude/opus",
                effort: "high",
                description: "Hard problems",
              },
            ],
          }),
        )
          .expect(HtmlLocator.role("table", { name: "Subagents" }))
          .toHaveText(
            /throne:opus-worker.*claude\/opus.*then codex\/gpt-6\.2-sol → refuseless\/glm-5\.3.*high.*Hard problems/s,
          )
        s.expect(HtmlLocator.role("switch")).toBeAbsent()
        s.click(button("Add a subagent"))
          .type(field("Name"), "glm")
          .change(combo("Model"), "refuseless/glm-5.3")
          .type(field("When to use it"), "Cheap research")
        s.click(button("Add subagent")).expectExact(SaveSubagent)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          draft: {
            name: "glm",
            model: "refuseless/glm-5.3",
            effort: "",
            description: "Cheap research",
          },
          was: null,
        })
        s.resolve(
          SaveSubagent,
          SubagentsPanelMessage.SucceededSave({ text: "Saved throne:glm" }),
        ).emitted(SettingsSectionEvents.Noticed({ text: "Saved throne:glm" }))
        s.resolve(ListSubagents, SubagentsPanelMessage.SucceededList({ subagents: [] }))
      }),
  )

  it.effect("subagents: offer a provider's models and customize a generated subagent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SubagentsPanel, {
        providers: ["codex", "refuseless"],
        models: poolOf(providers),
        chains: fallbacks.chains,
      })
      const manual = { name: "worker", model: "claude/opus" }
      const generated = { name: "codex-gpt-6-2-sol", model: "codex/gpt-6.2-sol", provider: "codex" }
      const offer = HtmlLocator.role("switch", { name: /Offer every codex model/ })
      s.resolve(ListSubagents, SubagentsPanelMessage.SucceededList({ subagents: [manual] }))
      s.expect(offer).toBeChecked(false)
      s.click(offer).expectExact(SetSubagentProvider)
      assert.deepStrictEqual(s.pending[0]?.command.args, { provider: "codex", on: true })
      s.expect(HtmlLocator.role("switch", { name: /Offer every refuseless model/ })).toBeDisabled()
      s.resolve(
        SetSubagentProvider,
        SubagentsPanelMessage.SucceededToggle({
          provider: "codex",
          on: true,
          providers: ["codex"],
          subagents: [manual, generated],
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Offering every codex model" }))
      s.expect(offer).toBeChecked()
      s.expect(Locator.text("from codex")).toExist()
      s.expect(button("Edit throne:worker")).toExist()
      s.expect(button("Remove throne:worker")).toExist()
      s.expect(button(`Remove throne:${generated.name}`)).toBeAbsent()
      s.click(button(`Customize throne:${generated.name}`))
        .type(field("When to use it"), "Code review")
        .click(button("Save"))
        .expectExact(SaveSubagent)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        draft: {
          name: generated.name,
          model: generated.model,
          effort: "",
          description: "Code review",
        },
        was: null,
      })
      const text = `Saved throne:${generated.name}`
      s.resolve(SaveSubagent, SubagentsPanelMessage.SucceededSave({ text })).emitted(
        SettingsSectionEvents.Noticed({ text }),
      )
      const custom = { name: generated.name, model: generated.model, description: "Code review" }
      s.resolve(
        ListSubagents,
        SubagentsPanelMessage.SucceededList({ providers: ["codex"], subagents: [manual, custom] }),
      )
      s.expect(button(`Remove throne:${custom.name}`)).toExist()
      s.click(offer).expectExact(SetSubagentProvider)
      assert.deepStrictEqual(s.pending[0]?.command.args, { provider: "codex", on: false })
      s.resolve(
        SetSubagentProvider,
        SubagentsPanelMessage.SucceededToggle({
          provider: "codex",
          on: false,
          providers: [],
          subagents: [manual, custom],
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Stopped offering codex models" }))
      s.expect(offer).toBeChecked(false)
      s.click(offer).expectExact(SetSubagentProvider)
      s.resolve(
        SetSubagentProvider,
        SubagentsPanelMessage.Failed({ reason: "Provider unavailable" }),
      )
      s.expect(Locator.text("Provider unavailable")).toExist()
      s.expect(offer).toBeChecked(false)
      s.expect(offer).toBeDisabled(false)
    }),
  )

  it.effect(
    "fallbacks: the policy, each chain with what happened recently, and a chain edited in order",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FallbacksPanel, {
          fallbacks,
          models: poolOf(providers),
          now: 1_000_000,
        })
        s.expect(HtmlLocator.role("table", { name: "Fallbacks" })).toHaveText(
          /claude\/opus.*codex\/gpt-6\.2-sol → refuseless\/glm-5\.3.*Once, last 1h ago: its usage limit, codex\/gpt-6\.2-sol answered/s,
        )
        s.click(button("Edit claude/opus's fallbacks"))
        s.click(button("Move refuseless/glm-5.3 up"))
        s.click(button("Save fallbacks")).expectExact(SaveFallbacks)
        const args = s.pending[0]?.command.args as { chains: Fallbacks["chains"] }
        assert.deepStrictEqual(args.chains, {
          "claude/opus": ["refuseless/glm-5.3", "codex/gpt-6.2-sol"],
        })
        const saved = { ...fallbacks, chains: args.chains }
        s.resolve(
          SaveFallbacks,
          FallbacksPanelMessage.SucceededSave({
            fallbacks: saved,
            text: "Saved claude/opus's fallbacks",
          }),
        ).emitted(
          FallbacksPanelEvents.Saved({ fallbacks: saved }),
          FallbacksPanelEvents.Noticed({ text: "Saved claude/opus's fallbacks" }),
        )
      }),
  )

  it.effect("a trigger switched saves the policy at once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FallbacksPanel, {
        fallbacks,
        models: poolOf(providers),
        now: 0,
      })
      s.click(HtmlLocator.role("checkbox", { name: "Rate limited" })).expectExact(SaveFallbacks)
      const args = s.pending[0]?.command.args as { policy: Fallbacks["policy"] }
      assert.strictEqual(args.policy.triggers.rateLimit, false)
      s.resolve(
        SaveFallbacks,
        FallbacksPanelMessage.SucceededSave({ fallbacks, text: "Saved the fallback policy" }),
      ).emitted(
        FallbacksPanelEvents.Saved({ fallbacks }),
        FallbacksPanelEvents.Noticed({ text: "Saved the fallback policy" }),
      )
      s.expect(
        Locator.text(
          "An answer under way is never switched: a fallback is only tried before any of it was sent.",
        ),
      ).toExist()
    }),
  )
})
