import { Component } from "@effect/ui"
import { Dialog, Menu, MenuEvents } from "@effect/ui-kit"
import { AnswerPastes } from "./answerFiles.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Bot } from "@lasso/protocol"
import { App } from "../App.ts"
import {
  ChangeThread,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadMachines,
  LoadMeeting,
  LoadModels,
  LoadParked,
  LoadProjects,
  LoadProviders,
  LoadSeen,
  LoadThreads,
  LoadUiState,
  LoadUsage,
  RenderTexture,
} from "../commands.ts"
import { epoch, thread } from "../domain/chat.fixtures.ts"
import { AppMessage } from "../messages.ts"
import { nowRoute } from "../routes.ts"
import { PaintChrome } from "../shell/chrome.ts"
import { pageMotion } from "../shell/navigation.ts"

const now = epoch + 3600_000
const stub: Bot = {
  name: "stub",
  folder: "/home/you/bots/stub",
  machine: null,
  model: null,
  profile: null,
  channel: "chat",
  channels: [],
  args: [],
  ownMcpOnly: true,
  autostart: false,
  held: true,
  terminal: null,
  status: null,
}
const threads = [thread("th_1", { title: "Schema notes" }), thread("th_2", { title: "Taxes" })]

const scene = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route: nowRoute, now })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LoadedAsks({ asks: [], closed: [], now }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [stub] }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadMeeting, AppMessage.LostMeeting({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    s.resolve(LoadThreads, AppMessage.LoadedThreads({ threads }))
    s.expectMount(PaintChrome({ color: "#15101d", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    s.expectMount(pageMotion(nowRoute))
    return s
  })

const onNow = (locator: Locator.Locator) => Locator.inside(Locator.tag("main"), locator)
const list = onNow(HtmlLocator.role("region", { name: "Threads" }))
const row = (title: string) => Locator.inside(list, Locator.attr("title", `${title} · stub`))

describe("Now's threads", () => {
  it.effect("a thread row's right click renames it in a dialog", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.expect(list).toHaveText(/Schema notes.*Taxes/s)
      s.fire(row("Schema notes"), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "rename" }))
      s.expect(HtmlLocator.role("heading", { name: "Rename Schema notes" })).toExist()
      s.type(HtmlLocator.role("textbox", { name: "Title" }), "Schema takeaways")
      s.submit(Locator.inside(HtmlLocator.role("dialog"), Locator.tag("form"))).expectExact(
        ChangeThread,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "th_1",
        change: "rename",
        title: "Schema takeaways",
      })
      s.resolve(
        ChangeThread,
        AppMessage.ChangedThread({ thread: { ...threads[0]!, title: "Schema takeaways" } }),
      )
      s.expect(list).toHaveText(/Schema takeaways/)
      s.childEmit(Dialog, "rename", { _tag: "RequestedClose", reason: "escape-key" })
    }),
  )

  it.effect("Archive takes it off Now at once and archives it", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.fire(row("Taxes"), "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "archive" })).expectExact(ChangeThread)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        id: "th_2",
        change: "archive",
        title: "",
      })
      s.expect(row("Taxes")).toBeAbsent()
      s.expect(row("Schema notes")).toExist()
      s.resolve(
        ChangeThread,
        AppMessage.ChangedThread({ thread: { ...threads[1]!, archived: true } }),
      )
      s.expect(row("Taxes")).toBeAbsent()
    }),
  )
})
