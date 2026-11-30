import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import type { Bot } from "@lasso/protocol"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { terminal } from "../domain/fleet.fixtures.ts"
import { ask, epoch } from "../domain/chat.fixtures.ts"
import { ThreadsFace, ThreadsFaceEvents } from "../chat/ThreadsFace.ts"
import { BotSettings, BotSettingsEvents } from "./Settings.ts"
import { ModeMenu, ModeMenuEvents } from "../ui/ModeMenu.ts"
import {
  BotPage,
  BotPageEvents,
  BotPageMessage,
  ConnectBot,
  LoadChatBots,
  StartBot,
} from "./Bot.ts"

export const bot = (name: string, fields: Partial<Bot> = {}): Bot => ({
  name,
  folder: `/home/you/bots/${name}`,
  machine: null,
  model: null,
  profile: null,
  channel: "chat",
  channels: ["gmail-push"],
  args: [],
  ownMcpOnly: true,
  autostart: true,
  held: false,
  terminal: "t5",
  status: null,
  ...fields,
})

type Props = Parameters<typeof HtmlScene.make<typeof BotPage>>[1]

const props = (fields: Partial<Props> = {}): Props => ({
  bot: bot("stub"),
  tab: "threads",
  thread: null,
  terminal: terminal("t5"),
  asks: [],
  state: "running",
  where: "devbox",
  narrow: false,
  remote: null,
  folded: [],
  pictureRev: 0,
  threadsOpen: false,
  sidebarWidth: 380,
  sidebarDrag: false,
  sidebarTab: "threads" as const,
  now: epoch,
  profiles: ["fast", "careful"],
  ...fields,
})

const inbox = BotPageMessage.SucceededLoadChatBots({
  bots: [{ name: "stub", connected: true }],
})

const noChat = BotPageMessage.FailedLoadChatBots({ absent: true })

const page = (fields: Partial<Props> = {}, chat: typeof inbox | typeof noChat = inbox) =>
  Effect.map(HtmlScene.make(BotPage, props(fields)), (s) => s.resolve(LoadChatBots, chat))

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const link = (name: string) => HtmlLocator.role("link", { name })

