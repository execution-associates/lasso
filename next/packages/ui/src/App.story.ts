import { Router } from "@effect/ui"
import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import {
  App,
  AppMessage,
  CloseFromStrip,
  LoadAsks,
  LoadSeen,
  MarkSeen,
  ParkFromStrip,
  seenOf,
  stageOf,
  waitingOf,
} from "./App.ts"
import { blocked, bot, done, lassos, terminal } from "./domain/fleet.fixtures.ts"
import { type Fleet, queue } from "./domain/fleet.ts"
import { ask, at, epoch } from "./domain/parley.fixtures.ts"
import {
  accessRoute,
  AppRoute,
  botFaceRoute,
  botRoute,
  botThreadRoute,
  botsRoute,
  machinesRoute,
  modelsRoute,
  nowRoute,
  terminalRoute,
} from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "titan",
  connected: true,
  terminals,
})

/** The app once the server has said what was seen, which is nothing unless the test says so. */
const story = (route: AppRoute = nowRoute, seen: Record<string, number> = {}) =>
  Effect.map(Story.make(App, { route }), (s) =>
    // No parley unless the test brings one, so nothing but the seen marks is read.
    s
      .resolve(LoadSeen, AppMessage.SucceededLoadSeen({ marks: 0, seen }))
      .resolve(LoadAsks, AppMessage.FailedLoadAsks({ absent: true })),
  )
type AppStory = Effect.Success<ReturnType<typeof story>>

type Mark = { readonly terminal: string; readonly turn: number }

/** The marks on their way to the server, oldest first. */
const marksOf = (s: AppStory): ReadonlyArray<Mark> =>
  s.pending
    .filter((run) => run.command.name === MarkSeen.name)
    .map((run) => run.command.args as Mark)

/** Stands in for the server: keeps each mark on its way and answers with all it holds. */
const land = (s: AppStory) => {
  for (const mark of marksOf(s)) {
    s.resolve(
      MarkSeen,
      AppMessage.SucceededMarkSeen({
        ...mark,
        seen: { ...s.model.seen, [mark.terminal]: mark.turn },
      }),
    )
  }
  return s
}

/**
 * Stands in for the Router: ends the one navigation the last step asked for
 * and reports its route, as the Router's Subscription does. Returns the URL.
 */
const follow = (s: AppStory, kind: typeof Router.Push | typeof Router.Replace = Router.Push) => {
  assert.strictEqual(s.pending.length, 1)
  const route = (s.pending[0]!.command.args as { readonly route: AppRoute }).route
  s.resolve(kind, "navigated").send(AppMessage.ChangedRoute({ route }))
  land(s)
  return AppRoute.print(route)
}

const parse = (url: string): AppRoute => Option.getOrThrow(AppRoute.parse(url))

