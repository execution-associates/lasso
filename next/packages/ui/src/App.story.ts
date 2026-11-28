import { Router } from "@effect/ui"
import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { App, AppMessage, stageOf } from "./App.ts"
import { blocked, bot, done, terminal } from "./domain/fleet.fixtures.ts"
import type { Fleet } from "./domain/fleet.ts"
import { AppRoute, botRoute, botsRoute, machinesRoute, nowRoute, terminalRoute } from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "titan",
  connected: true,
  terminals,
})

const story = (route: AppRoute = nowRoute) => Story.make(App, { route })
type AppStory = Effect.Success<ReturnType<typeof story>>

/**
 * Stands in for the Router: ends the one navigation the last step asked for
 * and reports its route, as the Router's Subscription does. Returns the URL.
 */
const follow = (s: AppStory, kind: typeof Router.Push | typeof Router.Replace = Router.Push) => {
  assert.strictEqual(s.pending.length, 1)
  const route = (s.pending[0]!.command.args as { readonly route: AppRoute }).route
  s.resolve(kind, "navigated").send(AppMessage.ChangedRoute({ route }))
  return AppRoute.print(route)
}

const parse = (url: string): AppRoute => Option.getOrThrow(AppRoute.parse(url))

const staged = (s: AppStory) => stageOf(s.model.route, s.model.fleet.terminals)

describe("App", () => {
  it.effect("every screen has a URL that parses back to it", () =>
    Effect.sync(() => {
      const urls = [
        [nowRoute, "/"],
        [terminalRoute("t7"), "/t/t7"],
        [terminalRoute("box/t7"), "/t/box/t7"],
        [botsRoute, "/bots"],
        [botRoute("stub"), "/bots/stub"],
        [machinesRoute, "/machines"],
      ] as const
      for (const [route, url] of urls) {
        assert.strictEqual(AppRoute.print(route), url)
        assert.deepStrictEqual(parse(url), route)
      }
      assert.strictEqual(parse("/nowhere/at/all")._tag, "NotFound")
    }),
  )

  it.effect("the URL the app opens at is the screen it shows", () =>
    Effect.gen(function* () {
      const s = yield* story(terminalRoute("box/t7"))
      assert.strictEqual(staged(s), "box/t7")
      // Nothing is known about the terminal until the fleet arrives, so it stays.
      s.expectNone()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("box/t7")) })).expectNone()
      assert.strictEqual(staged(s), "box/t7")
    }),
  )

  it.effect("a URL for a terminal the fleet does not have becomes Now's", () =>
    Effect.gen(function* () {
      const s = yield* story(terminalRoute("t404"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      assert.strictEqual(follow(s, Router.Replace), "/")
      assert.strictEqual(staged(s), null)
    }),
  )

  it.effect("an unknown URL becomes Now's", () =>
    Effect.gen(function* () {
      const s = yield* story(parse("/nowhere"))
      assert.strictEqual(follow(s, Router.Replace), "/")
    }),
  )

  it.effect("putting a terminal on stage changes the URL, and the URL marks it seen", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(done("t1", 5, { turn: 3 }), terminal("box/t2")),
        }),
      )
      assert.deepStrictEqual(s.model.seen, {})
      s.send(AppMessage.ClickedTerminal({ address: "t1" }))
      // Nothing moves until the Router says so.
      assert.strictEqual(staged(s), null)
      assert.strictEqual(follow(s), "/t/t1")
      assert.strictEqual(staged(s), "t1")
      assert.deepStrictEqual(s.model.seen, { t1: 3 })
      s.send(AppMessage.ClickedTerminal({ address: "box/t2" }))
      assert.strictEqual(follow(s), "/t/box/t2")
    }),
  )

  it.effect("Back and Forward arrive as routes and move the stage", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), terminal("t2")) }))
      s.send(AppMessage.ChangedRoute({ route: terminalRoute("t1") }))
      assert.strictEqual(staged(s), "t1")
      assert.deepStrictEqual(s.model.seen, { t1: 1 })
      s.send(AppMessage.ChangedRoute({ route: machinesRoute }))
      assert.strictEqual(staged(s), null)
      s.send(AppMessage.ChangedRoute({ route: terminalRoute("t2") }))
      assert.strictEqual(staged(s), "t2")
      s.expectNone()
    }),
  )

  it.effect("opening a card from Now marks it seen, and dismissing one stays on Now", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 6)) }))
      s.send(AppMessage.RequestedDismissNow({ address: "t2" })).expectNone()
      assert.strictEqual(s.model.route._tag, "Now")
      assert.deepStrictEqual(s.model.seen, { t2: 1 })
      s.send(AppMessage.RequestedOpenNow({ address: "t1" }))
      assert.strictEqual(follow(s), "/t/t1")
      assert.deepStrictEqual(s.model.seen, { t1: 1, t2: 1 })
    }),
  )

  it.effect("a fleet without the terminal on stage returns to Now", () =>
    Effect.gen(function* () {
      const s = yield* story(terminalRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t2")) }))
      s.expectNone()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t2")) }))
      assert.strictEqual(follow(s, Router.Replace), "/")
    }),
  )

  it.effect("a terminal on stage that is no longer live returns to Now", () =>
    Effect.gen(function* () {
      const s = yield* story(terminalRoute("t1"))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { live: false })) }))
      assert.strictEqual(follow(s, Router.Replace), "/")
    }),
  )

  it.effect(
    "the next key goes to a question first, then to finished work, and marks each seen",
    () =>
      Effect.gen(function* () {
        const s = yield* story()
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("d1", 1), blocked("b1", 9)) }))
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(follow(s), "/t/b1")
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(follow(s), "/t/d1")
        assert.deepStrictEqual(s.model.seen, { b1: 0, d1: 1 })
        // The question is still open, so it is next again.
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(follow(s), "/t/b1")
        s.send(AppMessage.PressedNowKey())
        assert.strictEqual(follow(s), "/")
      }),
  )

  it.effect("a bot's terminal opens on the bot's page", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(bot("stub", "t5", blocked("t5", 1))) }))
      s.send(AppMessage.PressedNextKey())
      assert.strictEqual(follow(s), "/bots/stub")
      assert.strictEqual(staged(s), "t5")
      // It is on stage there, so the next key has nowhere else to go.
      s.send(AppMessage.PressedNextKey()).expectNone()
    }),
  )

  it.effect("a started agent goes on stage once the fleet lists it", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.StartedAgentNow({ address: "t9" })).expectNone()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t9")) }))
      assert.strictEqual(s.model.awaiting, null)
      assert.strictEqual(follow(s), "/t/t9")
    }),
  )

  it.effect("a lost fleet stream keeps the terminals and says it is not connected", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.LostFleet())
      assert.strictEqual(s.model.fleet.connected, false)
      assert.strictEqual(s.model.fleet.terminals.length, 1)
    }),
  )
})
