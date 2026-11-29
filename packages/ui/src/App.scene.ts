import { AwayFromLatest, ChatAttach, NearTop } from "./agent/Chat.ts"
import { AnswerPastes } from "./now/answerFiles.ts"
import { FocusAndSelect } from "./ui/HeaderBar.ts"
import { Component, Router } from "@effect/ui"
import { Dialog, Menu, MenuEvents } from "@effect/ui-kit"
import { ModPanes } from "./agent/ModPanes.ts"
import { PaintChrome } from "./shell/chrome.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { HtmlCommand } from "@effect/ui/html"
import type { Bot } from "@lasso/protocol"
import { App } from "./App.ts"
import { BotPage, BotPageEvents } from "./bot/Bot.ts"
import {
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
  LoadTranscript,
  RenameTerminal,
  ScrollChatToLatest,
  SendToTerminal,
  LoadUsage,
  MarkSeen,
  SaveUiState,
  RenderTexture,
  SaveBotOrder,
  SavePin,
  DeleteBot,
} from "./commands.ts"
import {
  blocked,
  bot as botTerminal,
  done,
  lassos,
  terminal,
  working,
} from "./domain/fleet.fixtures.ts"
import type { Fleet } from "./domain/fleet.ts"
import { AppMessage } from "./messages.ts"
import { agentRoute, botRoute, botsRoute, nowRoute, settingsRoute } from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "devbox",
  connected: true,
  terminals,
})
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const scene = (route = nowRoute, bots: ReadonlyArray<Bot> = []) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LostAsks({ absent: true }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots }))
      .resolve(LoadParked, AppMessage.LoadedParked({ parked: [] }))
      .resolve(LoadProjects, AppMessage.LoadedProjects({ projects: [] }))
      .resolve(LoadUiState, AppMessage.LoadedUiState({ folded: {}, agentOrder: null }))
      .resolve(LoadModels, Component.noop)
      .resolve(LoadProviders, Component.noop)
      .resolve(LoadMachines, AppMessage.LoadedMachines({ machines: [] }))
      .resolve(LoadUsage, AppMessage.LostUsage({ absent: true }))
      .resolve(LoadAppearance, AppMessage.LostAppearance({ absent: true }))
    if (s.pending.some((run) => run.command.name === RenderTexture.name))
      s.resolve(RenderTexture, Component.noop)
    // The page root painted in the theme (the iOS status bar strip).
    s.expectMount(PaintChrome({ color: "#1b0a2c", scheme: "dark" }))
    s.expectMount(AnswerPastes({}))
    return s
  })

describe("Settings › Appearance › Text", () => {
  it.effect("offers the chat's and the terminal's text, with the heavier defaults", () =>
    Effect.gen(function* () {
      const s = yield* scene(settingsRoute("appearance"))
      s.expect(HtmlLocator.role("region", { name: "Text" }))
        .toExist()
        .expect(HtmlLocator.role("slider", { name: "Bold weight" }))
        .toHaveValue("700")
        .expect(HtmlLocator.role("slider", { name: "Line length" }))
        .toHaveValue("72")
        .expect(button("Reset terminal text"))
        .toExist()
    }),
  )
})