describe("BotPage", () => {
  it.effect(
    "the header is one group: its views, its actions as buttons, a ⋯ only for what folds",
    () =>
      Effect.gen(function* () {
        const s = yield* page()
        s.expect(HtmlLocator.role("heading", { name: "stub" }))
          .toExist()
          .expect(Locator.text("Bot · devbox"))
          .toExist()
          .expect(button("Start"))
          .toBeAbsent()
          // Wide: every action is a button, Settings a gear, and there is no ⋯.
          .expect(button("Stop"))
          .toExist()
          .expect(button("Restart"))
          .toExist()
          .expect(link("Settings"))
          .toHaveAttribute("href", "/bot/stub/setup")
          .expect(button("More for stub"))
          .toBeAbsent()
        // Narrower: what folded leaves the group for the ⋯, and only it.
        s.props(props({ folded: ["restart"] }))
          .expect(button("Restart"))
          .toBeAbsent()
          .expect(button("Stop"))
          .toExist()
          .click(button("More for stub"))
          .emitted(BotPageEvents.OpenedMenu({ x: 0, y: 0, folded: true }))
      }),
  )

  it.effect("the header's asks count its open asks and open the sidebar's Threads", () =>
    Effect.gen(function* () {
      const s = yield* page()
      // Nothing asked: the icon alone, which opens the sidebar on Threads.
      s.click(button("Asks")).emitted(
        BotPageEvents.SidebarOp({ op: "tab", tab: "threads", value: 0 }),
      )
      // Open asks are counted, this bot's only; on Files it still goes to Threads.
      s.props(
        props({
          asks: [ask("a1", 1), ask("a2", 2, { state: "answered" }), ask("a3", 3, { bot: "other" })],
          threadsOpen: true,
          sidebarTab: "files",
        }),
      )
        .click(button("Asks, 1 open"))
        .emitted(BotPageEvents.SidebarOp({ op: "tab", tab: "threads", value: 0 }))
      // Already on Threads: it closes the sidebar.
      s.props(props({ threadsOpen: true }))
        .expect(button("Asks"))
        .toHaveAttribute("aria-pressed", "true")
        .click(button("Asks"))
        .emitted(BotPageEvents.ToggledThreads())
      // Settings has no sidebar, so no asks button.
      s.props(props({ tab: "setup" }))
        .expect(button("Asks"))
        .toBeAbsent()
    }),
  )

  it.effect("its picture and name open the view last picked, never Chat by name", () =>
    Effect.gen(function* () {
      const s = yield* page({ tab: "terminal" })
      // The bare /bot/<name> resolves to the kept Chat or Terminal pick; /threads would overwrite it.
      s.expect(HtmlLocator.role("link", { name: "stub" })).toHaveAttribute("href", "/bot/stub")
    }),
  )

  it.effect("the tab is the shell's prop: chat, jobs, terminal and setup in turn", () =>
    Effect.gen(function* () {
      const s = yield* page({ asks: [ask("a1", 1)] })
      // The chat is the threads face, and what it settles about an ask goes up.
      const answered = ask("a1", 1, { state: "answered", revision: 2 })
      s.childEmit(ThreadsFace, "stub", ThreadsFaceEvents.SettledAsk({ ask: answered }))
        .emitted(BotPageEvents.SettledAsk({ ask: answered }))
        .childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads())
        .emitted(BotPageEvents.ToggledThreads())
        // On a desktop the sidebar's toggle is the footer's, not the header's.
        .expect(button(/Threads/))
        .toBeAbsent()
      // The views are one dropdown, Chat, Terminal and Settings: a pick goes to that page.
      s.childEmit(ModeMenu, "mode", ModeMenuEvents.Chose({ value: "terminal" })).expectExact(
        Router.Push,
      )
      s.resolve(Router.Push, "navigated" as never)
      // Jobs are a tab of its settings.
      s.props(props({ tab: "jobs" }))
        .childEmit(
          BotSettings,
          "stub-jobs",
          BotSettingsEvents.Noticed({ text: "Added job brief." }),
        )
        .emitted(BotPageEvents.Noticed({ text: "Added job brief." }))
      assert.throws(() => s.childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads()))
      s.props(props({ tab: "terminal", state: "stopped", terminal: null }))
        .expect(Locator.text("stub is stopped. Start it to see its terminal."))
        .toExist()
      s.props(props({ tab: "setup" }))
      s.childEmit(BotSettings, "stub-setup", BotSettingsEvents.ChangedBot()).emitted(
        BotPageEvents.ChangedBot(),
      )
      // Delete bot… goes up as it came: the shell's one dialog asks.
      s.childEmit(BotSettings, "stub-setup", BotSettingsEvents.RequestedDelete()).emitted(
        BotPageEvents.RequestedDelete(),
      )
    }),
  )

  it.effect(
    "the Terminal view has the same sidebar as the chat: the threads face, its terminal beside it",
    () =>
      Effect.gen(function* () {
        const s = yield* page({
          tab: "terminal",
          state: "stopped",
          terminal: null,
          threadsOpen: true,
        })
        // The terminal fills the face's work; the face's sidebar ops reach the shell as the chat's do.
        s.expect(Locator.text("stub is stopped. Start it to see its terminal."))
          .toExist()
          .childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads())
          .emitted(BotPageEvents.ToggledThreads())
          .childEmit(
            ThreadsFace,
            "stub",
            ThreadsFaceEvents.SidebarOp({ op: "drag", tab: null, value: 420 }),
          )
          .emitted(BotPageEvents.SidebarOp({ op: "drag", tab: null, value: 420 }))
        // A bot with no inbox has no threads: its terminal alone, as its chat has none.
        const lone = yield* page(
          { tab: "terminal", state: "stopped", terminal: null, threadsOpen: true },
          BotPageMessage.SucceededLoadChatBots({ bots: [] }),
        )
        lone.expect(Locator.text("stub is stopped. Start it to see its terminal.")).toExist()
        assert.throws(() => lone.childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads()))
      }),
  )

  it.effect("on a phone the tabs leave the header for the ⋯ menu, and the way back is Bots", () =>
    Effect.gen(function* () {
      const s = yield* page({ narrow: true })
      s.expect(link("Jobs")).toBeAbsent().expect(link("Bots")).toHaveAttribute("href", "/bots")
    }),
  )

  it.effect("a stopped bot offers Start, and the shell hears the bot changed", () =>
    Effect.gen(function* () {
      const s = yield* page({
        state: "stopped",
        terminal: null,
        bot: bot("stub", { terminal: null, held: true }),
      })
      s.expect(Locator.text("Stopped")).toExist().click(button("Start")).expectExact(StartBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "stub" })
      s.expect(button("Starting"))
        .toBeDisabled()
        .resolve(StartBot, BotPageMessage.CompletedStartBot({ reason: null }))
        .emitted(BotPageEvents.ChangedBot(), BotPageEvents.Noticed({ text: "Starting stub." }))
    }),
  )

  it.effect("a bot not connected to lasso's chat shows Connect in place of its chat and jobs", () =>
    Effect.gen(function* () {
      const s = yield* page({}, BotPageMessage.SucceededLoadChatBots({ bots: [] }))
      s.expect(Locator.text("stub is not connected to lasso's chat yet", { exact: false }))
        .toExist()
        .click(button("Connect"))
        .expectExact(ConnectBot)
      s.expect(button("Connecting…"))
        .toBeDisabled()
        .resolve(ConnectBot, BotPageMessage.SucceededConnectBot({ chat: true }))
        .emitted(
          BotPageEvents.ChangedBot(),
          BotPageEvents.Noticed({
            text: "stub is connected to lasso's chat. It loads it at its next start.",
          }),
        )
        .expectExact(LoadChatBots)
        .resolve(LoadChatBots, inbox)
        .childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads())
        .emitted(BotPageEvents.ToggledThreads())
    }),
  )

  it.effect("why its last launch failed shows under the header", () =>
    Effect.gen(function* () {
      const s = yield* page({ bot: bot("stub", { error: "its folder is gone" }) })
      s.expect(HtmlLocator.role("status")).toHaveText("its folder is gone")
    }),
  )

  it.effect("a session with remote control on links to its claude.ai page; off, nothing", () =>
    Effect.gen(function* () {
      const s = yield* page({ remote: "https://claude.ai/code/session_abc" })
      s.expect(HtmlLocator.role("link", { name: "Open in claude.ai" }))
        .toHaveAttribute("href", "https://claude.ai/code/session_abc")
        .expect(HtmlLocator.role("link", { name: "Open in claude.ai" }))
        .toHaveAttribute("target", "_blank")
        .expect(HtmlLocator.role("link", { name: "Open in claude.ai" }))
        .toHaveAttribute("rel", "noopener noreferrer")
      s.props(props({ remote: null }))
        .expect(HtmlLocator.role("link", { name: "Open in claude.ai" }))
        .toBeAbsent()
    }),
  )
})