/** The terminals in the Now queue, as the strip counts them. */
const waiting = (s: AppStory) =>
  queue(s.model.fleet.terminals, seenOf(s.model)).map((terminal) => terminal.address)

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
        [botFaceRoute("stub", "threads"), "/bots/stub/threads"],
        [botFaceRoute("stub", "jobs"), "/bots/stub/jobs"],
        [botThreadRoute("stub", "t_9"), "/bots/stub/threads/t_9"],
        [accessRoute, "/access"],
        [machinesRoute, "/machines"],
        [modelsRoute, "/models"],
      ] as const
      for (const [route, url] of urls) {
        assert.strictEqual(AppRoute.print(route), url)
        assert.deepStrictEqual(parse(url), route)
      }
      assert.strictEqual(parse("/nowhere/at/all")._tag, "NotFound")
      // A bot's page has four faces and no others.
      assert.strictEqual(parse("/bots/stub/secrets")._tag, "NotFound")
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
      assert.deepStrictEqual(land(s).model.seen, { t1: 1 })
      s.send(AppMessage.ChangedRoute({ route: machinesRoute }))
      assert.strictEqual(staged(s), null)
      s.send(AppMessage.ChangedRoute({ route: terminalRoute("t2") }))
      assert.strictEqual(staged(s), "t2")
      land(s).expectNone()
    }),
  )

  it.effect("opening a card from Now marks it seen, and dismissing one stays on Now", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 6)) }))
      s.send(AppMessage.RequestedDismissNow({ address: "t2" })).expectExact(MarkSeen)
      assert.strictEqual(s.model.route._tag, "Now")
      assert.deepStrictEqual(land(s).model.seen, { t2: 1 })
      s.send(AppMessage.RequestedOpenNow({ address: "t1" }))
      assert.strictEqual(follow(s), "/t/t1")
      assert.deepStrictEqual(s.model.seen, { t1: 1, t2: 1 })
    }),
  )

  it.effect("a mark made on another device hides the card here at the next read", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 6)) }))
      assert.deepStrictEqual(waiting(s), ["t1", "t2"])
      assert.include(s.subscriptions, 'seen:"15 seconds"')
      s.subscription('seen:"15 seconds"', AppMessage.TickedSeen()).expectExact(LoadSeen)
      s.resolve(LoadSeen, AppMessage.SucceededLoadSeen({ marks: 0, seen: { t2: 1 } }))
      assert.deepStrictEqual(waiting(s), ["t1"])
      // A newer turn of the same terminal is not seen yet.
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 9, { turn: 2 })) }))
      assert.deepStrictEqual(waiting(s), ["t1", "t2"])
    }),
  )

  it.effect("the marks the server already holds are there from the start", () =>
    Effect.gen(function* () {
      const s = yield* story(nowRoute, { t1: 1 })
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5)) }))
      assert.deepStrictEqual(waiting(s), [])
      // Seen already, so opening it has nothing to tell the server.
      s.send(AppMessage.RequestedDismissNow({ address: "t1" })).expectNone()
    }),
  )

  it.effect("a dismissed card goes at once and comes back only if the server refuses", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 6)) }))
      s.send(AppMessage.RequestedDismissNow({ address: "t1" })).expectExact(MarkSeen)
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "t1", turn: 1 })
      // Gone before the server has said anything.
      assert.deepStrictEqual(waiting(s), ["t2"])
      s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 1 }))
      assert.deepStrictEqual(waiting(s), ["t1", "t2"])
      s.send(AppMessage.RequestedDismissNow({ address: "t1" }))
      assert.deepStrictEqual(waiting(land(s)), ["t2"])
      assert.deepStrictEqual(s.model.marking, {})
    }),
  )

  it.effect("a read asked for before a mark landed does not bring the card back", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5)) }))
      s.subscription('seen:"15 seconds"', AppMessage.TickedSeen()).keepPending(LoadSeen)
      s.send(AppMessage.RequestedDismissNow({ address: "t1" }))
      land(s).resolve(LoadSeen, AppMessage.SucceededLoadSeen({ marks: 0, seen: {} }))
      assert.deepStrictEqual(waiting(s), [])
    }),
  )

  it.effect("the marks are not read while the page is out of view, and are on the way back", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedVisibility({ visible: false })).expectNone()
      assert.notInclude(s.subscriptions, 'seen:"15 seconds"')
      s.send(AppMessage.ChangedVisibility({ visible: true })).expectExact(LoadSeen)
      s.resolve(LoadSeen, AppMessage.FailedLoadSeen())
      assert.include(s.subscriptions, 'seen:"15 seconds"')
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

  it.effect("a resumed agent goes on stage once the fleet lists its new terminal", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.ResumedAgentNow({ address: "t12" })).expectNone()
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t12")) }))
      assert.strictEqual(follow(s), "/t/t12")
    }),
  )

  it.effect("a resumed agent that ended at once is not waited for", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.ResumedAgentNow({ address: "t12" }))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t12", { live: false })) }))
      assert.strictEqual(s.model.awaiting, null)
      s.expectNone()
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

  it.effect("a lasso with no parley has no asks, says nothing and never asks again", () =>
    Effect.gen(function* () {
      const s = yield* story()
      assert.strictEqual(s.model.parley, "absent")
      assert.deepStrictEqual(s.model.asks, [])
      assert.notInclude(s.subscriptions, 'asks:"live"')
      s.subscription('seen:"15 seconds"', AppMessage.TickedSeen()).expectExact(LoadSeen)
      s.resolve(LoadSeen, AppMessage.SucceededLoadSeen({ marks: 0, seen: {} }))
    }),
  )

  it.effect("open asks count in the queue, live from parley's stream", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, { route: nowRoute })
      s.resolve(LoadSeen, AppMessage.SucceededLoadSeen({ marks: 0, seen: {} })).resolve(
        LoadAsks,
        AppMessage.SucceededLoadAsks({ asks: [ask("a1", 1)], now: epoch }),
      )
      assert.include(s.subscriptions, 'asks:"live"')
      assert.strictEqual(waitingOf(s.model), 1)
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(blocked("t1", 5)) }))
      assert.strictEqual(waitingOf(s.model), 2)
      s.subscription('asks:"live"', AppMessage.ChangedAsk({ ask: ask("a2", 2), now: epoch }))
      assert.strictEqual(waitingOf(s.model), 3)
      // Answered on the phone: the stream says so, and the card goes here too.
      s.subscription(
        'asks:"live"',
        AppMessage.ChangedAsk({
          ask: ask("a1", 1, { state: "answered", revision: 2 }),
          now: epoch,
        }),
      )
      assert.deepStrictEqual(
        s.model.asks.map((one) => one.id),
        ["a2"],
      )
      // A dropped ask stays for its undo, and counts for nothing.
      const dropped = ask("a2", 2, { state: "dropped", revision: 2, reopen_until: at(90) })
      s.send(AppMessage.SettledAskNow({ ask: dropped }))
      assert.deepStrictEqual(s.model.asks, [dropped])
      assert.strictEqual(waitingOf(s.model), 1)
      // A stream that opened again reads the asks again.
      s.subscription('asks:"live"', AppMessage.OpenedParleyStream()).expectExact(LoadAsks)
      s.resolve(LoadAsks, AppMessage.SucceededLoadAsks({ asks: [], now: epoch + 120_000 }))
      assert.deepStrictEqual(s.model.asks, [])
    }),
  )

  it.effect("opening an ask's thread goes to the bot's page", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(AppMessage.RequestedOpenThreadNow({ bot: "stub", thread: "t_9" }))
      assert.strictEqual(follow(s), "/bots/stub/threads/t_9")
      assert.strictEqual(stageOf(s.model.route, [bot("stub", "t3")]), "t3")
    }),
  )

  it.effect("a chip's menu parks or closes, and says only what is worth a line", () =>
    Effect.gen(function* () {
      const s = yield* story()
      s.send(
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { labels: lassos }),
            terminal("box/t2", { labels: lassos }),
          ),
        }),
      )
      s.send(AppMessage.OpenedStripMenu({ address: "t1", x: 10, y: 20 }))
      assert.deepStrictEqual(s.model.menu, { address: "t1", x: 10, y: 20, n: 1 })
      // A word from a menu that is no longer open changes nothing.
      s.send(AppMessage.DismissedStripMenu({ n: 0 }))
      assert.isNotNull(s.model.menu)
      s.send(AppMessage.ChoseStripMenu({ address: "t1", item: "park", n: 1 })).expectExact(
        ParkFromStrip,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, { terminal: "t1", n: 1 })
      assert.isNull(s.model.menu)
      s.resolve(ParkFromStrip, AppMessage.FailedStripAction({ n: 1, reason: "it is working" }))
      assert.deepStrictEqual(s.model.stripNotice, { text: "it is working", error: true, n: 1 })
      // The line goes by itself after a while.
      s.subscription("strip-notice:1", AppMessage.TickedStripNotice({ n: 1 }))
      assert.isNull(s.model.stripNotice)
      s.send(AppMessage.OpenedStripMenu({ address: "box/t2", x: 0, y: 0 }))
      s.send(AppMessage.ChoseStripMenu({ address: "box/t2", item: "close", n: 2 })).expectExact(
        CloseFromStrip,
      )
      s.resolve(CloseFromStrip, AppMessage.SucceededCloseStrip({ n: 2, kept: "it has changes" }))
      assert.deepStrictEqual(s.model.stripNotice, {
        text: "Worktree kept: it has changes",
        error: false,
        n: 2,
      })
      // Escape or a click elsewhere closes a menu with nothing done.
      s.send(AppMessage.OpenedStripMenu({ address: "t1", x: 0, y: 0 }))
      assert.isNull(s.model.stripNotice)
      s.send(AppMessage.DismissedStripMenu({ n: 3 })).expectNone()
      assert.isNull(s.model.menu)
    }),
  )
})
