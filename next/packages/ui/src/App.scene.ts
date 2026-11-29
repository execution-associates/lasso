import { AwayFromLatest, NearTop } from "./agent/Chat.ts"
import { FocusAndSelect } from "./ui/HeaderBar.ts"
import { Component } from "@effect/ui"
import { Dialog } from "@effect/ui-kit"
import { ModPanes } from "./agent/ModPanes.ts"
import { PaintChrome } from "./shell/chrome.ts"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { App } from "./App.ts"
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
  LoadUsage,
  MarkSeen,
  SaveUiState,
  RenderTexture,
} from "./commands.ts"
import { blocked, done, lassos, terminal, working } from "./domain/fleet.fixtures.ts"
import type { Fleet } from "./domain/fleet.ts"
import { AppMessage } from "./messages.ts"
import { agentRoute, nowRoute, settingsRoute } from "./routes.ts"

const fleetOf = (...terminals: Fleet["terminals"]): Fleet => ({
  core: "devbox",
  connected: true,
  terminals,
})
const button = (name: string | RegExp) => HtmlLocator.role("button", { name })

const scene = (route = nowRoute) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(App, { route, now: 0 })
    s.resolve(LoadSeen, AppMessage.LoadedSeen({ marks: 0, seen: {} }))
      .resolve(LoadAsks, AppMessage.LostAsks({ absent: true }))
      .resolve(LoadBots, AppMessage.LoadedBots({ bots: [] }))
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
        s.expect(HtmlLocator.role("region", { name: "Done since you looked" })).toExist()
        s.expect(button("Park all done")).toExist()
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
        s.expectMount(NearTop()).expectMount(AwayFromLatest({ address: "t1" }))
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
        s.expectMount(NearTop()).expectMount(AwayFromLatest({ address: "t1" }))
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
