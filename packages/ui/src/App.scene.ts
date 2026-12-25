import { EdgeBack } from "./ui/EdgeBack.ts"
import { PlayBackdrop } from "./ui/MovingBackdrop.ts"
import { LoadJobRuns } from "./jobs/live.ts"
import { LoadNeedsMe, LoadPlan } from "./plan/commands.ts"
import { AddressFrame } from "./agent/PageView.ts"
import {
  AwayFromLatest,
  LastPromptSeen,
  ChatAttach,
  ChatOmpCatalog,
  NearTop,
} from "./agent/Chat.ts"
import { AnswerPastes } from "./now/answerFiles.ts"
import { ModelPickerEvents, ModelPicker } from "./ui/ModelPicker.ts"
import { FocusAndSelect } from "./ui/HeaderBar.ts"
import { Component, Router } from "@effect/ui"
import { Dialog, Menu, MenuEvents } from "@effect/ui-kit"
import { ModPanes, PromptSlots } from "./agent/ModPanes.ts"
import { PaintChrome } from "./shell/chrome.ts"
import { pageMotion } from "./shell/navigation.ts"
import { NowCarousel } from "./shell/Inbox.ts"
import { SwipeAway } from "./ui/Swipe.ts"
import { OrbSpin } from "./ui/Orb.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { HtmlCommand } from "@effect/ui/html"
import type { Bot, Meeting } from "@throne/protocol"
import { App, MakeDoc, NoteLibrary } from "./App.ts"
import { BotPage, BotPageEvents } from "./bot/Bot.ts"
import {
  AnswerAsk,
  AnswerQuestion,
  LoadAppearance,
  LoadAsks,
  LoadBots,
  LoadChanges,
  LoadMachines,
  LoadModels,
  LoadProviders,
  LoadParked,
  LoadProjects,
  LoadUiState,
  LoadSeen,
  LoadSdkStream,
  LoadTranscript,
  QueueToTerminal,
  RenameTerminal,
  ScrollChatToLatest,
  SendToTerminal,
  LoadUsage,
  LoadMeeting,
  MarkSeen,
  SaveUiState,
  RenderTexture,
  SavePinOrder,
  SavePin,
  SavePane,
  DeleteBot,
  ForkAgent,
} from "./commands.ts"
import { ask } from "./domain/chat.fixtures.ts"
import type { Ask } from "./domain/chat.ts"
import {
  blocked,
  bot as botTerminal,
  done,
  thrones,
  terminal,
  working,
} from "./domain/fleet.fixtures.ts"
import type { Fleet, Terminal } from "./domain/fleet.ts"
import type { HostStats, UsageProvider } from "./domain/world.ts"
import { AppMessage } from "./messages.ts"
import {
  agentRoute,
  agentsRoute,
  AppRoute,
  botRoute,
  botsRoute,
  href,
  nowRoute,
  settingsRoute,
} from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "devbox",
  connected: true,
  terminals,
})
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
/** Elements by one of their classes (a hook): what a role cannot single out. */
const withClass = (hook: string): Locator.Locator => ({
  description: hook,
  all: (root) =>
    Locator.elements(root).filter((one) => (one.attrs?.class ?? "").split(" ").includes(hook)),
})

const scene = (
  route = nowRoute,
  bots: ReadonlyArray<Bot> = [],
  pins: ReadonlyArray<string> = [],
  meeting?: Meeting,
  usage?: ReadonlyArray<UsageProvider>,
  asks?: ReadonlyArray<Ask>,
  host?: HostStats,
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {}, pins, pinRev: 0 }))
      .resolve(
        LoadAsks,
        asks === undefined
          ? AppMessage.LostAsks({ absent: true })
          : AppMessage.LoadedAsks({ rev: 0, asks, now: 0 }),
      )
      .resolve(LoadBots, AppMessage.LoadedBots({ bots }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      // A desktop here opens agents on their Terminal, as a person who set it does;
      // a scene goes narrow to show the Chat.
      .resolve(
        LoadUiState,
        AppMessage.LoadedUiState({ folded: {}, agentOrder: null, newAgentView: "terminal" }),
      )
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(
        LoadUsage,
        usage === undefined
          ? AppMessage.LostUsage({ absent: true })
          : AppMessage.LoadedUsage({ usage, ...(host ? { host } : {}) }),
      )
      .resolve(
        LoadMeeting,
        meeting === undefined
          ? AppMessage.LostMeeting({ absent: true })
          : AppMessage.LoadedMeeting({ meeting }),
      )
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
      .resolve(LoadPlan, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadNeedsMe, AppMessage.FailedPlan({ status: 404, reason: "no Plan" }))
      .resolve(LoadJobRuns, AppMessage.LoadedJobRuns({ live: [], failed: 0 }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    // The page root painted in the theme (the iOS status bar strip).
    s.expectMount(PaintChrome({ color: "#15101d", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    s.expectMount(EdgeBack())
    s.expectMount(PlayBackdrop())
    s.expectMount(pageMotion(route))
    return s
  })

describe("Settings › Appearance", () => {
  it.effect("a row says what it is set to and opens in place, the other rows closed", () =>
    Effect.gen(function* () {
      const s = yield* scene(settingsRoute("appearance", "terminal-text"))
      s.expect(HtmlLocator.role("region", { name: "Terminal text" }))
        .toExist()
        .expect(HtmlLocator.role("slider", { name: "Bold weight" }))
        .toHaveValue("700")
        .expect(button("Reset terminal text"))
        .toExist()
        .expect(HtmlLocator.role("link", { name: /^Terminal text/ }))
        .toHaveAttribute("href", "/settings/appearance")
        .expect(HtmlLocator.role("region", { name: "Chat text" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("link", { name: /^Chat text/ }))
        .toHaveText(/The theme's font, \d+px/)
    }),
  )

  it.effect("the chat's text has its line length", () =>
    Effect.gen(function* () {
      const s = yield* scene(settingsRoute("appearance", "chat-text"))
      s.expect(HtmlLocator.role("slider", { name: "Line length" })).toHaveValue("72")
    }),
  )
})

describe("Settings › Appearance › Show Codex usage", () => {
  it.effect("Codex's usage joins the footer beside Claude Code's, the same windows and all", () =>
    Effect.gen(function* () {
      const windows = [
        { label: "5-Hour Block", percent: 10, elapsedPct: 20, countdown: true },
        { label: "7-Day Rolling", percent: 40, elapsedPct: 60 },
      ]
      const s = yield* scene(settingsRoute("appearance"), [], [], undefined, [
        { name: "Claude Code", limits: windows },
        { name: "Codex", plan: "Plus", limits: windows },
      ])
      s.click(HtmlLocator.role("switch", { name: /Show Codex usage/ }))
      // Each meter says whose it is.
      s.expect(HtmlLocator.role("button", { name: /^Claude Code, 5-Hour Block\. 10%/ }))
        .toExist()
        .expect(HtmlLocator.role("button", { name: /^Codex, 5-Hour Block\. 10%/ }))
        .toExist()
        .expect(withClass("usage-name-full"))
        .toHaveCount(2)
    }),
  )
})

describe("the footer's usage", () => {
  const read = (asOf: string, percent: number): ReadonlyArray<UsageProvider> => [
    { name: "Claude Code", asOf, limits: [{ label: "7-Day Rolling", percent, elapsedPct: 50 }] },
  ]

  // The scene's clock stands at 0.
  it.effect("figures that could not be read again say how old they are", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [], [], undefined, read("1969-12-31T20:00:00.000Z", 54))
      s.expect(Locator.inside(withClass("usage-metrics"), withClass("usage-age"))).toHaveText(
        "4h old",
      )
    }),
  )

  it.effect("current figures say nothing of their age", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [], [], undefined, read("1969-12-31T23:55:00.000Z", 63))
      s.expect(HtmlLocator.role("button", { name: /^Claude Code, 7-Day Rolling\. 63%/ })).toExist()
      s.expect(withClass("usage-age")).toBeAbsent()
    }),
  )
})

describe("the footer's server figures", () => {
  it.effect("CPU, RAM and disk show at the footer's end", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [], [], undefined, [], undefined, {
        cpu: 12,
        ram: 34,
        disk: 91,
      })
      s.expect(HtmlLocator.role("group", { name: "This server" })).toHaveText("CPU12%RAM34%Disk91%")
    }),
  )
})

