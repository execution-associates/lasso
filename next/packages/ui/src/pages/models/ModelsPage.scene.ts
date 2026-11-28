import { Component } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { draftOf, type ModelsDraft, settingsOf } from "../../domain/models.ts"
import {
  FocusChainRow,
  LoadModels,
  ModelsPage,
  ModelsPageMessage,
  SaveModels,
} from "./ModelsPage.ts"

const settings = {
  gateway: { url: "https://gw.example" },
  profiles: {
    default: { session: ["opus", "deepseek/v4", "glm/5"], subagent: ["haiku"], fast: [] },
    cheap: { session: ["deepseek/v4"], subagent: [], fast: [] },
  },
  active: "default",
  agents: [{ name: "scout", model: "deepseek/v4", description: "Looks things up." }],
}

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const chain = (name: string) => HtmlLocator.role("list", { name })
const save = button("Save")

const page = (from: unknown = settings) =>
  Effect.map(HtmlScene.make(ModelsPage, {}), (s) =>
    s.resolve(LoadModels, ModelsPageMessage.SucceededLoadModels({ draft: draftOf(from) })),
  )

/** The body the pending save would send. */
const sent = (s: Effect.Success<ReturnType<typeof page>>) =>
  settingsOf((s.pending[0]!.command.args as { readonly draft: ModelsDraft }).draft)