describe("the app on screen", () => {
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
              done("t2", 2, { labels: lassos }),
              working("t3"),
              terminal("t4", { labels: lassos }),
            ),
          }),
        )
        s.expect(Locator.text("One")).toExist()
        s.expect(HtmlLocator.role("heading", { name: "Tea or coffee?" })).toExist()
        s.expect(HtmlLocator.role("region", { name: "Finished since you looked" })).toExist()
        s.expect(button("Mark all done")).toExist()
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
    "an agent's page is one row of header over its terminal, and Split asks the server for a shell",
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
        s.expect(button(/Split/)).toExist()
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: true }))
      }),
  )

  it.effect(
    "an agent's header: every action an icon, no ⋯ when they fit, and its title renamed in place",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { title: "Login fix", program: "claude", labels: lassos }),
            ),
          }),
        )
        if (s.pending.some((run) => run.command.name === MarkSeen.name))
          s.resolve(MarkSeen, AppMessage.FailedMarkSeen({ terminal: "t1", turn: 0 }))
        if (s.pending.some((run) => run.command.name === LoadChanges.name))
          s.resolve(LoadChanges, Component.noop)
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        // The rail's row has its own ⋯; the header adds none while its icons fit.
        s.expect(HtmlLocator.role("button", { name: "More for Login fix" }))
          .toHaveCount(1)
          .expect(HtmlLocator.role("button", { name: "Close" }))
          .toExist()
          .expect(HtmlLocator.role("button", { name: "Split" }))
          .toExist()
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
    "a chat is turns: the ask heads it, the work folds into one line that opens onto runs of tool calls, the answer reads in full",
    () =>
      Effect.gen(function* () {
        const s = yield* scene(agentRoute("t1"))
        s.subscription(
          'fleet:"live"',
          AppMessage.ChangedFleet({
            fleet: fleetOf(
              terminal("t1", { title: "Login fix", program: "claude", labels: lassos }),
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
        // Until its session is read the chat is drawn waiting: its composer there, disabled.
        s.expect(HtmlLocator.role("textbox", { name: "Message Login fix" })).toBeDisabled()
        // Its Chat shows other mods' panes too, as the lasso mod mirrors them.
        s.expectMount(ModPanes({ address: "t1" }))
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        // Scrolled near its top, the chat asks for the page before.
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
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
        s.expect(turn).toHaveText(/You\s*Fix the login/)
        s.expect(turn).toHaveText(/Fixed: the form posts/)
        // The work is one line, folded: its narration and calls are not on screen.
        const work = button(/Worked · ran 2 commands, read 1 file/)
        s.expect(work).toExist()
        s.expect(turn).toHaveText(/^(?![\s\S]*Looking at the form)/)
        s.click(work)
        s.expect(turn).toHaveText(/Looking at the form/)
        const run = button(/Ran 2 commands · Read 1 file/)
        s.expect(run).toExist()
        s.click(run)
        s.expect(turn).toHaveText(/Ran\s*bun test/)
        s.expect(turn).toHaveText(/Read\s*login\.ts\s*\/w\/src/)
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
              terminal("t1", { title: "Login fix", program: "claude", labels: lassos }),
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
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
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
                        lasso_image: "s:1:0",
                      },
                      { type: "text", text: "Same problem, different shape." },
                    ],
                  },
                },
              ],
            }),
          )
        const turn = HtmlLocator.role("region", { name: "Chat with Login fix" })
        s.expect(turn).toHaveText(/You\s*Same problem, different shape\./)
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
              terminal("idle", { title: "Idle one", labels: lassos, cwd: "/work/api" }),
              { ...working("busy"), title: "Busy one", labels: lassos },
              { ...blocked("asks", 5), title: "Asking one", labels: lassos },
            ),
          }),
        )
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

describe("pinned agents", () => {
  const flat = HtmlLocator.role("region", { name: "By priority" })
  const idle = Locator.inside(flat, Locator.attr("title", "Idle one"))
  const fleet = () =>
    AppMessage.ChangedFleet({
      fleet: fleetOf(
        terminal("idle", { title: "Idle one", labels: lassos, cwd: "/work/api" }),
        { ...working("busy"), title: "Busy one", labels: lassos },
        { ...blocked("asks", 5), title: "Asking one", labels: lassos },
      ),
    })

  it.effect(
    "a row's right click pins it to the top, marked, kept by lasso; Unpin puts it back in its place",
    () =>
      Effect.gen(function* () {
        const s = yield* scene()
        s.subscription('fleet:"live"', fleet())
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.fire(idle, "contextmenu", { clientX: 40, clientY: 80 })
        s.expect(Locator.text("Pin to top")).toExist()
        s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "pin" })).expectExact(SavePin)
        assert.deepStrictEqual(s.pending[0]!.command.args, {
          terminal: "idle",
          pinned: true,
          rev: 1,
        })
        // On screen at once, before lasso answers.
        s.expect(flat).toHaveText(/Idle one.*Asking one.*Busy one/s)
        s.expect(Locator.inside(flat, HtmlLocator.role("img", { name: "pinned" }))).toExist()
        s.resolve(SavePin, AppMessage.SavedPins({ rev: 1, pins: ["idle"] }))
        s.expect(flat).toHaveText(/Idle one.*Asking one.*Busy one/s)

        s.fire(idle, "contextmenu", { clientX: 40, clientY: 80 })
        s.expect(Locator.text("Pin to top")).toBeAbsent()
        s.childEmit(Menu, "menu-2", MenuEvents.Picked({ value: "unpin" })).expectExact(SavePin)
        assert.deepStrictEqual(s.pending[0]!.command.args, {
          terminal: "idle",
          pinned: false,
          rev: 2,
        })
        s.resolve(SavePin, AppMessage.SavedPins({ rev: 2, pins: [] }))
        s.expect(flat).toHaveText(/Asking one.*Busy one.*Idle one/s)
        s.expect(Locator.inside(flat, HtmlLocator.role("img", { name: "pinned" }))).toBeAbsent()
      }),
  )

  it.effect("grouped, the pinned ones are a list of their own above the projects", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.subscription('fleet:"live"', fleet())
      s.fire(idle, "contextmenu", { clientX: 40, clientY: 80 })
      s.childEmit(Menu, "menu-1", MenuEvents.Picked({ value: "pin" })).expectExact(SavePin)
      s.resolve(SavePin, AppMessage.SavedPins({ rev: 1, pins: ["idle"] }))
      s.click(button("Agents by priority; list them by project")).expectHas(SaveUiState)
      s.resolve(SaveUiState, Component.noop)
      s.expect(
        Locator.inside(
          HtmlLocator.role("region", { name: "Pinned" }),
          Locator.attr("title", "Idle one"),
        ),
      ).toExist()
    }),
  )
})

