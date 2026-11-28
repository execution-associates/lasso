import { Story } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App, AppMessage } from "./App.ts"
import { blocked, done, terminal } from "./domain/fleet.fixtures.ts"
import type { Fleet } from "./domain/fleet.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "titan",
  connected: true,
  terminals,
})

describe("App", () => {
  it.effect("putting a terminal on stage marks it seen", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(
        AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5, { turn: 3 }), terminal("t2")) }),
      )
      assert.deepStrictEqual(s.model.seen, {})
      s.send(AppMessage.ClickedTerminal({ address: "t1" }))
      assert.strictEqual(s.model.focused, "t1")
      assert.deepStrictEqual(s.model.seen, { t1: 3 })
    }),
  )

  it.effect("opening a card from Now marks it seen, and dismissing one stays on Now", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("t1", 5), done("t2", 6)) }))
      s.send(AppMessage.RequestedDismissNow({ address: "t2" }))
      assert.strictEqual(s.model.focused, null)
      assert.deepStrictEqual(s.model.seen, { t2: 1 })
      s.send(AppMessage.RequestedOpenNow({ address: "t1" }))
      assert.strictEqual(s.model.focused, "t1")
      assert.deepStrictEqual(s.model.seen, { t1: 1, t2: 1 })
    }),
  )

  it.effect("a fleet without the terminal on stage returns to Now", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t2")) }))
      s.send(AppMessage.ClickedTerminal({ address: "t1" }))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t2")) }))
      assert.strictEqual(s.model.focused, "t1")
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t2")) }))
      assert.strictEqual(s.model.focused, null)
    }),
  )

  it.effect("a terminal on stage that is no longer live returns to Now", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.ClickedTerminal({ address: "t1" }))
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { live: false })) }))
      assert.strictEqual(s.model.focused, null)
    }),
  )

  it.effect(
    "the next key goes to a question first, then to finished work, and marks each seen",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(App, {})
        s.send(AppMessage.ChangedFleet({ fleet: fleetOf(done("d1", 1), blocked("b1", 9)) }))
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(s.model.focused, "b1")
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(s.model.focused, "d1")
        assert.deepStrictEqual(s.model.seen, { b1: 0, d1: 1 })
        // The question is still open, so it is next again.
        s.send(AppMessage.PressedNextKey())
        assert.strictEqual(s.model.focused, "b1")
        s.send(AppMessage.PressedNowKey())
        assert.strictEqual(s.model.focused, null)
      }),
  )

  it.effect("a started agent goes on stage once the fleet lists it", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.StartedAgentNow({ address: "t9" }))
      assert.strictEqual(s.model.focused, null)
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1"), terminal("t9")) }))
      assert.strictEqual(s.model.focused, "t9")
      assert.strictEqual(s.model.awaiting, null)
    }),
  )

  it.effect("a lost fleet stream keeps the terminals and says it is not connected", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(App, {})
      s.send(AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1")) }))
      s.send(AppMessage.LostFleet())
      assert.strictEqual(s.model.fleet.connected, false)
      assert.strictEqual(s.model.fleet.terminals.length, 1)
    }),
  )
})
