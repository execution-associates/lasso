import { Component } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import type { Provider } from "@lasso/protocol"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { draftOf, type ModelsDraft, settingsOf } from "../domain/models.ts"
import { SettingsSectionEvents } from "./events.ts"
import {
  FocusChainRow,
  LoadModels,
  ModelsSection,
  ModelsSectionMessage,
  SaveModels,
} from "./ModelsSection.ts"
import { NamingPanel, NamingPanelEvents } from "./NamingPanel.ts"

const settings = {
  gateway: { url: "https://gw.example" },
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
  key: "op://titan/deepseek/key",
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
const chain = (name: string) => HtmlLocator.role("list", { name })
const profile = (name: string) => HtmlLocator.role("article", { name: `Profile ${name}` })

const saved = [
  SettingsSectionEvents.Changed({ what: "models" }),
  SettingsSectionEvents.Noticed({
    text: "Saved the models. Sessions pick this up at their next turn.",
  }),
] as const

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
    "shows each profile with its chains in order, who uses it, the subagent types, the gateway and the providers",
    () =>
      Effect.gen(function* () {
        const s = yield* section()
        s.expect(profile("default"))
          .toHaveText(/default.*Default.*Used by jessica/s)
          .expect(profile("cheap"))
          .toHaveText(/Make default.*Used by stub/s)
          .expect(chain("default: Session"))
          .toHaveText(/1.*opus.*2.*deepseek\/v4.*3.*glm\/5/s)
          .expect(profile("default"))
          .toHaveText(/Fast.*None, so this stays as Claude Code has it\./s)
          .expect(field("Subagent 1 name"))
          .toHaveValue("scout")
          .expect(field("Subagent 1 description"))
          .toHaveValue("Looks things up.")
          .expect(field("Gateway URL"))
          .toHaveValue("https://gw.example")
          .expect(HtmlLocator.role("table", { name: "deepseek models" }))
          .toHaveText(/v4.*1M.*64K.*Yes/s)
      }),
  )

  it.effect("Make default saves at once, and the shell hears of it", () =>
    Effect.gen(function* () {
      const s = yield* section()
      s.click(button("Make cheap the default")).expectExact(SaveModels)
      assert.strictEqual(sent(s).active, "cheap")
      s.resolve(SaveModels, ModelsSectionMessage.SucceededSaveModels({ draft: draftOf(sent(s)) }))
        .emitted(...saved)
        .expect(profile("cheap"))
        .toHaveText(/Default/)
    }),
  )

  it.effect("Alt+Up on a row moves it, keeps the keyboard on it, and saves the new order", () =>
    Effect.gen(function* () {
      const s = yield* section()
      const row = (index: number) =>
        Locator.inside(chain("default: Session"), Locator.attr("data-index", String(index)))
      s.keydown(row(2), "ArrowUp", { alt: true }).expectExact(SaveModels, FocusChainRow)
      assert.isTrue(s.defaultPrevented)
      assert.deepStrictEqual(sent(s).profiles.default?.session, ["opus", "glm/5", "deepseek/v4"])
      s.resolve(FocusChainRow, Component.noop)
        .expect(chain("default: Session"))
        .toHaveText(/opus.*glm\/5.*deepseek\/v4/s)
      // The buttons do the same, one place at a time; the first has nowhere higher to go.
      s.expect(button("Move opus up")).toBeDisabled().click(button("Move opus down"))
      s.expect(chain("default: Session")).toHaveText(/glm\/5.*opus.*deepseek\/v4/s)
      // The top row has nowhere to go, and nothing more is sent.
      s.keydown(row(0), "ArrowUp", { alt: true })
      assert.strictEqual(s.pending.length, 2)
      // The first answer comes while the second save is on its way: the screen keeps the newer order.
      s.resolve(SaveModels, ModelsSectionMessage.SucceededSaveModels({ draft: draftOf(settings) }))
        .expect(chain("default: Session"))
        .toHaveText(/glm\/5.*opus.*deepseek\/v4/s)
      assert.deepStrictEqual(sent(s), {
        ...settings,
        profiles: {
          ...settings.profiles,
          default: { ...settings.profiles.default, session: ["glm/5", "opus", "deepseek/v4"] },
        },
      })
      s.resolve(
        SaveModels,
        ModelsSectionMessage.SucceededSaveModels({ draft: draftOf(sent(s)) }),
      ).emitted(...saved)
    }),
  )

  it.effect(
    "a model is added by typing any id, offered the providers' and the ones named, and removed",
    () =>
      Effect.gen(function* () {
        const s = yield* section()
        const add = combo("Add a model to cheap: Subagents")
        for (const id of ["deepseek/v4", "opus", "glm/5", "haiku"]) {
          s.expect(Locator.inside(Locator.tag("datalist"), Locator.attr("value", id))).toExist()
        }
        s.type(add, " made-up/model-9 ").submit(add).expectExact(SaveModels)
        assert.deepStrictEqual(sent(s).profiles.cheap?.subagent, ["made-up/model-9"])
        s.expect(chain("cheap: Subagents"))
          .toHaveText(/1.*made-up\/model-9/s)
          .expect(add)
          .toHaveValue("")
        s.resolve(
          SaveModels,
          ModelsSectionMessage.SucceededSaveModels({ draft: draftOf(sent(s)) }),
        ).emitted(...saved)
        s.click(Locator.inside(chain("cheap: Session"), button("Remove deepseek/v4"))).expectExact(
          SaveModels,
        )
        assert.deepStrictEqual(sent(s).profiles.cheap?.session, [])
        s.resolve(SaveModels, ModelsSectionMessage.FailedSaveModels({ reason: "no" }))
      }),
  )

  it.effect("the default profile cannot be deleted; another one asks once and goes", () =>
    Effect.gen(function* () {
      const s = yield* section()
      s.expect(button("Delete default")).toBeAbsent()
      s.click(button("Delete cheap")).expectNone()
      s.click(button("Keep")).click(button("Delete cheap")).click(button("Delete"))
      s.expectExact(SaveModels)
      assert.deepStrictEqual(Object.keys(sent(s).profiles), ["default"])
      s.expect(profile("cheap")).toBeAbsent()
      s.resolve(SaveModels, ModelsSectionMessage.FailedSaveModels({ reason: "no" }))
      s.type(field("New profile"), "Night Shift")
        .click(button("Add profile"))
        .expectNone()
        .expect(Locator.inside(Locator.tag("form"), HtmlLocator.role("alert")))
        .toHaveText(/lowercase letters, digits and hyphens/)
      s.type(field("New profile"), "night").click(button("Add profile")).expectExact(SaveModels)
      assert.deepStrictEqual(sent(s).profiles.night, { session: [], subagent: [], fast: [] })
      s.resolve(SaveModels, ModelsSectionMessage.FailedSaveModels({ reason: "no" }))
    }),
  )

  it.effect("the server's refusal is shown in its own words, and the draft stays", () =>
    Effect.gen(function* () {
      const s = yield* section()
      s.type(field("Gateway URL"), "http://gw.example").expectNone()
      s.change(field("Gateway URL"), "http://gw.example").expectExact(SaveModels)
      assert.strictEqual(sent(s).gateway.url, "http://gw.example")
      s.resolve(
        SaveModels,
        ModelsSectionMessage.FailedSaveModels({ reason: "the gateway is https, or on loopback" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the gateway is https, or on loopback")
        .expect(field("Gateway URL"))
        .toHaveValue("http://gw.example")
    }),
  )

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
