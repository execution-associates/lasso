import { Component } from "@effect/ui"
import { AnswerPastes } from "./answerFiles.ts"
import { Menu, MenuEvents } from "@effect/ui-kit"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Bot, Terminal } from "@lasso/protocol"
import { App } from "../App.ts"
import { tileState } from "./BotGrid.ts"
import {
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSeen,
  LoadThreads,
  LoadUiState,
  LoadUsage,
  LoadMeeting,
  RenderTexture,
} from "../commands.ts"
import { ask } from "../domain/chat.fixtures.ts"
import { bot as botTerminal, terminal, working } from "../domain/fleet.fixtures.ts"
import type { Ask } from "../domain/chat.ts"
import { AppMessage } from "../messages.ts"
import { nowRoute } from "../routes.ts"
import { PaintChrome } from "../shell/chrome.ts"
import { NowCarousel } from "../shell/Inbox.ts"

const spec = (name: string, fields: Partial<Bot> = {}): Bot => ({
  name,
  folder: `/home/you/bots/${name}`,
  machine: null,
  model: null,
  profile: null,
  channel: null,
  channels: [],
  args: [],
  ownMcpOnly: true,
  autostart: true,
  held: false,
  terminal: null,
  status: null,
  ...fields,
})

// The person's order, which is not the alphabet's.
const bots: ReadonlyArray<Bot> = [
  spec("jessica", { terminal: "t1" }),
  spec("eba", { terminal: "t2" }),
  spec("flaco", { terminal: "t3" }),
  spec("ledger", {
    terminal: "t4",
    health: { state: "gone", reason: "no terminal", since: null, down: true },
  }),
  spec("fitty", { held: true, autostart: false }),
]

const fleet = {
  core: "devbox",
  connected: true,
  terminals: [
    botTerminal("jessica", "t1"),
    botTerminal("eba", "t2", {
      ...terminal("t2"),
      status: { state: "idle", kind: null, msg: null },
    }),
    botTerminal("flaco", "t3", working("t3")),
    botTerminal("ledger", "t4"),
  ],
}

const scene = (loaded: ReadonlyArray<Bot> | null, asks: ReadonlyArray<Ask> = []) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route: nowRoute, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LoadedAsks({ asks, now: 0 }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    if (loaded !== null) s.resolve(LoadBots, AppMessage.LoadedBots({ bots: loaded }))
    else s.keepPending(LoadBots)
    for (const command of [RenderTexture, LoadThreads])
      if (s.pending.some((run) => run.command.name === command.name))
        s.resolve(command, Component.noop)
    s.expectMount(PaintChrome({ color: "#1b0a2c", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    // A stopped bot's card is on Now, on its carousel.
    if (loaded !== null) s.expectMount(NowCarousel({ index: 0 }))
    s.subscription('fleet:"live"', AppMessage.ChangedFleet({ fleet }))
    return s
  })

const classed = (name: string): Locator.Locator => ({
  description: name,
  all: (root) =>
    Locator.elements(root).filter((one) => (one.attrs?.class ?? "").split(" ").includes(name)),
})
// The rail's section is a "Bots" region too: Now's is found by its hook.
const grid = classed("now-bots")
const tiles = Locator.inside(grid, HtmlLocator.role("link"))
/** A tile by its title: the bot's name and its line. */
const tile = (title: string) => Locator.inside(grid, Locator.attr("title", title))

describe("Now's bots", () => {
  it.effect("one tile per bot in the person's order, each with the rail's state", () =>
    Effect.gen(function* () {
      const s = yield* scene(bots, [
        ask("a1", 0, { bot: "jessica" }),
        ask("a2", 10, { bot: "jessica" }),
      ])
      s.expect(grid).toHaveText(/Bots\s*5/)
      assert.deepStrictEqual(
        s.all(tiles).map((one) => one.attrs?.title),
        ["jessica · asks 2", "eba · idle", "flaco · working", "ledger · down", "fitty · stopped"],
      )
      s.expect(tile("jessica · asks 2")).toHaveAttribute("href", "/bot/jessica")
      s.expect(Locator.inside(tile("ledger · down"), Locator.attr("data-kind", "error"))).toExist()
      s.expect(
        Locator.inside(tile("flaco · working"), Locator.attr("data-kind", "working")),
      ).toExist()
      s.expect(
        Locator.inside(tile("jessica · asks 2"), Locator.attr("data-kind", "needs-you")),
      ).toExist()
      // A stopped bot reads as off, as the rail draws it.
      s.expect(tile("fitty · stopped")).toHaveAttribute("class", /bot-tile-off/)
      assert.notInclude(s.all(tile("eba · idle"))[0]?.attrs?.class ?? "", "bot-tile-off")
    }),
  )

  it.effect("a running bot's line is herdr-core's word for its terminal, never lasso's guess", () =>
    Effect.sync(() => {
      const world = (status: Terminal["status"]) => ({
        terminals: [botTerminal("eba", "t2", { ...terminal("t2"), status })],
        asks: [],
      })
      const eba = spec("eba", { terminal: "t2" })
      const word = (status: Terminal["status"]) => tileState(world(status), eba).text
      assert.strictEqual(word({ state: "done", kind: null, msg: null }), "done")
      assert.strictEqual(word({ state: "idle", kind: null, msg: null }), "idle")
      assert.strictEqual(word({ state: "error", kind: null, msg: "boom" }), "error")
      // Nothing reported yet: it runs, and lasso does not call it idle.
      assert.strictEqual(word(null), "running")
    }),
  )

  it.effect("a tile's right click opens the bot's own menu", () =>
    Effect.gen(function* () {
      const s = yield* scene(bots)
      s.fire(tile("fitty · stopped"), "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(Locator.text("Delete…")).toExist()
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "delete" }))
      s.expect(HtmlLocator.role("dialog", { name: "Delete fitty?" })).toExist()
    }),
  )

  it.effect("skeleton tiles while the bots load, and no section when there are none", () =>
    Effect.gen(function* () {
      const s = yield* scene(null)
      s.expect(Locator.inside(grid, HtmlLocator.role("status", { name: "Loading the bots…" })))
        .toExist()
        .expect(tiles)
        .toHaveCount(0)
      s.resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
      s.expect(grid).toBeAbsent()
    }),
  )
})
