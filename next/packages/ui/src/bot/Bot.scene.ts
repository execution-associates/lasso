import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import type { Bot } from "@lasso/protocol"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { terminal } from "../domain/fleet.fixtures.ts"
import { ask, epoch } from "../domain/parley.fixtures.ts"
import { JobsFace, JobsFaceEvents } from "../parley/JobsFace.ts"
import { ThreadsFace, ThreadsFaceEvents } from "../parley/ThreadsFace.ts"
import { AppRoute, botsRoute } from "../routes.ts"
import {
  BotPage,
  BotPageEvents,
  BotPageMessage,
  ConnectBot,
  DeleteBot,
  LoadParleyBots,
  MoveBot,
  SaveBot,
  StartBot,
} from "./Bot.ts"
import { BotEnv, BotEnvEvents } from "./Sections.ts"

export const bot = (name: string, fields: Partial<Bot> = {}): Bot => ({
  name,
  folder: `/home/you/bots/${name}`,
  machine: null,
  model: null,
  profile: null,
  channel: "parley",
  channels: ["gmail-push"],
  args: [],
  ownMcpOnly: true,
  autostart: true,
  sandbox: false,
  forwards: [],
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
  where: "titan",
  narrow: false,
  threadsOpen: false,
  now: epoch,
  profiles: ["fast", "careful"],
  ...fields,
})

const inbox = BotPageMessage.SucceededLoadParleyBots({
  bots: [{ name: "stub", connected: true }],
})

const noParley = BotPageMessage.FailedLoadParleyBots({ absent: true })

const page = (fields: Partial<Props> = {}, parley: typeof inbox | typeof noParley = inbox) =>
  Effect.map(HtmlScene.make(BotPage, props(fields)), (s) => s.resolve(LoadParleyBots, parley))

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const link = (name: string) => HtmlLocator.role("link", { name })

type Saved = { readonly spec: Record<string, unknown>; readonly text: string }