describe("the app on screen", () => {
  it.effect(
    "Docs stays selected in both navigation bars, Jobs sits beside it, and the creation menu offers a doc",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(AppRoute.Doc({ params: { id: "d1" } }))
        s.expect(withClass("tabbar-tab-on")).toHaveAttribute("href", "/library")
        s.expect(withClass("rail-docs")).toHaveAttribute("aria-current", "page")
        s.expect(withClass("rail-jobs")).toHaveAttribute("href", "/jobs")
        s.click(Locator.inside(withClass("rail-foot"), button("New…")))
        s.expect(HtmlLocator.role("menuitem", { name: "New doc" })).toExist()
        s.expect(HtmlLocator.role("menuitem", { name: "New job" })).toExist()
        s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "doc" }))
        const route = AppRoute.Doc({ params: { id: "d2" } })
        s.resolve(MakeDoc, AppMessage.ClickedGo({ route })).expectHas(Router.Push)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name.endsWith("Router/Push"))?.command.args,
          { route },
        )
        s.resolve(Router.Push, "navigated" as never)
      }),
  )

  it.effect("the folded sidebar groups agents, bots and places into menus on their icons", () =>
    Effect.gen(function* () {
      const s = yield* scene(agentsRoute)
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(working("t3"), terminal("t4", { labels: thrones })),
        }),
      )
      s.click(button("Hide the sidebar"))
      const strip = withClass("rail-strip")
      // Nothing to list, no icon; terminals and runs have none of their own.
      s.expect(Locator.inside(strip, button("Bots"))).toBeAbsent()
      s.expect(Locator.inside(strip, button("Terminals"))).toBeAbsent()
      s.childEmit(
        Menu,
        "strip:places",
        MenuEvents.RequestedOpen({ reason: "trigger-hover", triggerId: null }),
      )
      s.expect(
        Locator.inside(strip, HtmlLocator.role("menuitem", { name: /Library/ })),
      ).toHaveAttribute("href", "/library")
      s.childEmit(
        Menu,
        "strip:agents",
        MenuEvents.RequestedOpen({ reason: "trigger-hover", triggerId: null }),
      )
      s.expect(Locator.inside(strip, HtmlLocator.role("menuitem", { name: /t3/ }))).toHaveAttribute(
        "href",
        href(agentRoute("t3")),
      )
    }),
  )

  it.effect("a parked conversation keeps the Agents tab selected", () =>
    Effect.gen(function* () {
      const s = yield* scene(AppRoute.Parked({ params: { id: "7" } }))
      s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "parked:7", absent: true }))
      s.expect(withClass("tabbar-tab-on")).toHaveAttribute("href", "/agents")
      s.expect(withClass("tabbar-tab-on")).toHaveAttribute("aria-current", "page")
    }),
  )

  it.effect(
    "Now says what needs the person in one sentence, the cards, then done, working and quiet",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              blocked("t1", 1, "answer: Tea or coffee? (Tea · Coffee)"),
              done("t2", 2, { labels: thrones }),
              working("t3"),
              terminal("t4", { labels: thrones }),
            ),
          }),
        )
        s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
        // No calendar is set up: the sentence counts what needs the person.
        s.expect(Locator.text("One")).toExist()
        s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
        s.expect(HtmlLocator.role("region", { name: "Finished since you looked" })).toExist()
        s.expect(button("Archive all")).toExist()
        s.click(button(/Coffee/)).expectHas(AnswerQuestion)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === AnswerQuestion.name)?.command.args,
          {
            terminal: "t1",
            choice: 2,
            expect: "answer: Tea or coffee? (Tea · Coffee)",
          },
        )
        s.resolve(AnswerQuestion, Component.noop)
      }),
  )

  it.effect(
    "Now's row: the next meeting, whose details hold the way to join; a phone's has what is pinned, in the sidebar's order",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(nowRoute, [], ["t4", "t2"], {
          title: "Weekly sync",
          // The scene's clock is at 0: this is 25 minutes on.
          start: "1970-01-01T00:25:00.000Z",
          end: "1970-01-01T00:55:00.000Z",
          location: null,
          link: "https://meet.example/abc",
          description: "Agenda: pricing.",
        })
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(done("t2", 2, { labels: thrones }), terminal("t4", { labels: thrones })),
          }),
        )
        // A finished agent's row is swiped left to archive it on a phone.
        s.expectMount(SwipeAway())
        // The phone's app bar has the pins as the sidebar lists them, not as the fleet does.
        assert.deepStrictEqual(
          s
            .all(Locator.inside(withClass("bar-strip"), HtmlLocator.role("link")))
            .map((one) => one.attrs?.href),
          [href(agentRoute("t4")), href(agentRoute("t2"))],
        )
        const line = Locator.inside(
          withClass("now-head"),
          button(/^Next meeting, in 25m: Weekly sync/),
        )
        s.expect(line).toExist()
        s.click(line)
        s.expect(HtmlLocator.role("link", { name: /Join on meet\.example/ })).toHaveAttribute(
          "href",
          "https://meet.example/abc",
        )
        s.expect(Locator.text("Agenda: pricing.")).toExist()
      }),
  )

  it.effect(
    "an agent's page is one row of header over its terminal, a new terminal only from its pane",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(terminal("t1", { title: "Per-tab host", program: "bash" })),
          }),
        )
        s.expect(HtmlLocator.role("heading", { name: "Per-tab host" })).toExist()
        // The header has one pane button; a new terminal comes from the pane's tab bar.
        s.expect(Locator.inside(withClass("bar-controls"), button(/New terminal/))).toBeAbsent()
        s.expect(Locator.inside(withClass("rail-foot"), button("New terminal"))).toBeAbsent()
        s.expect(button("Files")).toBeAbsent()
        s.expect(button("Show the pane: its Files")).toExist()
        s.expect(withClass("header-menu")).toExist()
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
      }),
  )

  it.effect("an agent's terminal is a tab beside it, and its tabs expand over the agent", () =>
    Effect.gen(function* () {
      const s = yield* scene(agentRoute("t1"))
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { title: "Login fix", program: "zsh" }),
            terminal("t2", { title: "build", program: "zsh", labels: { "throne.parent": "t1" } }),
          ),
        }),
      )
      for (const command of [MarkSeen, LoadChanges, LoadTranscript] as const)
        if (s.pending.some((run) => run.command.name === command.name))
          s.resolve(command as typeof LoadChanges, Component.noop)
      s.expect(HtmlLocator.role("tab", { name: /build/ })).toExist()
      s.expect(button("Close build")).toExist()
      s.click(button("Expand the tabs"))
      s.expect(button("Restore the pane")).toExist().expect(button("Expand the tabs")).toBeAbsent()
      s.click(button("Restore the pane"))
      s.expect(button("Expand the tabs")).toExist()
      // The tab row has no button of its own to put the tabs away: the header's does that.
      s.expect(button("Expand the agent")).toBeAbsent()
      // The header's button puts the side area away, its terminal still there, and brings it back.
      s.click(button("Hide the pane"))
      s.resolve(SavePane, Component.noop)
      s.expect(HtmlLocator.role("tab", { name: /build/ })).toBeAbsent()
      s.click(button("Show the pane, 1 tab"))
      s.resolve(SavePane, Component.noop)
      s.expect(HtmlLocator.role("tab", { name: /build/ })).toExist()
    }),
  )

  it.effect("a page an agent opens at an address shows in a tab of its own, framed", () =>
    Effect.gen(function* () {
      const s = yield* scene(agentRoute("t1"))
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(terminal("t1", { title: "Login fix", program: "zsh" })),
        }),
      )
      for (const command of [MarkSeen, LoadChanges, LoadTranscript] as const)
        if (s.pending.some((run) => run.command.name === command.name))
          s.resolve(command as typeof LoadChanges, Component.noop)
      s.subscription(
        'open-file:"live"',
        AppMessage.AskedOpenFile({
          seq: 1,
          path: "https://box.example.ts.net:8530/",
          host: null,
          line: null,
          terminal: "t1",
          page: { id: "8aec1881c53d", title: "Vite app", url: "https://box.example.ts.net:8530/" },
        }),
      )
      s.resolve(NoteLibrary, undefined)
      // The address is framed as it is, not through throne.
      s.expectMount(
        AddressFrame({
          page: "t1",
          id: "8aec1881c53d",
          title: "Vite app",
          url: "https://box.example.ts.net:8530/",
        }),
      )
      s.expect(HtmlLocator.role("tab", { name: /Vite app/ })).toExist()
      s.expect(Locator.text("https://box.example.ts.net:8530/")).toExist()
    }),
  )

  it.effect("an agent's header: its actions in its menu, and its title renamed in place", () =>
    Effect.gen(function* () {
      const s = yield* scene(agentRoute("t1"))
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
          ),
        }),
      )
      if (s.pending.some((run) => run.command.name === MarkSeen.name))
        s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
      if (s.pending.some((run) => run.command.name === LoadChanges.name))
        s.resolve(LoadChanges, Component.noop)
      if (s.pending.some((run) => run.command.name === LoadTranscript.name))
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
      // The rail's row has its ⋯, the header its menu; its actions are that menu's items.
      s.expect(HtmlLocator.role("button", { name: "More for Login fix" }))
        .toHaveCount(2)
        .expect(HtmlLocator.role("button", { name: "Archive" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Delete" }))
        .toBeAbsent()
        .expect(Locator.inside(withClass("bar-controls"), button("New terminal")))
        .toBeAbsent()
      s.click(withClass("header-menu"))
      // Archive and Delete are items of their own; Delete asks first.
      s.expect(Locator.text("Archive")).toExist()
      s.expect(Locator.text("Delete")).toExist()
      s.expect(HtmlLocator.role("menuitem", { name: "New terminal" })).toBeAbsent()
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "close" }))
      s.expect(HtmlLocator.role("heading", { name: "Delete Login fix?" })).toExist()
      s.childEmit(Dialog, "confirm", { _tag: "RequestedClose", reason: "escape-key" })
      s.fire(HtmlLocator.role("heading", { name: "Login fix" }), "dblclick").expectMount(
        FocusAndSelect(),
      )
      s.expect(HtmlLocator.role("textbox", { name: "New name" })).toHaveValue("Login fix")
      s.type(HtmlLocator.role("textbox", { name: "New name" }), "Login fix, round two")
      s.keydown(HtmlLocator.role("textbox", { name: "New name" }), "Enter").expectExact(
        RenameTerminal,
      )
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
        terminal: "t1",
        title: "Login fix, round two",
      })
      s.resolve(RenameTerminal, AppMessage.Noticed({ text: "Renamed." }))
      // Saved: the title is a heading again.
      s.expect(HtmlLocator.role("textbox", { name: "New name" })).toBeAbsent()
    }),
  )

  it.effect(
    "a chat turn shows the prompt and answer, with narration and tool runs folded under the work summary",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
            ),
          }),
        )
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        // A phone opens an agent on its Chat.
        s.subscription(
          '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
          AppMessage.ChangedNarrow({ narrow: true }),
        )
        // Until its session is read the chat is drawn waiting, but its composer
        // already works: a message goes to the terminal, which never waits on it.
        s.expect(HtmlLocator.role("region", { name: "Chat with Login fix" }))
          .toHaveAttribute("aria-busy", "true")
          .expect(HtmlLocator.role("textbox", { name: "Message Login fix" }))
          .toBeDisabled(false)
        // Its Chat shows other mods' panes too, as the throne mod mirrors them.
        s.expectMount(ModPanes({ address: "t1" }))
        // The chat is there before its session is read: scrolled near its top it asks for the page before.
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(LastPromptSeen())
          .expectMount(PromptSlots({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        // At the bottom there is no way back to offer; a screen up there is, and it brings you down.
        const latest = HtmlLocator.role("button", { name: "Scroll to latest" })
        s.expect(latest).toBeAbsent()
        s.mounted(AwayFromLatest, true)
        s.expect(latest).toExist()
        s.click(latest).expectExact(ScrollChatToLatest)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, { address: "t1" })
        s.resolve(ScrollChatToLatest, Component.noop)
        s.expect(latest).toBeAbsent()
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        const call = (id: string, name: string, input: Record<string, unknown>) => ({
          type: "assistant",
          message: { content: [{ type: "tool_use", id, name, input }] },
        })
        const result = (id: string, content: string) => ({
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
        })
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(
            LoadTranscript,
            AppMessage.LoadedTranscript({
              address: "t1",
              from: "",
              cursor: "s:9",
              records: [
                { type: "user", message: { content: "Fix the login" } },
                {
                  type: "assistant",
                  message: { content: [{ type: "text", text: "Looking at the form." }] },
                },
                call("a", "Bash", { command: "cd /w && bun test" }),
                result("a", "1 failing"),
                call("b", "Bash", { command: "cd /w && git diff" }),
                result("b", "diff --git"),
                call("c", "Read", { file_path: "/w/src/login.ts" }),
                result("c", "export const login"),
                {
                  type: "assistant",
                  message: {
                    content: [{ type: "text", text: "Fixed: the form posts to /api/login now." }],
                  },
                },
              ],
            }),
          )
        const turn = HtmlLocator.role("region", { name: "Chat with Login fix" })
        s.expect(turn).toHaveText(/conversationFix the login/)
        s.expect(turn).toHaveText(/Fixed: the form posts/)
        const work = button(/Worked · ran 2 commands, read 1 file/)
        const run = button(/Ran 2 commands · Read 1 file/)
        s.expect(work).toHaveAttribute("aria-expanded", "false")
        s.expect(turn).toHaveText(/^(?![\s\S]*Looking at the form)/)
        s.expect(run).toBeAbsent()
        s.click(work)
        s.expect(work).toHaveAttribute("aria-expanded", "true")
        s.expect(turn).toHaveText(/Looking at the form/)
        s.expect(run).toExist()
        s.expect(turn).toHaveText(/^(?![\s\S]*Ran\s*bun test)/)
        s.click(run)
        s.expect(turn).toHaveText(/Ran\s*bun test/)
        s.expect(turn).toHaveText(/Read\s*login\.ts\s*\/w\/src/)
        // The work's line folds all of it away for a reader who wants it gone.
        s.click(work)
        s.expect(turn).toHaveText(/^(?![\s\S]*Looking at the form)/)
        s.expect(turn).toHaveText(/Fixed: the form posts/)
      }),
  )

  it.effect(
    "a pasted image shows in its turn as a thumbnail that opens full size, and closes again",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
            ),
          }),
        )
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        s.subscription(
          '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
          AppMessage.ChangedNarrow({ narrow: true }),
        )
        s.expectMount(ModPanes({ address: "t1" }))
        // The chat is there before its session is read: scrolled near its top it asks for the page before.
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(LastPromptSeen())
          .expectMount(PromptSlots({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(
            LoadTranscript,
            AppMessage.LoadedTranscript({
              address: "t1",
              from: "",
              cursor: "s:2",
              records: [
                {
                  type: "user",
                  message: {
                    content: [
                      {
                        type: "image",
                        source: { type: "base64", media_type: "image/png", data: "…" },
                        throne_image: "s:1:0",
                      },
                      { type: "text", text: "Same problem, different shape." },
                    ],
                  },
                },
              ],
            }),
          )
        const turn = HtmlLocator.role("region", { name: "Chat with Login fix" })
        s.expect(turn).toHaveText(/conversationSame problem, different shape\./)
        const thumb = HtmlLocator.role("img", { name: "Image 1" })
        s.expect(thumb).toHaveAttribute("src", "/api/terminals/t1/transcript/image?ref=s%3A1%3A0")
        s.expect(thumb).toHaveAttribute("loading", "lazy")
        s.click(button("Open image 1 full size"))
        const full = HtmlLocator.role("img", { name: "Image from the chat" })
        s.expect(full).toHaveAttribute("src", "/api/terminals/t1/transcript/image?ref=s%3A1%3A0")
        s.childEmit(Dialog, "chat-image", { _tag: "RequestedClose", reason: "outside-press" })
        s.expect(full).toBeAbsent()
      }),
  )

  it.effect(
    "the rail lists agents by priority, each naming its project, and the word at the head flips them to grouped",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("idle", { title: "Idle one", labels: thrones, cwd: "/work/api" }),
              { ...working("busy"), title: "Busy one", labels: thrones },
              { ...blocked("asks", 5), title: "Asking one", labels: thrones },
            ),
          }),
        )
        s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
        const flat = HtmlLocator.role("region", { name: "By priority" })
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.expect(flat).toHaveText(/api/)
        s.click(button("Agents by priority; list them by project")).expectHas(SaveUiState)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SaveUiState.name)?.command.args,
          { agentOrder: "grouped" },
        )
        s.resolve(SaveUiState, Component.noop)
        s.expect(flat).toBeAbsent()
        s.expect(button("Agents by project; list them by priority")).toExist()
      }),
  )
})