describe("the bots' order", () => {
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
  const list = HtmlLocator.role("list", { name: "Bots" })
  const link = (name: string) => Locator.inside(list, Locator.attr("title", name))
  /** The bot rows' names, top to bottom. */
  const shown = (s: { all: (l: Locator.Locator) => ReadonlyArray<Locator.Node> }) =>
    s.all(Locator.inside(list, HtmlLocator.role("link"))).map((one) => one.attrs?.title)
  const hooked = (hook: string): Locator.Locator => ({
    description: hook,
    all: (root) =>
      Locator.elements(root).filter((one) => (one.attrs?.class ?? "").split(" ").includes(hook)),
  })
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
  const withBots = scene(nowRoute, bots)
  /** A list read arriving, as the polls bring it. */
  const listed = (listedBots: ReadonlyArray<Bot>) => AppMessage.LoadedBots({ bots: listedBots })

  it.effect(
    "a drag on a row shows where it lands, and the drop keeps the order on the server",
    () =>
      Effect.gen(function* () {
        const s = yield* withBots
        assert.deepStrictEqual(shown(s), ["ada", "bea", "cy"])
        // A press measures the rows; nothing moves until it has gone a few pixels.
        s.fire(link("ada"), "pointerdown", { button: 0, y: 15, pointerType: "mouse" })
        s.resolve(HtmlCommand.Measure, rect(0))
          .resolve(HtmlCommand.Measure, rect(30))
          .resolve(HtmlCommand.Measure, rect(60))
        s.fire(list, "pointermove", { y: 17 })
        s.expect(hooked("row-lifted")).toBeAbsent()
        // Past the last row's middle: the line shows under cy, ada lifted.
        s.fire(list, "pointermove", { y: 80 })
        s.expect(hooked("row-lifted")).toExist()
        s.expect(Locator.inside(hooked("row-drop-after"), Locator.attr("title", "cy"))).toExist()
        s.fireDocument("pointerup", { y: 80 }).expectHas(SaveBotOrder)
        assert.deepStrictEqual(
          s.pending.find((run) => run.command.name === SaveBotOrder.name)?.command.args,
          { names: ["bea", "cy", "ada"] },
        )
        // On screen at once; a list read before the save answered keeps the new order.
        assert.deepStrictEqual(shown(s), ["bea", "cy", "ada"])
        s.keepPending(SaveBotOrder).subscription('clock:"1 second"', listed(bots))
        assert.deepStrictEqual(shown(s), ["bea", "cy", "ada"])
        s.resolve(SaveBotOrder, AppMessage.SavedBotOrder({ bots: [bots[1]!, bots[2]!, bots[0]!] }))
        assert.deepStrictEqual(shown(s), ["bea", "cy", "ada"])
        s.expect(hooked("row-drop-after")).toBeAbsent()
      }),
  )

  it.effect("a press that barely moves is a click: nothing is saved", () =>
    Effect.gen(function* () {
      const s = yield* withBots
      s.fire(link("bea"), "pointerdown", { button: 0, y: 45, pointerType: "mouse" })
      s.resolve(HtmlCommand.Measure, rect(0))
        .resolve(HtmlCommand.Measure, rect(30))
        .resolve(HtmlCommand.Measure, rect(60))
      s.fire(list, "pointermove", { y: 47 })
      s.fireDocument("pointerup", { y: 47 })
      assert.isUndefined(s.pending.find((run) => run.command.name === SaveBotOrder.name))
      assert.deepStrictEqual(shown(s), ["ada", "bea", "cy"])
    }),
  )

  it.effect("Alt+arrows move the focused row one place and keep the order on the server", () =>
    Effect.gen(function* () {
      const s = yield* withBots
      s.keydown(link("cy"), "ArrowUp", { alt: true }).expectHas(SaveBotOrder)
      assert.deepStrictEqual(
        s.pending.find((run) => run.command.name === SaveBotOrder.name)?.command.args,
        { names: ["ada", "cy", "bea"] },
      )
      assert.deepStrictEqual(shown(s), ["ada", "cy", "bea"])
      s.resolve(HtmlCommand.Focus, { found: true })
      s.resolve(SaveBotOrder, AppMessage.SavedBotOrder({ bots: [bots[0]!, bots[2]!, bots[1]!] }))
      // At the top already: nothing to do.
      s.keydown(link("ada"), "ArrowUp", { alt: true })
      assert.isUndefined(s.pending.find((run) => run.command.name === SaveBotOrder.name))
      // A plain arrow is not a move.
      s.keydown(link("cy"), "ArrowDown").expectIgnored()
      assert.isUndefined(s.pending.find((run) => run.command.name === SaveBotOrder.name))
    }),
  )

  it.effect("a bot that asks is marked but keeps its place in the person's order", () =>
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
      assert.deepStrictEqual(shown(s), ["ada", "bea", "cy"])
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
      s.expect(dialog).toHaveText(/lasso forgets it/)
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

describe("a chat whose session is not read", () => {
  const nothing = Locator.text("Nothing said yet.")
  const open = (route: ReturnType<typeof agentRoute>) =>
    Effect.gen(function* () {
      const s = yield* scene(route)
      s.subscription(
        'fleet:"live"',
        AppMessage.ChangedFleet({
          fleet: fleetOf(terminal("t1", { title: "Login fix", program: "claude", labels: lassos })),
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
        s.expect(HtmlLocator.role("region", { name: "Chat with Login fix" }))
          .toHaveAttribute("aria-busy", "true")
          .expect(nothing)
          .toBeAbsent()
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
        s.subscription('transcript:"2 seconds"', AppMessage.TickedTranscript())
        if (s.pending.some((run) => run.command.name === LoadTranscript.name))
          s.resolve(LoadTranscript, AppMessage.LostTranscript({ address: "t1", absent: false }))
        s.expectMount(NearTop())
          .expectMount(AwayFromLatest({ address: "t1" }))
          .expectMount(ChatAttach({ machine: "" }))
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
          fleet: fleetOf(terminal("t1", { title: "Login fix", program: "claude", labels: lassos })),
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
      s.expectMount(NearTop())
        .expectMount(AwayFromLatest({ address: "t1" }))
        .expectMount(ChatAttach({ machine: "" }))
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
          path: "/home/me/.lasso/uploads/dropped-files/2026-11-29-101010-shot.png",
        })
        s.expect(files).toHaveText(/^(?![\s\S]*Uploading)/)
        s.expect(
          Locator.attr(
            "src",
            "/api/file/raw?path=%2Fhome%2Fme%2F.lasso%2Fuploads%2Fdropped-files%2F2026-11-29-101010-shot.png",
          ),
        ).toExist()
        const notes = { ...sending, key: "f2", name: "notes.txt", image: false, size: 5 }
        s.mounted(ChatAttach, notes)
        s.mounted(ChatAttach, {
          ...notes,
          state: "landed",
          sent: 5,
          path: "/home/me/.lasso/uploads/dropped-files/2026-11-29-101011-notes.txt",
        })
        s.type(HtmlLocator.role("textbox", { name: "Message Login fix" }), "Look at these")
        s.click(button("Send")).expectExact(SendToTerminal)
        assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
          terminal: "t1",
          text: "Look at these /home/me/.lasso/uploads/dropped-files/2026-11-29-101010-shot.png /home/me/.lasso/uploads/dropped-files/2026-11-29-101011-notes.txt",
        })
        s.resolve(SendToTerminal, Component.noop)
        s.expect(files).toBeAbsent()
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
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, { terminal: "t1", text: "Just words" })
      s.resolve(SendToTerminal, Component.noop)
    }),
  )
})