describe("ModelsPage", () => {
  it.effect(
    "shows the profile in force, each chain in order, the subagent types and the gateway",
    () =>
      Effect.gen(function* () {
        const s = yield* page()
        s.expect(combo("Profile in force"))
          .toHaveValue("default")
          .expect(chain("default: Session"))
          .toHaveText(/First.*opus.*Then.*deepseek\/v4.*Then.*glm\/5/s)
          .expect(HtmlLocator.role("region", { name: "Profile default" }))
          .toHaveText(/Small and fast.*No model, so this stays as Claude Code has it\./s)
          .expect(field("Subagent 1 name"))
          .toHaveValue("scout")
          .expect(field("Subagent 1 description"))
          .toHaveValue("Looks things up.")
          .expect(field("Gateway URL"))
          .toHaveValue("https://gw.example")
      }),
  )

  it.effect(
    "Alt+Up on a row moves it, keeps the keyboard on it, and the save sends the new order",
    () =>
      Effect.gen(function* () {
        const s = yield* page()
        const row = (index: number) =>
          Locator.inside(chain("default: Session"), Locator.attr("data-index", String(index)))
        s.keydown(row(2), "ArrowUp", { alt: true }).expectExact(FocusChainRow)
        assert.isTrue(s.defaultPrevented)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          profile: "default",
          chain: "session",
          index: 1,
        })
        s.resolve(FocusChainRow, Component.noop)
          .expect(chain("default: Session"))
          .toHaveText(/opus.*glm\/5.*deepseek\/v4/s)
        // The buttons do the same, one place at a time; the first has nowhere higher to go.
        s.expect(button("Move opus up"))
          .toBeDisabled()
          .click(button("Move opus down"))
          .expect(chain("default: Session"))
          .toHaveText(/glm\/5.*opus.*deepseek\/v4/s)
        // The top row has nowhere to go.
        s.keydown(row(0), "ArrowUp", { alt: true }).expectNone()
        s.click(save).expectExact(SaveModels)
        assert.deepStrictEqual(sent(s).profiles.default?.session, ["glm/5", "opus", "deepseek/v4"])
        assert.deepStrictEqual(sent(s), {
          ...settings,
          profiles: {
            ...settings.profiles,
            default: { ...settings.profiles.default, session: ["glm/5", "opus", "deepseek/v4"] },
          },
        })
        s.resolve(SaveModels, ModelsPageMessage.SucceededSaveModels({ draft: draftOf(sent(s)) }))
          .expect(HtmlLocator.role("status"))
          .toHaveText("Saved. Sessions pick this up at their next turn.")
      }),
  )

  it.effect("a model is added by typing any id, offered the ones already named, and removed", () =>
    Effect.gen(function* () {
      const s = yield* page()
      // A field with suggestions is a combobox: any id can be typed into it.
      const add = combo("Model to add to cheap: Subagents")
      for (const id of ["opus", "deepseek/v4", "glm/5", "haiku"]) {
        s.expect(Locator.inside(Locator.tag("datalist"), Locator.attr("value", id))).toExist()
      }
      s.type(add, " made-up/model-9 ")
        .submit(add)
        .expect(chain("cheap: Subagents"))
        .toHaveText(/First.*made-up\/model-9/s)
        .expect(add)
        .toHaveValue("")
      // One already in the chain is not added again.
      s.type(add, "made-up/model-9").submit(add)
      s.click(Locator.inside(chain("cheap: Session"), button("Remove deepseek/v4"))).click(save)
      assert.deepStrictEqual(sent(s).profiles.cheap, {
        session: [],
        subagent: ["made-up/model-9"],
        fast: [],
      })
      s.resolve(SaveModels, ModelsPageMessage.FailedSaveModels({ reason: "no" }))
    }),
  )

  it.effect("the profile in force cannot be deleted; another one asks once and goes", () =>
    Effect.gen(function* () {
      const s = yield* page()
      s.expect(button("Delete default"))
        .toBeDisabled()
        .expect(HtmlLocator.role("region", { name: "Profile default" }))
        .toHaveText(/In force/)
      s.click(button("Delete cheap")).expectNone()
      s.click(button("Keep")).click(button("Delete cheap")).click(button("Delete"))
      s.expect(HtmlLocator.role("region", { name: "Profile cheap" })).toBeAbsent()
      // Once another profile is in force, the old one can go.
      s.type(field("New profile"), "Night Shift")
        .click(button("Add profile"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/lowercase letters, digits and hyphens/)
      s.type(field("New profile"), "night")
        .click(button("Add profile"))
        .change(combo("Profile in force"), "night")
        .expect(button("Delete night"))
        .toBeDisabled()
        .click(button("Delete default"))
        .click(button("Delete"))
        .click(save)
      assert.deepStrictEqual(sent(s).profiles, {
        night: { session: [], subagent: [], fast: [] },
      })
      assert.strictEqual(sent(s).active, "night")
      s.resolve(SaveModels, ModelsPageMessage.FailedSaveModels({ reason: "no" }))
    }),
  )

  it.effect("the server's refusal is shown in its own words, and the draft stays", () =>
    Effect.gen(function* () {
      const s = yield* page()
      s.type(field("Gateway URL"), "http://gw.example").click(save)
      assert.strictEqual(sent(s).gateway.url, "http://gw.example")
      s.resolve(
        SaveModels,
        ModelsPageMessage.FailedSaveModels({ reason: "the gateway is https, or on loopback" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the gateway is https, or on loopback")
        .expect(HtmlLocator.role("status"))
        .toBeAbsent()
        .expect(field("Gateway URL"))
        .toHaveValue("http://gw.example")
    }),
  )

  it.effect(
    "subagent types are rows of name, model and description, and keep what the screen does not edit",
    () =>
      Effect.gen(function* () {
        const s = yield* page({
          ...settings,
          agents: [{ ...settings.agents[0], effort: "low" }],
        })
        s.click(button("Add a subagent type"))
          .type(field("Subagent 2 name"), "writer")
          .type(combo("Subagent 2 model"), "glm/5")
          .click(button("Add a subagent type"))
          .type(field("Subagent 1 description"), "Finds things.")
          .click(save)
        assert.deepStrictEqual<unknown>(sent(s).agents, [
          { name: "scout", model: "deepseek/v4", description: "Finds things.", effort: "low" },
          { name: "writer", model: "glm/5" },
        ])
        s.resolve(SaveModels, ModelsPageMessage.FailedSaveModels({ reason: "no" }))
        s.click(button("Remove subagent 1")).expect(field("Subagent 1 name")).toHaveValue("writer")
      }),
  )

  it.effect("settings that cannot be read say why", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelsPage, {})
      s.resolve(LoadModels, ModelsPageMessage.FailedLoadModels({ reason: "lasso did not answer" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("lasso did not answer")
        .expect(save)
        .toBeAbsent()
    }),
  )
})