describe("pinned", () => {
  const flat = HtmlLocator.role("region", { name: "By priority" })
  const pinnedList = HtmlLocator.role("list", { name: "Pinned" })
  const idle = Locator.inside(flat, Locator.attr("title", "Idle one"))
  const fleet = () =>
    AppMessage.ChangedFleet({
      fleet: fleetOf(
        terminal("idle", { title: "Idle one", labels: thrones, cwd: "/work/api" }),
        { ...working("busy"), title: "Busy one", labels: thrones },
        { ...blocked("asks", 5), title: "Asking one", labels: thrones },
      ),
    })
  const bot = (name: string): Bot => ({
    name,
    folder: `/home/you/bots/${name}`,
    machine: null,
    model: null,
    profile: null,
    channel: null,
    channels: [],
    args: [],
    ownMcpOnly: true,
    autostart: false,
    held: true,
    terminal: null,
    status: null,
  })
  const bots = ["ada", "bea", "cy"].map(bot)
  const botList = HtmlLocator.role("list", { name: "Bots" })
  const hooked = (hook: string): Locator.Locator => ({
    description: hook,
    all: (root) =>
      Locator.elements(root).filter((one) => (one.attrs?.class ?? "").split(" ").includes(hook)),
  })
  /** A list's rows' names, top to bottom. */
  const names = (
    s: { all: (l: Locator.Locator) => ReadonlyArray<Locator.Node> },
    list: Locator.Locator,
  ) =>
    s
      .all(Locator.inside(list, HtmlLocator.role("link")))
      .map((one) => one.attrs?.title)
      .filter((one) => one !== undefined)
  const rect = (top: number) =>
    Option.some({
      x: 0,
      y: top,
      left: 0,
      right: 200,
      width: 200,
      top,
      bottom: top + 30,
      height: 30,
    })

  it.effect(
    "a row's right click pins an agent into Pinned, above Agents, kept by throne; Unpin puts it back",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription('fleet:"live"', fleet())
        s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.expect(pinnedList).toBeAbsent()
        s.fire(idle, "contextmenu", { clientX: 40, clientY: 80 })
        s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "pin" })).expectExact(SavePin)
        assert.deepStrictEqual(s.pending[0]!.command.args, { key: "idle", pinned: true, rev: 1 })
        // On screen at once, before throne answers: out of Agents, into Pinned, with its project.
        s.expect(idle).toBeAbsent()
        s.expect(Locator.inside(pinnedList, Locator.attr("title", "Idle one"))).toExist()
        s.expect(pinnedList).toHaveText(/api/)
        s.resolve(SavePin, AppMessage.SavedPins({ rev: 1, pins: ["idle"] }))
        // Pinned sits above Agents, and Agents above Bots.
        const sections = s
          .all(HtmlLocator.role("region"))
          .map((one) => one.attrs?.["aria-label"])
          .filter((one) => one === "Pinned" || one === "Agents" || one === "Bots")
        assert.deepStrictEqual(sections, ["Pinned", "Agents", "Bots"])

        const pinnedIdle = Locator.inside(pinnedList, Locator.attr("title", "Idle one"))
        s.fire(pinnedIdle, "contextmenu", { clientX: 40, clientY: 80 })
        s.childEmit(Menu, "menu-2", MenuEvents.Picked({ value: "unpin" })).expectExact(SavePin)
        assert.deepStrictEqual(s.pending[0]!.command.args, { key: "idle", pinned: false, rev: 2 })
        s.resolve(SavePin, AppMessage.SavedPins({ rev: 2, pins: [] }))
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.expect(pinnedList).toBeAbsent()
      }),
  )

  it.effect("on the Agents page, a pinned agent sits on top, marked", () =>
    Effect.gen(function* () {
      const s = yield* scene(agentsRoute, [], ["idle"])
      s.subscription('fleet:"live"', fleet())
      s.expect(HtmlLocator.role("img", { name: "pinned" })).toExist()
    }),
  )

  it.effect(
    "a drag on a pinned row shows where it lands, and the drop keeps the order on the server",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(nowRoute, bots, ["bot:ada", "bot:bea", "bot:cy"])
        const link = (name: string) => Locator.inside(pinnedList, Locator.attr("title", name))
        assert.deepStrictEqual(names(s, pinnedList), ["ada", "bea", "cy"])
        s.fire(link("ada"), "pointerdown", { button: 0, y: 15, pointerType: "mouse" })
        s.resolve(HtmlCommand.Measure, rect(0))
          .resolve(HtmlCommand.Measure, rect(30))
          .resolve(HtmlCommand.Measure, rect(60))
        s.fire(pinnedList, "pointermove", { y: 17 })
        s.expect(hooked("row-lifted")).toBeAbsent()
        s.fire(pinnedList, "pointermove", { y: 80 })
        s.expect(hooked("row-lifted")).toExist()
        s.expect(Locator.inside(hooked("row-drop-after"), Locator.attr("title", "cy"))).toExist()
        s.fireDocument("pointerup", { y: 80 }).expectHas(SavePinOrder)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SavePinOrder.name)?.command.args,
          { pins: ["bot:bea", "bot:cy", "bot:ada"], rev: 1 },
        )
        assert.deepStrictEqual(names(s, pinnedList), ["bea", "cy", "ada"])
        s.resolve(
          SavePinOrder,
          AppMessage.SavedPins({ rev: 1, pins: ["bot:bea", "bot:cy", "bot:ada"] }),
        )
        assert.deepStrictEqual(names(s, pinnedList), ["bea", "cy", "ada"])
        s.expect(hooked("row-drop-after")).toBeAbsent()
      }),
  )

  it.effect("a press that barely moves is a click: nothing is saved", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, bots, ["bot:ada", "bot:bea", "bot:cy"])
      const link = Locator.inside(pinnedList, Locator.attr("title", "bea"))
      s.fire(link, "pointerdown", { button: 0, y: 45, pointerType: "mouse" })
      s.resolve(HtmlCommand.Measure, rect(0))
        .resolve(HtmlCommand.Measure, rect(30))
        .resolve(HtmlCommand.Measure, rect(60))
      s.fire(pinnedList, "pointermove", { y: 47 })
      s.fireDocument("pointerup", { y: 47 })
      assert.isUndefined(s.pending.find((run) => run.command.name === SavePinOrder.name))
      assert.deepStrictEqual(names(s, pinnedList), ["ada", "bea", "cy"])
    }),
  )

  it.effect("Alt+arrows move a pinned row one place, agents and bots alike", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, bots, ["bot:ada", "idle"])
      s.subscription('fleet:"live"', fleet())
      s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
      const link = (name: string) => Locator.inside(pinnedList, Locator.attr("title", name))
      assert.deepStrictEqual(names(s, pinnedList), ["ada", "Idle one"])
      s.keydown(link("Idle one"), "ArrowUp", { alt: true }).expectHas(SavePinOrder)
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === SavePinOrder.name)?.command.args,
        { pins: ["idle", "bot:ada"], rev: 1 },
      )
      assert.deepStrictEqual(names(s, pinnedList), ["Idle one", "ada"])
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(SavePinOrder, AppMessage.SavedPins({ rev: 1, pins: ["idle", "bot:ada"] }))
      // At the top already: nothing to do.
      s.keydown(link("Idle one"), "ArrowUp", { alt: true })
      assert.isUndefined(s.pending.find((run) => run.command.name === SavePinOrder.name))
      // A plain arrow is not a move.
      s.keydown(link("ada"), "ArrowUp").expectIgnored()
    }),
  )

  it.effect("with the sidebar folded, each pinned one is an icon in the strip", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, bots, ["bot:cy", "busy"])
      s.subscription('fleet:"live"', fleet())
      s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
      s.click(button("Hide the sidebar"))
      s.expect(HtmlLocator.role("link", { name: "cy" })).toExist()
      s.expect(HtmlLocator.role("link", { name: "Busy one" })).toExist()
      // The working one says so at its corner.
      s.expect(
        Locator.inside(
          HtmlLocator.role("link", { name: "Busy one" }),
          Locator.attr("data-kind", "working"),
        ),
      ).toExist()
    }),
  )

  it.effect("on a phone, Now's bar holds each pinned one, a tap away, in the person's order", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, bots, ["busy", "bot:cy"])
      s.subscription('fleet:"live"', fleet())
      s.expectMount(NowCarousel({ index: 0 })).expectMount(SwipeAway())
      const strip = Locator.inside(hooked("now-bar"), Locator.attr("aria-label", "Pinned"))
      s.expect(Locator.inside(strip, HtmlLocator.role("link", { name: "Busy one" })))
        .toExist()
        .expect(Locator.inside(strip, HtmlLocator.role("link", { name: "cy" })))
        .toExist()
        .expect(Locator.inside(strip, HtmlLocator.role("link", { name: "ada" })))
        .toBeAbsent()
    }),
  )

  it.effect("with nothing pinned, Now's bar has no strip", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, bots)
      s.expect(Locator.inside(hooked("now-bar"), Locator.attr("aria-label", "Pinned"))).toBeAbsent()
    }),
  )

  it.effect("a bot that asks is marked but keeps its place", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [
        bots[0]!,
        bots[1]!,
        { ...bots[2]!, held: false, terminal: "t9" },
      ])
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(botTerminal("cy", "t9", blocked("t9", 1, "answer: Go on? (Yes · No)"))),
        }),
      )
      s.expect(
        Locator.inside(Locator.attr("title", "cy"), Locator.attr("data-kind", "needs-you")),
      ).toExist()
      assert.deepStrictEqual(names(s, botList), ["ada", "bea", "cy"])
    }),
  )
})

