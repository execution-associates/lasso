import { EdgeBack } from "../ui/EdgeBack.ts"
import { PlayBackdrop } from "../ui/MovingBackdrop.ts"
import { LoadJobRuns } from "../jobs/live.ts"
import { LoadNeedsMe, LoadPlan } from "../plan/commands.ts"
import { Component } from "@effect/ui"
import { Menu, MenuEvents } from "@effect/ui-kit"
import { AnswerPastes } from "../now/answerFiles.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "../App.ts"
import {
  CopyText,
  LoadAppearance,
  ThemeMenuChoice,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSeen,
  LoadUiState,
  LoadUsage,
  LoadMeeting,
  RenderTexture,
} from "../commands.ts"
import { AppMessage } from "../messages.ts"
import { settingsRoute } from "../routes.ts"
import { PaintChrome } from "../shell/chrome.ts"
import { pageMotion } from "../shell/navigation.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const appearance = Effect.gen(function* () {
  const s = yield* HtmlScene.make(App, { route: settingsRoute("appearance", "themes"), now: 0 })
  s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
    .resolve(LoadAsks, AppMessage.LostAsks({ absent: true }))
    .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
    .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
    .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
    .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
    .resolve(LoadModels, Component.noop)
    .resolve(LoadProviders, Component.noop)
    .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
    .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
    .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
    .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    .resolve(LoadPlan, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
    .resolve(LoadNeedsMe, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
    .resolve(LoadJobRuns, AppMessage.LoadedJobRuns({ live: [], failed: 0 }))
  if (s.pending.some((run) => run.command.name === RenderTexture.name))
    s.resolve(RenderTexture, Component.noop)
  s.expectMount(PaintChrome({ color: "#15101d", scheme: "dark" }))
  s.expectMount(AnswerPastes({}))
  s.expectMount(EdgeBack())
  s.expectMount(PlayBackdrop())
  s.expectMount(pageMotion(settingsRoute("appearance", "themes")))
  return s
})

describe("Settings › Appearance: a theme for an agent", () => {
  it.effect("copies the theme JSON Schema, then says so", () =>
    Effect.gen(function* () {
      const s = yield* appearance
      s.click(button("Copy theme schema")).expectExact(CopyText)
      const args = s.pending.find((run) => run.command.name === CopyText.name)?.command.args as {
        text: string
      }
      const schema = JSON.parse(args.text) as Record<string, unknown>
      assert.strictEqual(schema.$schema, "https://json-schema.org/draft/2020-12/schema")
      assert.strictEqual(schema.title, "Throne theme")
      s.resolve(CopyText, AppMessage.Answered({ text: "Copied the theme schema.", error: false }))
      s.expect(Locator.text("Copied the theme schema.")).toExist()
      // The box beside it holds the same schema, to copy by hand without a clipboard.
      s.expect(HtmlLocator.role("textbox", { name: "The theme JSON Schema" })).toExist()
    }),
  )

  it.effect("copies a theme as JSON naming the schema it meets", () =>
    Effect.gen(function* () {
      const s = yield* appearance
      // A theme card's menu (its right click, or its ⋯): Copy as JSON.
      s.fire(button(/Execution Associates.*Dark/), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "copy" })).expectExact(ThemeMenuChoice)
      s.resolve(
        ThemeMenuChoice,
        AppMessage.CopiedTheme({ what: "theme", id: "execution-associates" }),
      )
      s.expectExact(CopyText)
      const args = s.pending.find((run) => run.command.name === CopyText.name)?.command.args as {
        text: string
      }
      const theme = JSON.parse(args.text) as Record<string, unknown>
      assert.ok(String(theme.$schema).endsWith("/api/theme/schema.json"))
      assert.strictEqual(theme.id, "execution-associates")
      s.resolve(CopyText, AppMessage.Answered({ text: "Copied.", error: false }))
    }),
  )

  it.effect("a theme card's click puts it in use for its scheme and says when it shows", () =>
    Effect.gen(function* () {
      const s = yield* appearance
      // Mode is System and this device is dark: a light theme is in use for light.
      s.click(button(/Orange County AI.*Light/))
      s.expect(Locator.text("Orange County AI is in use whenever this device is light.")).toExist()
      // Each restyle redraws the grain; nothing to check in it here.
      for (const _ of [0, 1])
        if (s.pending.some((run) => run.command.name === RenderTexture.name))
          s.resolve(RenderTexture, Component.noop)
      s.click(button(/Execution Associates.*Dark/))
      s.expect(Locator.text("Execution Associates is in use.")).toExist()
      if (s.pending.some((run) => run.command.name === RenderTexture.name))
        s.resolve(RenderTexture, Component.noop)
    }),
  )
})
