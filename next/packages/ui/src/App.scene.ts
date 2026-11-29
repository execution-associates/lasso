import { Component } from "@effect/ui"
import { PaintChrome } from "./shell/chrome.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "./App.ts"
import {
  AnswerQuestion,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadChanges,
  LoadMachines,
  LoadModels,
  LoadProviders,
  LoadParked,
  LoadProjects,
  LoadUiState,
  LoadSeen,
  LoadTranscript,
  LoadUsage,
  MarkSeen,
  SaveUiState,
  RenderTexture,
} from "./commands.ts"
import { blocked, done, lassos, terminal, working } from "./domain/fleet.fixtures.ts"
import type { Fleet } from "./domain/fleet.ts"
import { AppMessage } from "./messages.ts"
import { agentRoute, nowRoute, settingsRoute } from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "devbox",
  connected: true,
  terminals,
})
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const scene = (route = nowRoute) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route, now: 0 })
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
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    // The page root painted in the theme (the iOS status bar strip).
    s.expectMount(PaintChrome({ color: "#1b0a2c", scheme: "dark" }))
    return s
  })

describe("Settings › Appearance › Text", () => {
  it.effect("offers the chat's and the terminal's text, with the heavier defaults", () =>
    Effect.gen(function* () {
      const s = yield* scene(settingsRoute("appearance"))
      s.expect(HtmlLocator.role("region", { name: "Text" }))
        .toExist()
        .expect(HtmlLocator.role("slider", { name: "Bold weight" }))
        .toHaveValue("700")
        .expect(HtmlLocator.role("slider", { name: "Line length" }))
        .toHaveValue("72")
        .expect(button("Reset terminal text"))
        .toExist()
    }),
  )
})

describe("the app on screen", () => {
  it.effect(
    "Now says what needs the person in one sentence, the cards, then done, working and quiet",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              blocked("t1", 1, "answer: Tea or coffee? (Tea · Coffee)"),
              done("t2", 2, { labels: lassos }),
              working("t3"),
              terminal("t4", { labels: lassos }),
            ),
          }),
        )
        s.expect(Locator.text("One")).toExist()
        s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
        s.expect(HtmlLocator.role("region", { name: "Done since you looked" })).toExist()
        s.expect(button("Park all done")).toExist()
        s.click(button(/Coffee/)).expectHas(AnswerQuestion)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === AnswerQuestion.name)?.command.args,
          {
            terminal: "t1",
            choice: 2,
            expect: "answer: Tea or coffee? (Tea · Coffee)",
          },
        )
        s.resolve(AnswerQuestion, Component.noop)
      }),
  )

  it.effect(
    "an agent's page is one row of header over its terminal, and Split asks the server for a shell",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(terminal("t1", { title: "Per-tab host", program: "bash" })),
          }),
        )
        s.expect(HtmlLocator.role("heading", { name: "Per-tab host" })).toExist()
        s.expect(button(/Split/)).toExist()
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
      }),
  )

  it.effect(
    "the rail lists agents by priority, each naming its project, and the word at the head flips them to grouped",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("idle", { title: "Idle one", labels: lassos, cwd: "/work/api" }),
              { ...working("busy"), title: "Busy one", labels: lassos },
              { ...blocked("asks", 5), title: "Asking one", labels: lassos },
            ),
          }),
        )
        const flat = HtmlLocator.role("region", { name: "By priority" })
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.expect(flat).toHaveText(/api/)
        s.click(button("Agents by priority; list them by project")).expectHas(SaveUiState)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SaveUiState.name)?.command.args,
          { agentOrder: "grouped" },
        )
        s.resolve(SaveUiState, Component.noop)
        s.expect(flat).toBeAbsent()
        s.expect(button("Agents by project; list them by priority")).toExist()
      }),
  )
})