describe("deleting a bot", () => {
  const fitty: Bot = {
    name: "fitty",
    folder: "/home/you/bots/fitty",
    machine: null,
    model: null,
    profile: null,
    channel: null,
    channels: [],
    args: [],
    ownMcpOnly: true,
    autostart: false,
    held: true,
    terminal: null,
    status: null,
  }
  const dialog = HtmlLocator.role("dialog", { name: "Delete fitty?" })
  const rows = HtmlLocator.role("list", { name: "Bots" })
  const classed = (name: string): Locator.Locator => ({
    description: name,
    all: (root) =>
      Locator.elements(root).filter((one) => (one.attrs?.class ?? "").split(" ").includes(name)),
  })
  const row = Locator.inside(rows, Locator.attr("title", "fitty"))
  /** The rail row's right click, then Delete… in its menu (the `n`th menu opened). */
  const chooseDelete = (s: Effect.Success<ReturnType<typeof scene>>, n = 1) => {
    s.fire(row, "contextmenu", { clientX: 40, clientY: 80 })
    s.childEmit(Menu, `menu-${n}`, MenuEvents.Picked({ value: "delete" }))
  }

  it.effect("a stopped bot's row menu ends in Delete…, set apart, in the bad colour", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [fitty])
      s.fire(row, "contextmenu", { clientX: 40, clientY: 80 })
      const items = s.all(classed("menu-item"))
      const last = items.at(-1)
      assert.include(last?.attrs?.class ?? "", "menu-item-danger")
      assert.include(last?.attrs?.class ?? "", "menu-item-apart")
      s.expect(Locator.inside(classed("menu-item-danger"), Locator.text("Delete…"))).toExist()
    }),
  )

  it.effect("Delete… asks once, says what stays, and Delete deletes it", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [fitty])
      chooseDelete(s)
      s.expect(dialog).toExist()
      s.expect(dialog).toHaveText(/throne forgets it/)
      s.expect(dialog).toHaveText(/\/home\/you\/bots\/fitty/)
      s.expect(dialog).toHaveText(/stays as it is/)
      // A stopped bot (fitty, retired): nothing to stop first.
      s.expect(Locator.inside(dialog, classed("delete-running"))).toBeAbsent()
      s.click(Locator.inside(dialog, button("Delete"))).expectExact(DeleteBot)
      assert.deepStrictEqual(s.pending[0]!.command.args, { name: "fitty" })
      s.expect(Locator.inside(dialog, button("Deleting…"))).toBeDisabled()
      s.resolve(DeleteBot, AppMessage.DeletedBot({ name: "fitty", reason: null })).expectHas(
        LoadBots,
      )
      s.expect(dialog).toBeAbsent()
      s.expect(Locator.text("Deleted fitty; its folder stays")).toExist()
      s.expect(row).toBeAbsent()
      s.resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
    }),
  )

  it.effect("Cancel does nothing; a refusal keeps the dialog open with why", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [fitty])
      chooseDelete(s)
      // Cancel is the dialog's close part: the kit asks to close, and nothing is sent.
      s.childEmit(Dialog, "delete-bot", {
        _tag: "RequestedClose",
        reason: "close-press",
      }).expectNone()
      s.expect(dialog).toBeAbsent()
      chooseDelete(s, 2)
      s.click(Locator.inside(dialog, button("Delete"))).expectExact(DeleteBot)
      s.resolve(DeleteBot, AppMessage.DeletedBot({ name: "fitty", reason: "refused for the test" }))
      s.expect(Locator.inside(dialog, HtmlLocator.role("alert"))).toHaveText(/refused for the test/)
      s.expect(row).toExist()
    }),
  )

  it.effect("Settings' Delete bot… (its page's RequestedDelete) opens the same dialog", () =>
    Effect.gen(function* () {
      const s = yield* scene(botRoute("fitty", "setup"), [fitty])
      s.expect(dialog).toBeAbsent()
      s.childEmit(BotPage, "fitty", BotPageEvents.RequestedDelete())
      s.expect(dialog).toExist()
      s.click(Locator.inside(dialog, button("Delete"))).expectHas(DeleteBot)
      // Its page went with it: to Bots, which lists what is left.
      s.resolve(DeleteBot, AppMessage.DeletedBot({ name: "fitty", reason: null })).expectHas(
        Router.Push,
      )
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name.endsWith("Router/Push"))?.command.args,
        { route: botsRoute },
      )
      s.resolve(Router.Push, "navigated" as never)
      s.resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
    }),
  )
})

