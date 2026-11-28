import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { bot, lassos, terminal } from "../domain/fleet.fixtures.ts"
import { Strip } from "./Strip.ts"

const Message = UiSchema.TaggedEnum({
  Clicked: { what: Schema.String },
  OpenedMenu: { address: Schema.String, x: Schema.Number, y: Schema.Number },
})

/** The strip on its own, with whatever it was last asked for in its Model. */
const Harness = Html.component({
  name: "StripHarness",
  props: Schema.Struct({
    connected: Schema.Boolean,
    notice: Schema.NullOr(Schema.Struct({ text: Schema.String, error: Schema.Boolean })),
  }),
  model: Schema.String,
  message: Message,
}).make({
  init: () => "",
  update: {
    Clicked: (_, { what }) => what,
    OpenedMenu: (_, { address, x, y }) => `menu ${address} at ${x},${y}`,
  },
  view: (h, said) =>
    h.div.children(
      h.p.children(said),
      Strip(h, {
        terminals: [
          terminal("t1", { labels: lassos, cwd: "/home/stephan" }),
          terminal("box/t2", { cwd: "/home/dev/next" }),
          bot("stub", "t3"),
        ],
        focused: null,
        here: "now",
        waiting: 0,
        connected: h.props.connected,
        notice: h.props.notice,
        onNow: Message.Clicked({ what: "now" }),
        onTerminal: (address) => Message.Clicked({ what: address }),
        onMenu: (address, x, y) => Message.OpenedMenu({ address, x, y }),
      }),
    ),
})

const chip = (name: string) => HtmlLocator.role("button", { name })

describe("the strip", () => {
  it.effect("names groups by folder, ~ for a home, and another machine's by it too", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Harness, { connected: true, notice: null })
      s.expect(Locator.text("~"))
        .toExist()
        .expect(Locator.text("box · next"))
        .toExist()
        .expect(Locator.text("bots"))
        .toExist()
    }),
  )

  it.effect("a right click opens a chip's menu only when it has something to offer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Harness, { connected: true, notice: null })
      s.fire(chip("t1"), "contextmenu", { x: 4, y: 9 }).expectDefaultPrevented()
      s.expect(Locator.text("menu t1 at 4,9")).toExist()
      // Not lasso's to end, and a bot is stopped from its page: the browser keeps its menu.
      for (const name of ["box/t2", "stub"]) {
        s.fire(chip(name), "contextmenu", { x: 4, y: 9 }).expectIgnored()
        assert.isFalse(s.defaultPrevented)
      }
    }),
  )

  it.effect("says nothing at its end while connected, and says when it is not", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Harness, { connected: true, notice: null })
      s.expect(HtmlLocator.role("status")).toHaveText("")
      const down = yield* HtmlScene.make(Harness, { connected: false, notice: null })
      down.expect(HtmlLocator.role("status")).toHaveText("herdr-core is not connected")
      const noted = yield* HtmlScene.make(Harness, {
        connected: true,
        notice: { text: "it is working", error: true },
      })
      noted
        .expect(HtmlLocator.role("status"))
        .toHaveText("it is working")
        .expect(HtmlLocator.role("status"))
        .toHaveAttribute("class", "strip-status strip-status-down")
    }),
  )
})
