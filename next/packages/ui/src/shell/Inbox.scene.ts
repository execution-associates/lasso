import { Component } from "@effect/ui"
import { PaintChrome } from "./chrome.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "../App.ts"
import {
  AnswerAsk,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadProviders,
  LoadParked,
  LoadProjects,
  LoadUiState,
  LoadSeen,
  LoadThreads,
  LoadUsage,
  RenderTexture,
} from "../commands.ts"
import { blocked } from "../domain/fleet.fixtures.ts"
import { ask } from "../domain/chat.fixtures.ts"
import { AppMessage } from "../messages.ts"
import { nowRoute } from "../routes.ts"
import { Dialog } from "@effect/ui-kit"
import { InboxCarousel } from "./Inbox.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

// The examples scripts/example-asks.sh files on a real lasso.
const examples = [
  ask("budget", 0, {
    bot: "eba",
    category: "money",
    question: "Raise the exa org's monthly isb budget from $200 to $350?",
    options: [
      { id: "raise", label: "Raise to $350" },
      { id: "cap", label: "Keep $200, stop previews" },
      { id: "later", label: "Ask me Monday" },
    ],
  }),
  ask("deploy", 120, {
    bot: "eba",
    question: "Redeploy the staging api stack with the new Postgres 17 image?",
    options: [
      { id: "yes", label: "Redeploy" },
      { id: "no", label: "Not now" },
    ],
  }),
]

const scene = (asks = examples) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route: nowRoute, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LoadedAsks({ asks, now: 0 }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    for (const command of [RenderTexture, LoadThreads])
      if (s.pending.some((run) => run.command.name === command.name))
        s.resolve(command, Component.noop)
    // The page root painted in the theme (the iOS status bar strip).
    s.expectMount(PaintChrome({ color: "#1b0a2c", scheme: "dark" }))
    return s
  })

describe("the Inbox", () => {
  it.effect(
    "opens from the footer and pages one card at a time by button, key and swipe, and closes on a press outside",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: {
              core: "devbox",
              connected: true,
              terminals: [
                blocked(
                  "t1",
                  Date.parse("2026-11-28T11:00:00Z"),
                  "answer: Tea or coffee? (Tea · Coffee)",
                ),
              ],
            },
          }),
        )
        s.click(button("Inbox: 3 waiting"))
        s.expectMount(InboxCarousel({ index: 0 }))
        s.expect(Locator.text("1 of 3")).toExist()
        s.expect(HtmlLocator.role("heading", { name: /monthly isb budget/ })).toExist()
        s.click(button("Next"))
        s.expect(Locator.text("2 of 3")).toExist()
        s.fireDocument("keydown", { key: "ArrowRight" })
        s.expect(Locator.text("3 of 3")).toExist()
        s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
        s.fireDocument("keydown", { key: "ArrowLeft" })
        s.expect(Locator.text("2 of 3")).toExist()
        // The carousel follows the model, and a swipe it settles is the model's.
        s.expectMount(InboxCarousel({ index: 1 }))
        s.mounted(InboxCarousel, 0)
        s.expect(Locator.text("1 of 3")).toExist()
        // The card's own keys answer the card on screen.
        s.fireDocument("keydown", { key: "1" }).expectHas(AnswerAsk)
        s.resolve(AnswerAsk, AppMessage.SettledAsk({ ask: { ...examples[0]!, state: "answered" } }))
        // Answering takes the card out; the next one comes into its place.
        s.expect(Locator.text("1 of 2")).toExist()
        // A press outside it, as Escape and its close button do, asks the dialog to close.
        s.childEmit(Dialog, "inbox", { _tag: "RequestedClose", reason: "outside-press" })
        s.expect(Locator.text("1 of 2")).toBeAbsent()
      }),
  )

  it.effect("says nothing waits only once the fleet has answered", () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.click(button("Inbox: nothing waiting"))
      // The asks are in, the fleet is not yet: waiting, not "nothing".
      s.expect(Locator.text("Loading what is waiting on you…")).toExist()
      s.expect(Locator.text("Nothing is waiting on you.")).toBeAbsent()
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({ fleet: { core: "devbox", connected: true, terminals: [] } }),
      )
      s.expect(Locator.text("Nothing is waiting on you.")).toExist()
    }),
  )
})