const openAgentChat = (agent: Terminal, asks?: ReadonlyArray<Ask>) =>
  Effect.gen(function* () {
    const s = yield* scene(agentRoute("t1"), [], [], undefined, undefined, asks)
    const settle = () => {
      const has = (name: string) => s.pending.some((run) => run.command.name === name)
      if (has(MarkSeen.name))
        s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
      if (has(LoadChanges.name)) s.resolve(LoadChanges, Component.noop)
    }
    settle()
    s.subscription('fleet:"live"', AppMessage.ChangedFleet({ fleet: fleetOf(agent) }))
    settle()
    s.subscription(
      '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
      AppMessage.ChangedNarrow({ narrow: true }),
    )
    settle()
    s.expectMount(ModPanes({ address: "t1" }))
      .expectMount(NearTop())
      .expectMount(AwayFromLatest({ address: "t1" }))
      .expectMount(LastPromptSeen())
      .expectMount(PromptSlots({ address: "t1" }))
      .expectMount(ChatAttach({ machine: "" }))
    if (agent.program === "omp") s.expectMount(ChatOmpCatalog({ machine: "" }))
    return { s, settle }
  })

it.effect("omp settings target this session, not the message queue or a saved model role", () =>
  Effect.gen(function* () {
    const { s } = yield* openAgentChat({
      ...working("t1"),
      program: "omp",
      labels: { ...thrones, "throne.harness": "omp" },
    })
    s.expectMount(OrbSpin())
    s.mounted(ChatOmpCatalog, {
      models: ["@slow", "example/small"],
      aliases: {},
      efforts: ["low", "high"],
    })
    s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
    s.resolve(
      LoadTranscript,
      AppMessage.LoadedTranscript({
        address: "t1",
        from: "",
        cursor: "s:3",
        records: [
          { type: "model_change", model: "example/large" },
          { type: "thinking_level_change", thinkingLevel: "high", configured: null },
        ],
      }),
    )
    const effort = HtmlLocator.role("combobox", { name: "Thinking effort" })
    s.expect(effort).toHaveValue("high")
    s.childEmit(ModelPicker, "chat-model:t1", ModelPickerEvents.Chose({ value: "example/small" }))
    s.expectHas(SendToTerminal)
    assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
      terminal: "t1",
      text: "/switch example/small",
      chat: null,
      restore: "",
    })
    s.resolve(SendToTerminal, Component.noop)
    s.change(effort, "low").expectHas(SendToTerminal)
    assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
      terminal: "t1",
      text: "/effort low",
      chat: null,
      restore: "",
    })
    s.resolve(SendToTerminal, Component.noop)
  }),
)

it.effect("Claude Chat shows a running agent after launch, not after its completion notice", () =>
  Effect.gen(function* () {
    const { s } = yield* openAgentChat(terminal("t1", { labels: thrones }))
    s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
    s.resolve(
      LoadTranscript,
      AppMessage.LoadedTranscript({
        address: "t1",
        from: "",
        cursor: "s:3",
        records: [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  name: "Agent",
                  id: "a",
                  input: { subagent_type: "reviewer", description: "Review login" },
                },
              ],
            },
          },
          {
            type: "user",
            message: { content: [{ type: "tool_result", tool_use_id: "a" }] },
            toolUseResult: { status: "async_launched", agentId: "a1" },
          },
        ],
      }),
    )
    s.expect(withClass("subagents-dock")).toHaveText(/1 running.*reviewer.*Review login/)
    s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
    s.resolve(
      LoadTranscript,
      AppMessage.LoadedTranscript({
        address: "t1",
        from: "s:3",
        cursor: "s:4",
        records: [
          {
            type: "user",
            message: {
              content:
                "<task-notification><task-id>a1</task-id><status>completed</status></task-notification>",
            },
          },
        ],
      }),
    )
    s.expect(withClass("subagents-dock")).toBeAbsent()
  }),
)