describe("BotPage", () => {
  it.effect("the header: its name, where it runs, the tabs, and the menu at the ⋯", () =>
    Effect.gen(function* () {
      const s = yield* page()
      s.expect(HtmlLocator.role("heading", { name: "stub" }))
        .toExist()
        .expect(Locator.text("Bot · titan"))
        .toExist()
        .expect(link("Chat"))
        .toHaveAttribute("aria-current", "page")
        .expect(link("Jobs"))
        .toHaveAttribute("href", "/bot/stub/jobs")
        .expect(button("Start"))
        .toBeAbsent()
        .click(button("More for stub"))
        .emitted(BotPageEvents.OpenedMenu({ x: 0, y: 0, folded: false }))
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
        // One open ask is counted on the Threads toggle.
        .expect(button(/Threads/))
        .toHaveText("Threads1")
        .click(button(/Threads/))
        .emitted(BotPageEvents.ToggledThreads())
      s.props(props({ tab: "jobs" }))
        .expect(link("Jobs"))
        .toHaveAttribute("aria-current", "page")
        .childEmit(JobsFace, "stub", JobsFaceEvents.Noticed({ text: "Added job brief." }))
        .emitted(BotPageEvents.Noticed({ text: "Added job brief." }))
        .expect(button(/Threads/))
        .toBeAbsent()
      assert.throws(() => s.childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads()))
      s.props(props({ tab: "terminal", state: "stopped", terminal: null }))
        .expect(Locator.text("stub is stopped. Start it to see its terminal."))
        .toExist()
      s.props(props({ tab: "setup" }))
        .expect(HtmlLocator.role("region", { name: "Where it runs" }))
        .toExist()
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
      s.expect(Locator.text("Bot · titan · stopped"))
        .toExist()
        .click(button("Start"))
        .expectExact(StartBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "stub" })
      s.expect(button("Starting"))
        .toBeDisabled()
        .resolve(StartBot, BotPageMessage.CompletedStartBot({ reason: null }))
        .emitted(BotPageEvents.ChangedBot(), BotPageEvents.Noticed({ text: "Starting stub." }))
    }),
  )

  it.effect("a bot with no parley inbox shows Connect in place of its chat and jobs", () =>
    Effect.gen(function* () {
      const s = yield* page({}, BotPageMessage.SucceededLoadParleyBots({ bots: [] }))
      s.expect(Locator.text("stub has no inbox in parley yet", { exact: false }))
        .toExist()
        .click(button("Connect"))
        .expectExact(ConnectBot)
      s.expect(button("Connecting…"))
        .toBeDisabled()
        .resolve(ConnectBot, BotPageMessage.SucceededConnectBot({ parley: true }))
        .emitted(
          BotPageEvents.ChangedBot(),
          BotPageEvents.Noticed({
            text: "stub has a parley inbox. It loads it at its next start.",
          }),
        )
        .expectExact(LoadParleyBots)
        .resolve(LoadParleyBots, inbox)
        .childEmit(ThreadsFace, "stub", ThreadsFaceEvents.ToggledThreads())
        .emitted(BotPageEvents.ToggledThreads())
      const bare = yield* page({ tab: "jobs" }, noParley)
      bare
        .expect(Locator.text("This lasso has no parley, so stub has no jobs."))
        .toExist()
        .expect(button("Connect"))
        .toBeAbsent()
    }),
  )

  it.effect("Setup says where it runs and saves a switch as the whole spec", () =>
    Effect.gen(function* () {
      const s = yield* page({ tab: "setup", bot: bot("stub", { error: null }) })
      s.expect(HtmlLocator.role("region", { name: "Where it runs" }))
        .toHaveText(
          /Folder.*\/home\/you\/bots\/stub.*Runs on.*titan \(host\).*Runs as you on titan.*Channels.*parley, gmail-push/s,
        )
        .expect(HtmlLocator.role("switch", { name: /Own MCP servers only/ }))
        .toBeChecked()
        .expect(HtmlLocator.role("switch", { name: /Keep it running/ }))
        .toBeChecked()
        .fire(HtmlLocator.role("switch", { name: /Keep it running/ }), "change", { checked: false })
        .expectExact(SaveBot)
      const saved = s.pending[0]!.command.args as Saved
      // What the list adds is not the spec's to send.
      assert.deepStrictEqual(Object.keys(saved.spec).toSorted(), [
        "args",
        "autostart",
        "channel",
        "channels",
        "folder",
        "forwards",
        "machine",
        "model",
        "name",
        "ownMcpOnly",
        "profile",
        "sandbox",
      ])
      assert.strictEqual(saved.spec["autostart"], false)
      // Shown as asked while the save is on its way.
      s.expect(HtmlLocator.role("switch", { name: /Keep it running/ }))
        .toBeChecked(false)
        .resolve(SaveBot, BotPageMessage.CompletedSaveBot({ text: saved.text, reason: null }))
        .emitted(
          BotPageEvents.ChangedBot(),
          BotPageEvents.Noticed({ text: "Saved: lasso no longer brings it back." }),
        )
    }),
  )

  it.effect("a host bot moves into a sandbox after a confirm, and a profile is picked", () =>
    Effect.gen(function* () {
      const s = yield* page({ tab: "setup" })
      s.click(button("Move into a sandbox"))
        .expect(HtmlLocator.role("group", { name: "Move into a sandbox" }))
        .toHaveText(/Restart stub in a new isb sandbox, lasso-bot-stub, with its folder\?/)
        .click(button("Move and restart"))
        .expectExact(MoveBot)
      // The server's move_bot_to_sandbox does it: stops, makes the sandbox, connects and starts it there.
      assert.deepStrictEqual(s.pending[0]!.command.args, { name: "stub" })
      s.resolve(
        MoveBot,
        BotPageMessage.CompletedSaveBot({ text: "stub moves", reason: "isb is down" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("isb is down")
        .change(HtmlLocator.role("combobox", { name: "Model profile" }), "careful")
        .expectExact(SaveBot)
      assert.strictEqual((s.pending[0]!.command.args as Saved).spec["profile"], "careful")
      s.resolve(SaveBot, BotPageMessage.CompletedSaveBot({ text: "x", reason: null })).emitted(
        BotPageEvents.ChangedBot(),
        BotPageEvents.Noticed({ text: "Saved: x" }),
      )
      const boxed = yield* page({
        tab: "setup",
        bot: bot("stub", { sandbox: true, machine: "lasso-bot-stub" }),
      })
      boxed
        .expect(HtmlLocator.role("region", { name: "Where it runs" }))
        .toHaveText(/its own sandbox lasso-bot-stub/)
        .expect(button("Move into a sandbox"))
        .toBeAbsent()
    }),
  )

  it.effect("why its last launch failed shows under the header", () =>
    Effect.gen(function* () {
      const s = yield* page({ bot: bot("stub", { error: "its folder is gone" }) })
      s.expect(HtmlLocator.role("status")).toHaveText("its folder is gone")
    }),
  )

  it.effect("Delete asks once, then goes back to the bots", () =>
    Effect.gen(function* () {
      const s = yield* page({ tab: "setup" })
      s.click(button("Delete stub…"))
        .click(button("Keep"))
        .click(button("Delete stub…"))
        .click(button("Delete"))
        .expectExact(DeleteBot)
      s.resolve(DeleteBot, BotPageMessage.CompletedDeleteBot({ reason: null }))
        .emitted(
          BotPageEvents.ChangedBot(),
          BotPageEvents.Noticed({ text: "Deleted stub. Its folder stays." }),
        )
        .expectExact(Router.Push)
      assert.strictEqual(
        AppRoute.print((s.pending[0]!.command.args as { route: AppRoute }).route),
        AppRoute.print(botsRoute),
      )
      s.resolve(Router.Push, "navigated")
    }),
  )

  it.effect("the environment's notices and restarts reach the shell", () =>
    Effect.gen(function* () {
      const s = yield* page({ tab: "setup" })
      s.childEmit(BotEnv, "stub", BotEnvEvents.Noticed({ text: "Removed TOKEN." }))
        .emitted(BotPageEvents.Noticed({ text: "Removed TOKEN." }))
        .childEmit(BotEnv, "stub", BotEnvEvents.ChangedBot())
        .emitted(BotPageEvents.ChangedBot())
    }),
  )
})
