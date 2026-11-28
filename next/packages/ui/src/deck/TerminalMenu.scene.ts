import { HtmlCommand } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { bot, lassos, terminal, working } from "../domain/fleet.fixtures.ts"
import { type MenuItem, menuItems, TerminalMenu, TerminalMenuEvents } from "./TerminalMenu.ts"

const item = (name: string) => HtmlLocator.role("menuitem", { name })

const scene = (items: ReadonlyArray<MenuItem> = ["park", "close"]) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(TerminalMenu, { x: 40, y: 12, label: "tidy", items })
    // Focus goes into the menu as it opens, onto its first item.
    s.expectExact(HtmlCommand.Focus)
    s.resolve(HtmlCommand.Focus, { found: true })
    return s
  })

describe("a terminal's menu", () => {
  it("offers Park where Now does, Close for what lasso started, and nothing for a bot", () => {
    assert.deepStrictEqual(menuItems(terminal("t1", { labels: lassos })), ["park", "close"])
    assert.deepStrictEqual(menuItems({ ...working("t2"), labels: lassos }), ["close"])
    assert.deepStrictEqual(menuItems(terminal("t3")), [])
    assert.deepStrictEqual(menuItems(bot("stub", "t4")), [])
  })

  it.effect("opens at the pointer and says what each item does", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.expect(HtmlLocator.role("menu", { name: "tidy" }))
        .toHaveStyle({
          left: "min(40px, calc(100vw - 9rem))",
          top: "min(12px, calc(100dvh - 5rem))",
        })
        .click(item("Close"))
        .emitted(TerminalMenuEvents.Chose({ item: "close" }))
    }),
  )

  it.effect("the arrows move between the items and Enter picks one", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.keydown(item("Park"), "ArrowDown").expectDefaultPrevented().expectExact(HtmlCommand.Focus)
      s.resolve(HtmlCommand.Focus, { found: true })
        .keydown(item("Close"), "Enter")
        .expectDefaultPrevented()
        .emitted(TerminalMenuEvents.Chose({ item: "close" }))
    }),
  )

  it.effect("keeps its keys from the page behind it", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.keydown(item("Park"), "1").expectDefaultPrevented()
      assert.strictEqual(s.pending.length, 0)
    }),
  )

  it.effect("Escape, or the browser closing it, dismisses it", () =>
    Effect.gen(function* () {
      const s = yield* scene(["close"])
      s.keydown(item("Close"), "Escape").emitted(TerminalMenuEvents.Dismissed())
      s.fire(HtmlLocator.role("menu"), "toggle", {
        open: false,
        newState: "closed",
        oldState: "open",
      }).emitted(TerminalMenuEvents.Dismissed())
    }),
  )
})