it.effect("omp tasks and running subagents fold independently as progress arrives", () =>
  Effect.gen(function* () {
    const { s } = yield* openAgentChat(
      terminal("t1", { program: "omp", labels: { ...thrones, "throne.harness": "omp" } }),
    )
    const page = (from: string, cursor: string, records: unknown[]) => {
      s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
      s.resolve(
        LoadTranscript,
        AppMessage.LoadedTranscript({ address: "t1", from, cursor, records }),
      )
    }
    const result = (fields: Record<string, unknown>) => ({
      type: "user",
      message: { content: [{ type: "tool_result", ...fields }] },
    })
    page("", "s:3", [
      result({ throne_todos: [{ content: "Read code", status: "in_progress", phase: "Plan" }] }),
      result({
        throne_agents: [
          { id: "Auth", text: "Check tokens" },
          { id: "Web", text: "Update form" },
        ],
      }),
    ])
    const tasks = withClass("todos-head")
    const list = HtmlLocator.role("list", { name: "Running subagents" })
    s.expect(tasks).toHaveText(/0 of 1 done/)
    s.expect(withClass("todos")).toHaveText(/Plan.*Read code/)
    s.expect(list).toHaveText(/Auth.*Check tokens.*Web.*Update form/)
    s.click(button(/Tasks.*0 of 1 done/))
    s.expect(withClass("todos")).toBeAbsent()
    s.expect(list).toExist()
    s.click(button(/Subagents.*2 running/))
    page("s:3", "s:5", [
      result({ throne_todos: [{ content: "Read code", status: "completed" }] }),
      { type: "throne-agent-end", id: "Auth", status: "completed" },
    ])
    s.expect(list).toBeAbsent()
    s.expect(button(/Tasks.*1 of 1 done/)).toHaveAttribute("aria-expanded", "false")
    s.click(button(/Subagents.*1 running/))
    s.expect(list).toHaveText(/^WebUpdate form$/)
    s.click(button(/Tasks.*1 of 1 done/))
    s.expect(withClass("todo-done")).toHaveText(/Read code/)
    page("s:5", "s:7", [
      result({ throne_todos: [] }),
      { type: "throne-agent-end", id: "Web", status: "failed" },
    ])
    s.expect(tasks).toBeAbsent()
    s.expect(withClass("subagents-dock")).toBeAbsent()
  }),
)

it.effect("chat sends between foreground turns even while background agents keep working", () =>
  Effect.gen(function* () {
    const { s } = yield* openAgentChat({ ...working("t1"), title: "Login fix", labels: thrones })
    s.expectMount(OrbSpin())
    const box = HtmlLocator.role("textbox", { name: "Message Login fix" })
    s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
    s.resolve(
      LoadTranscript,
      AppMessage.LoadedTranscript({
        address: "t1",
        from: "",
        cursor: "s:4",
        records: [
          { type: "system", subtype: "turn_duration", timestamp: new Date(2).toISOString() },
          { type: "assistant", isSidechain: true },
          { type: "data-flow-records" },
        ],
      }),
    )
    s.type(box, "Send now")
    s.click(button("Send")).expectHas(SendToTerminal)
    assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
      terminal: "t1",
      text: "Send now",
      chat: "t1",
      restore: "Send now",
      after: "s:4",
    })
    s.expect(Locator.text("Sending… Send now")).toExist()
    s.resolve(SendToTerminal, AppMessage.AcceptedChat({ id: "t1" }))
    s.expect(Locator.text("Sending… Send now")).toBeAbsent()
    s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
    s.resolve(
      LoadTranscript,
      AppMessage.LoadedTranscript({
        address: "t1",
        from: "s:4",
        cursor: "s:5",
        records: [{ type: "api-request" }],
      }),
    )
    s.type(box, "Hold this")
    s.click(button("Send")).expectHas(QueueToTerminal)
    s.resolve(QueueToTerminal, AppMessage.AcceptedChat({ id: "t1" }))
  }),
)

describe("a chat whose session is not read", () => {
  const nothing = Locator.text("Nothing said yet.")
  const missing = Locator.text("Can't find Login fix's session — open the terminal.")
  const open = (route: ReturnType<typeof agentRoute>) =>
    Effect.gen(function* () {
      const s = yield* scene(route)
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
          ),
        }),
      )
      if (s.pending.some((run) => run.command.name === MarkSeen.name))
        s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
      if (s.pending.some((run) => run.command.name === LoadChanges.name))
        s.resolve(LoadChanges, Component.noop)
      return s
    })

  it.effect(
    "while it is read, the chat waits in its own shape and never says nothing was said",
    () =>
      Effect.gen(function* () {
        const s = yield* open(agentRoute("t1"))
        s.subscription(
          '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
          AppMessage.ChangedNarrow({ narrow: true }),
        )
        s.expectMount(ModPanes({ address: "t1" }))
        // The chat is there before its session is read: scrolled near its top it asks for the page before.
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(LastPromptSeen())
          .expectMount(PromptSlots({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
        s.expect(HtmlLocator.role("region", { name: "Chat with Login fix" }))
          .toHaveAttribute("aria-busy", "true")
          .expect(nothing)
          .toBeAbsent()
        // Nothing to wait for to write to it: the message goes to its terminal now.
        s.type(HtmlLocator.role("textbox", { name: "Message Login fix" }), "Before it loads")
        s.click(button("Send")).expectExact(SendToTerminal)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          terminal: "t1",
          text: "Before it loads",
          chat: "t1",
          restore: "Before it loads",
        })
        s.resolve(SendToTerminal, Component.noop)
      }),
  )

  it.effect("a send throne refuses puts the words back in the box", () =>
    Effect.gen(function* () {
      const s = yield* open(agentRoute("t1"))
      s.subscription(
        '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
        AppMessage.ChangedNarrow({ narrow: true }),
      )
      s.expectMount(ModPanes({ address: "t1" }))
      s.expectMount(NearTop())
        .expectMount(AwayFromLatest({ address: "t1" }))
        .expectMount(LastPromptSeen())
        .expectMount(PromptSlots({ address: "t1" }))
        .expectMount(ChatAttach({ machine: "" }))
      const box = HtmlLocator.role("textbox", { name: "Message Login fix" })
      s.type(box, "Keep these words")
      s.click(button("Send")).expectExact(SendToTerminal)
      s.expect(box).toHaveValue("")
      s.expect(Locator.text("Sending… Keep these words")).toExist()
      s.resolve(
        SendToTerminal,
        AppMessage.NotSentChat({
          id: "t1",
          text: "Keep these words",
          reason: "Not sent: it is waiting on a dialog; answer that first",
        }),
      )
      s.expect(box).toHaveValue("Keep these words")
    }),
  )

  it.effect(
    "a failed read says the session can't be found and offers the terminal, then shows it once read",
    () =>
      Effect.gen(function* () {
        const s = yield* open(agentRoute("t1"))
        s.subscription(
          '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
          AppMessage.ChangedNarrow({ narrow: true }),
        )
        s.expectMount(ModPanes({ address: "t1" }))
        // The chat is there before its session is read: scrolled near its top it asks for the page before.
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(LastPromptSeen())
          .expectMount(PromptSlots({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        s.expect(nothing)
          .toBeAbsent()
          .expect(Locator.text("Can't find Login fix's session — open the terminal."))
          .toExist()
          .expect(button("Open the terminal"))
          .toExist()
        // Read on the next tick: the conversation, and the notice gone.
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(
          LoadTranscript,
          AppMessage.LoadedTranscript({
            address: "t1",
            from: "",
            cursor: "s:2",
            records: [{ type: "user", message: { content: "Fix the login" } }],
          }),
        )
        s.expect(HtmlLocator.role("region", { name: "Chat with Login fix" }))
          .toHaveText(/Fix the login/)
          .expect(Locator.text("Can't find Login fix's session — open the terminal."))
          .toBeAbsent()
      }),
  )

  it.effect("an omp agent waiting for its first reply is reading its session, not missing", () =>
    Effect.gen(function* () {
      const omp = (
        status: { state: "working" | "done"; kind: null; msg: string | null } | null,
        turn = 0,
      ) =>
        terminal("t1", {
          title: "Login fix",
          program: "omp",
          status,
          statusMs: 1,
          turn,
          labels: { "throne.kind": "agent", "throne.harness": "omp" },
        })
      const { s, settle } = yield* openAgentChat(omp(null))
      // Its session is written at its first reply's end: the read finds none yet.
      s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
      if (s.pending.some((run) => run.command.name === LoadTranscript.name))
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
      // Launched, before herdr-core's status says anything: loading, never missing.
      s.expect(missing).toBeAbsent()
      s.expect(nothing).toBeAbsent()
      s.expect(Locator.text("Loading Login fix's session…")).toExist()
      // Working on its first reply: a wait, not a missing session either.
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(omp({ state: "working", kind: null, msg: null })),
        }),
      )
      settle()
      s.expect(missing).toBeAbsent()
      s.expect(Locator.text("Waiting for Login fix's reply…")).toExist()
      s.expectMount(OrbSpin())
      // The turn over with no session written: now the chat can say it found none.
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(omp({ state: "done", kind: null, msg: "All green." }, 1)),
        }),
      )
      settle()
      s.expect(missing).toExist()
      s.expect(Locator.text("Waiting for Login fix's reply…")).toBeAbsent()
    }),
  )

  it.effect(
    "an omp agent's first turn shows what was asked and its reply before its session is written",
    () =>
      Effect.gen(function* () {
        const { s } = yield* openAgentChat(
          terminal("t1", {
            title: "Login fix",
            program: "omp",
            labels: { ...thrones, "throne.harness": "omp", "throne.ompStream": "1" },
          }),
        )
        // Its stream, its first read: what was asked, and the reply under way, before
        // any transcript is read at all.
        s.subscription('sdk-stream:"t1"', AppMessage.TickedSdkStream())
        const load = s.pending.find((run) => run.command.name === LoadSdkStream.name)!
        assert.deepStrictEqual(load.command.args, { address: "t1", after: 0 })
        s.resolve(
          LoadSdkStream,
          AppMessage.LoadedSdkStream({
            address: "t1",
            from: 0,
            next: 10,
            busy: true,
            error: null,
            session: "omp-a",
            prompt: "Fix the login",
            events: [
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "message_start", message: { id: "omp:1" } },
              },
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: { type: "content_block_start", content_block: { type: "text", text: "" } },
              },
              {
                type: "stream_event",
                parent_tool_use_id: null,
                event: {
                  type: "content_block_delta",
                  delta: { type: "text_delta", text: "On it" },
                },
              },
            ],
          }),
        )
        for (let step = 0; step < 2; step++)
          s.subscription('live-reveal:"t1"', AppMessage.TickedLiveReveal({ address: "t1" }))
        s.expect(Locator.text("Fix the login")).toExist()
        s.expect(Locator.text("On it")).toExist()
        s.expect(missing).toBeAbsent()
        // The session's path is known before its first message is written: an empty page,
        // and the live turn still stands in for it.
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(
            LoadTranscript,
            AppMessage.LoadedTranscript({
              address: "t1",
              from: "",
              cursor: "omp-a:1",
              records: [],
            }),
          )
        s.expect(Locator.text("Fix the login")).toExist()
        s.expect(Locator.text("On it")).toExist()
        // Its session written whole at the reply's end: one copy, the transcript's.
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(
          LoadTranscript,
          AppMessage.LoadedTranscript({
            address: "t1",
            from: "omp-a:1",
            cursor: "omp-a:2",
            records: [
              { type: "user", message: { content: "Fix the login" } },
              {
                type: "assistant",
                message: { id: "omp:1", content: [{ type: "text", text: "On it now." }] },
              },
            ],
          }),
        )
        s.expect(Locator.text("On it now.")).toExist()
        s.expect(withClass("chat-live")).toBeAbsent()
      }),
  )
})

