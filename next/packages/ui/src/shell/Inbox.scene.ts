import { Component } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "../App.ts"
import {
  AnswerAsk,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadSeen,
  LoadThreads,
  LoadUsage,
  RenderTexture,
} from "../commands.ts"
import { blocked } from "../domain/fleet.fixtures.ts"
import { ask } from "../domain/parley.fixtures.ts"
import { AppMessage } from "../messages.ts"
import { nowRoute } from "../routes.ts"
import { swipeOf } from "./Inbox.ts"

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
      .resolve(LoadModels, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    for (const command of [RenderTexture, LoadThreads])
      if (s.pending.some((run) => run.command.name === command.name))
        s.resolve(command, Component.noop)
    return s
  })

describe("the Inbox", () => {
  it.effect("opens from the footer and pages one card at a time by button, key and swipe", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: {
            core: "titan",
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
      s.expect(Locator.text("1 of 3")).toExist()
      s.expect(HtmlLocator.role("heading", { name: /monthly isb budget/ })).toExist()
      s.click(button("Next"))
      s.expect(Locator.text("2 of 3")).toExist()
      s.fireDocument("keydown", { key: "ArrowRight" })
      s.expect(Locator.text("3 of 3")).toExist()
      s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
      s.fireDocument("keydown", { key: "ArrowLeft" })
      s.expect(Locator.text("2 of 3")).toExist()
      // A swipe to the right goes back one.
      const card = HtmlLocator.role("heading", { name: /Postgres 17/ })
      s.fire(card, "pointerdown", { x: 100, y: 200 })
      s.fire(card, "pointerup", { x: 220, y: 210 })
      s.expect(Locator.text("1 of 3")).toExist()
      // The card's own keys answer the card on screen.
      s.fireDocument("keydown", { key: "1" }).expectHas(AnswerAsk)
      s.resolve(AnswerAsk, AppMessage.SettledAsk({ ask: { ...examples[0]!, state: "answered" } }))
      // Answering takes the card out; the next one comes into its place.
      s.expect(Locator.text("1 of 2")).toExist()
      s.fire(HtmlLocator.role("dialog"), "cancel")
      s.expect(Locator.text("1 of 2")).toBeAbsent()
    }),
  )

  it.effect("says so when nothing waits", () =>
    Effect.gen(function* () {
      const s = yield* scene([])
      s.click(button("Inbox: nothing waiting"))
      s.expect(Locator.text("Nothing is waiting on you.")).toExist()
    }),
  )

  it.effect("a swipe is a long, mostly sideways press", () =>
    Effect.sync(() => {
      assert.strictEqual(swipeOf({ x: 200, y: 0 }, { x: 100, y: 10 }), 1)
      assert.strictEqual(swipeOf({ x: 100, y: 0 }, { x: 200, y: 10 }), -1)
      assert.strictEqual(swipeOf({ x: 100, y: 0 }, { x: 130, y: 0 }), 0)
      assert.strictEqual(swipeOf({ x: 100, y: 0 }, { x: 180, y: 120 }), 0)
    }),
  )
})