describe("a chat's attachments", () => {
  const sending = {
    key: "f1",
    name: "shot.png",
    image: true,
    state: "sending" as const,
    sent: 0,
    size: 2048,
    path: null,
    error: null,
  }
  const open = () =>
    Effect.gen(function* () {
      const s = yield* scene(agentRoute("t1"))
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(
            terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
          ),
        }),
      )
      if (s.pending.some((run) => run.command.name === MarkSeen.name))
        s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
      if (s.pending.some((run) => run.command.name === LoadChanges.name))
        s.resolve(LoadChanges, Component.noop)
      s.subscription(
        '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
        AppMessage.ChangedNarrow({ narrow: true }),
      )
      s.expectMount(ModPanes({ address: "t1" }))
      // The chat is there before its session is read: scrolled near its top it asks for the page before.
      s.expectMount(NearTop())
        .expectMount(AwayFromLatest({ address: "t1" }))
        .expectMount(LastPromptSeen())
        .expectMount(PromptSlots({ address: "t1" }))
        .expectMount(ChatAttach({ machine: "" }))
      s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
      s.resolve(
        LoadTranscript,
        AppMessage.LoadedTranscript({
          address: "t1",
          from: "",
          cursor: "s:1",
          records: [{ type: "user", message: { content: "Fix the login" } }],
        }),
      )
      return s
    })

  it.effect(
    "picked files upload as chips, an image's with its thumbnail, and Send carries their paths after the words",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        // No field for typing a path any more.
        s.expect(button("Add path")).toBeAbsent()
        s.expect(HtmlLocator.role("textbox", { name: "A file path to paste into the message" }))
          .toBeAbsent()
          .expect(button("Attach files"))
          .toExist()
        const files = HtmlLocator.role("list", { name: "Attached files" })
        s.mounted(ChatAttach, sending)
        s.expect(files).toHaveText(/shot\.png\s*Uploading 0% of 2 KB/)
        // Still going: nothing is sent.
        s.expect(button("Send")).toBeDisabled()
        s.mounted(ChatAttach, { ...sending, sent: 1024 })
        s.expect(files).toHaveText(/Uploading 50% of 2 KB/)
        s.mounted(ChatAttach, {
          ...sending,
          state: "landed",
          sent: 2048,
          path: "/home/me/.throne/uploads/dropped-files/2026-11-29-101010-shot.png",
        })
        s.expect(files).toHaveText(/^(?![\s\S]*Uploading)/)
        s.expect(
          Locator.attr(
            "src",
            "/api/file/raw?path=%2Fhome%2Fme%2F.throne%2Fuploads%2Fdropped-files%2F2026-11-29-101010-shot.png",
          ),
        ).toExist()
        const notes = { ...sending, key: "f2", name: "notes.txt", image: false, size: 5 }
        s.mounted(ChatAttach, notes)
        s.mounted(ChatAttach, {
          ...notes,
          state: "landed",
          sent: 5,
          path: "/home/me/.throne/uploads/dropped-files/2026-11-29-101011-notes.txt",
        })
        s.type(HtmlLocator.role("textbox", { name: "Message Login fix" }), "Look at these")
        s.click(button("Send")).expectExact(SendToTerminal)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          terminal: "t1",
          text: "Look at these /home/me/.throne/uploads/dropped-files/2026-11-29-101010-shot.png /home/me/.throne/uploads/dropped-files/2026-11-29-101011-notes.txt",
          chat: "t1",
          restore: "Look at these",
        })
        s.resolve(SendToTerminal, Component.noop)
        s.expect(files).toBeAbsent()
      }),
  )

  it.effect(
    "a photo sent with no words goes with some: a bare image path would sit in Claude Code's prompt unsent",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        s.mounted(ChatAttach, sending)
        s.mounted(ChatAttach, {
          ...sending,
          state: "landed",
          sent: 2048,
          path: "/home/me/.throne/uploads/dropped-files/2026-12-05-044117-image.jpeg",
        })
        s.click(button("Send")).expectExact(SendToTerminal)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          terminal: "t1",
          text: "Attached: /home/me/.throne/uploads/dropped-files/2026-12-05-044117-image.jpeg",
          chat: "t1",
          restore: "",
        })
        s.resolve(SendToTerminal, Component.noop)
      }),
  )

  it.effect("a refused upload says why; a chip removed is not sent, even one still going", () =>
    Effect.gen(function* () {
      const s = yield* open()
      const files = HtmlLocator.role("list", { name: "Attached files" })
      s.mounted(ChatAttach, sending)
      s.mounted(ChatAttach, { ...sending, key: "f2", name: "big.bin", image: false })
      s.mounted(ChatAttach, {
        ...sending,
        key: "f2",
        name: "big.bin",
        image: false,
        state: "failed",
        error: "file too large",
      })
      s.expect(HtmlLocator.role("alert")).toHaveText("Not attached: file too large")
      s.click(button("Remove big.bin"))
      s.expect(HtmlLocator.role("alert")).toBeAbsent()
      // Removed while it uploads: its landing later does not bring it back.
      s.click(button("Remove shot.png"))
      s.expect(files).toBeAbsent()
      s.mounted(ChatAttach, { ...sending, state: "landed", path: "/u/shot.png" })
      s.expect(files).toBeAbsent()
      s.type(HtmlLocator.role("textbox", { name: "Message Login fix" }), "Just words")
      s.click(button("Send")).expectExact(SendToTerminal)
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
        terminal: "t1",
        text: "Just words",
        chat: "t1",
        restore: "Just words",
      })
      s.resolve(SendToTerminal, Component.noop)
    }),
  )
})

describe("forking a bot", () => {
  const stub: Bot = {
    name: "stub",
    folder: "/home/you/bots/stub",
    machine: null,
    model: null,
    profile: null,
    channel: null,
    channels: [],
    args: [],
    ownMcpOnly: true,
    autostart: false,
    held: false,
    terminal: "t9",
    status: null,
  }
  const running = AppMessage.ChangedFleet({ fleet: fleetOf(botTerminal("stub", "t9")) })
  const rows = HtmlLocator.role("list", { name: "Bots" })
  const row = Locator.inside(rows, Locator.attr("title", "stub"))
  const menuItem = (label: string): Locator.Locator => ({
    description: `menu item ${label}`,
    all: (root) =>
      Locator.elements(root).filter(
        (one) =>
          (one.attrs?.class ?? "").split(" ").includes("menu-item") &&
          Locator.textOf(one).trim() === label,
      ),
  })
  const forked = (s: Effect.Success<ReturnType<typeof scene>>) => {
    const run = s.pending.find((one) => one.command.name === ForkAgent.name)
    assert.ok(run, "a fork is pending")
    assert.deepStrictEqual(run.command.args, { address: "t9", title: "stub" })
    s.resolve(ForkAgent, AppMessage.Answered({ text: "Forked stub.", error: false }))
  }

  it.effect("a running bot's row menu has Fork, which forks its session", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [stub])
      s.subscription('fleet:"live"', running)
      s.fire(row, "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(menuItem("Fork")).toExist()
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "fork" }))
      forked(s)
    }),
  )

  it.effect("a stopped bot's row menu has no Fork", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [{ ...stub, held: true, terminal: null }])
      s.fire(row, "contextmenu", { clientX: 40, clientY: 80 })
      s.expect(menuItem("Open")).toExist()
      s.expect(menuItem("Fork")).toBeAbsent()
    }),
  )

  it.effect("its page's Fork forks it into a new agent nested under it", () =>
    Effect.gen(function* () {
      const s = yield* scene(botRoute("stub", "setup"), [stub])
      s.subscription('fleet:"live"', running)
      // The bot's own session, which its page holds for its Chat.
      s.expectMount(NearTop())
        .expectMount(AwayFromLatest({ address: "t9" }))
        .expectMount(LastPromptSeen())
        .expectMount(PromptSlots({ address: "t9" }))
        .expectMount(ChatAttach({ machine: "" }))
      s.childEmit(BotPage, "stub", BotPageEvents.RequestedFork())
      forked(s)
    }),
  )
})

/** A changed file's diff, unfolded in Changes. */
const diffOf = (path: string) => HtmlLocator.role("region", { name: `Diff of ${path}` })

describe("an agent's Changes", () => {
  const changes = AppMessage.LoadedChanges({
    address: "t1",
    changes: {
      repository: true,
      branch: "fix-login",
      files: [
        { path: "src/a.ts", status: "modified" },
        { path: "src/b.ts", status: "added" },
      ],
      diff: [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1 +1 @@",
        "-const a = 1",
        "+const a = 2",
        "diff --git a/src/b.ts b/src/b.ts",
        "--- /dev/null",
        "+++ b/src/b.ts",
        "@@ -0,0 +1 @@",
        "+export const b = 3",
      ].join("\n"),
      truncated: false,
    },
  })

  it.effect(
    "each file's row unfolds its diff beneath it, several at once, and all fold again",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({ fleet: fleetOf(terminal("t1", { title: "Login fix" })) }),
        )
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, changes)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
        // The pane shown, its Files switched to what changed (the count is the switch's).
        s.click(button("Show the pane: its Files"))
        s.resolve(SavePane, Component.noop)
        s.expect(button("Hide the pane")).toExist()
        s.expect(HtmlLocator.role("radio", { name: /Changes\s*2/ })).toExist()
        s.click(HtmlLocator.role("radio", { name: /Changes/ }))
        s.resolve(SavePane, Component.noop)
        // They start folded: the list alone.
        s.expect(diffOf("src/a.ts")).toBeAbsent().expect(diffOf("src/b.ts")).toBeAbsent()
        s.click(button(/src\/a\.ts/))
          .expect(diffOf("src/a.ts"))
          .toHaveText(/const a = 2/)
          .expect(diffOf("src/b.ts"))
          .toBeAbsent()
        s.click(button(/src\/b\.ts/))
          .expect(diffOf("src/a.ts"))
          .toExist()
          .expect(diffOf("src/b.ts"))
          .toHaveText(/export const b = 3/)
        s.click(button("Collapse all"))
          .expect(diffOf("src/a.ts"))
          .toBeAbsent()
          .expect(diffOf("src/b.ts"))
          .toBeAbsent()
        s.click(button("Expand all"))
          .expect(diffOf("src/a.ts"))
          .toExist()
          .expect(diffOf("src/b.ts"))
          .toExist()
        // A row clicked again folds its own diff only.
        s.click(button(/src\/a\.ts/))
          .expect(diffOf("src/a.ts"))
          .toBeAbsent()
          .expect(diffOf("src/b.ts"))
          .toExist()
      }),
  )
})

describe("an alert of throne's own", () => {
  it.effect("reads as an alert, with Dismiss and nothing to answer", () =>
    Effect.gen(function* () {
      const s = yield* scene(nowRoute, [], [], undefined, undefined, [
        ask("a1", 0, {
          bot: "",
          alert: true,
          options: [],
          allow_other: false,
          agent: { address: "", title: "Throne", source: "tool" },
        }),
      ])
      s.expectMount(NowCarousel({ index: 0 }))
      const card = Locator.attr("data-alert", "")
      s.expect(card).toHaveText(/Alert/)
      s.expect(Locator.attr("aria-label", "Alert from Throne")).toExist()
      s.expect(Locator.inside(card, button("Dismiss Throne's alert"))).toExist()
      s.expect(Locator.inside(card, HtmlLocator.role("textbox"))).toBeAbsent()
    }),
  )
})

describe("an agent's Asks tab", () => {
  it.effect("is there while it has an ask open, answers it, and goes once none are", () =>
    Effect.gen(function* () {
      const asked = ask("a1", 0, { bot: "", agent: { address: "t1", title: "t1", source: "tool" } })
      const { s } = yield* openAgentChat(
        terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
        [asked],
      )
      const tab = button(/^Asks/)
      const card = Locator.attr("data-pane-ask", "a1")
      const inChat = Locator.attr("data-ask", "a1")
      s.expect(tab).toExist().expect(card).toExist().expect(inChat).toExist()
      s.click(tab)
      s.resolve(SavePane, Component.noop)
      // Its Asks shown, the chat leaves the ask to them.
      s.expect(inChat).toBeAbsent()
      s.click(Locator.inside(card, button("Yes"))).expectHas(AnswerAsk)
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === AnswerAsk.name)?.command.args,
        { id: "a1", choice: "yes", other: null },
      )
      s.resolve(AnswerAsk, AppMessage.SettledAsk({ ask: { ...asked, state: "answered" } }))
      s.expect(card).toBeAbsent().expect(tab).toBeAbsent()
    }),
  )
})

describe("an ask in an agent's Chat", () => {
  it.effect(
    "Minimize puts it down to its question in one line, still open, and Expand brings it back",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"), [], [], undefined, undefined, [
          ask("a1", 0, { bot: "", agent: { address: "t1", title: "t1", source: "tool" } }),
        ])
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
            ),
          }),
        )
        const settle = () => {
          const has = (name: string) => s.pending.some((run) => run.command.name === name)
          if (has(MarkSeen.name))
            s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
          if (has(LoadChanges.name)) s.resolve(LoadChanges, Component.noop)
          if (has(LoadTranscript.name))
            s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        }
        settle()
        s.subscription(
          '@effect/ui/html/mediaQuery:"(max-width: 859.98px)"',
          AppMessage.ChangedNarrow({ narrow: true }),
        )
        settle()
        s.expectMount(ModPanes({ address: "t1" }))
          .expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(LastPromptSeen())
          .expectMount(PromptSlots({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
        const card = Locator.attr("data-ask", "a1")
        const yes = Locator.inside(card, button("Yes"))
        s.expect(yes).toExist()
        s.click(Locator.inside(card, button(/^Minimize .+ question$/)))
        s.expect(yes)
          .toBeAbsent()
          .expect(card)
          .toHaveText(/Question a1\?/)
          // Dismiss stays in reach: the ask is as open as it was.
          .expect(Locator.inside(card, button(/^Dismiss .+ question$/)))
          .toExist()
        s.click(Locator.inside(card, button(/^Expand .+ question$/)))
        s.expect(yes).toExist()
      }),
  )

  it.effect("an omp agent's hook ask is drawn in its Chat and answered there", () =>
    Effect.gen(function* () {
      const asked = ask("a1", 0, {
        bot: "",
        question: "How often should the digest go out?",
        options: [
          { id: "weekly", label: "Weekly" },
          { id: "daily", label: "Daily" },
        ],
        agent: { address: "t1", title: "Login fix", source: "hook" },
      })
      const { s } = yield* openAgentChat(
        terminal("t1", {
          title: "Login fix",
          program: "omp",
          labels: { ...thrones, "throne.harness": "omp", "throne.ompStream": "1" },
        }),
        [asked],
      )
      const card = Locator.attr("data-ask", "a1")
      s.expect(card).toExist()
      s.expect(Locator.inside(card, Locator.text("How often should the digest go out?"))).toExist()
      s.click(Locator.inside(card, button("Weekly"))).expectHas(AnswerAsk)
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === AnswerAsk.name)?.command.args,
        { id: "a1", choice: "weekly", other: null },
      )
      s.resolve(AnswerAsk, AppMessage.SettledAsk({ ask: { ...asked, state: "answered" } }))
    }),
  )

  it.effect("a Claude Code hook ask stays out of its Chat: its session's dialog is the card", () =>
    Effect.gen(function* () {
      const { s } = yield* openAgentChat(
        terminal("t1", { title: "Login fix", program: "claude", labels: thrones }),
        [ask("a1", 0, { bot: "", agent: { address: "t1", title: "Login fix", source: "hook" } })],
      )
      s.expect(Locator.attr("data-ask", "a1")).toBeAbsent()
    }),
  )
})
