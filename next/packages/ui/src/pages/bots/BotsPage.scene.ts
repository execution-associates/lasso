import type { Bot } from "@lasso/protocol"
import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { BotForm, BotFormEvents } from "../../bots/BotForm.ts"
import { blocked, bot as botTerminal } from "../../domain/fleet.fixtures.ts"
import { ask, at, epoch } from "../../domain/parley.fixtures.ts"
import { ThreadsFace, ThreadsFaceEvents } from "../../parley/ThreadsFace.ts"
import { AppRoute, botsRoute } from "../../routes.ts"
import {
  BotPage,
  BotPageEvents,
  BotPageMessage,
  DeleteBot,
  ConnectBot,
  LoadBot,
  LoadGateAgent,
  LoadParleyBot,
} from "./BotPage.ts"
import { BotsPage, BotsPageMessage, ListBots, StartBot, StopBot } from "./BotsPage.ts"

const bot = (name: string, fields: Partial<Bot> = {}): Bot => ({
  name,
  folder: `/bots/${name}`,
  machine: null,
  model: null,
  channel: null,
  args: [],
  ownMcpOnly: true,
  shellSandbox: false,
  shellHosts: [],
  autostart: true,
  sandbox: false,
  forwards: [],
  env: {},
  held: false,
  terminal: null,
  status: null,
  ...fields,
})

const button = (name: string) => HtmlLocator.role("button", { name })
const rows = HtmlLocator.role("list", { name: "Bots" })
const link = (name: string) => HtmlLocator.role("link", { name })

describe("BotsPage", () => {
  it.effect("lists each bot with where it runs and how it is", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotsPage, {
        terminals: [botTerminal("asker", "t5", blocked("t5", 1, "answer: Ship it? (Yes · No)"))],
      })
      s.resolve(
        ListBots,
        BotsPageMessage.SucceededListBots({
          bots: [
            bot("asker", { terminal: "t5" }),
            bot("held", { held: true }),
            bot("boxed", {
              sandbox: true,
              machine: "lasso-bot-boxed",
              terminal: "lasso-bot-boxed/t1",
            }),
            bot("far", { machine: "citadel", autostart: false }),
          ],
        }),
      )
        .expect(rows)
        .toHaveText(/asker.*this machine.*Ship it\?/s)
        .expect(rows)
        .toHaveText(/held.*this machine.*Stopped by you/s)
        .expect(rows)
        .toHaveText(/boxed.*sandbox.*Running/s)
        .expect(rows)
        .toHaveText(/far.*citadel.*Not running/s)
        .expect(HtmlLocator.role("link", { name: /asker/ }))
        .toHaveAttribute("href", "/bots/asker")
        // A stopped bot can be started; any other can be stopped.
        .expect(button("Start held"))
        .toExist()
        .expect(button("Start far"))
        .toExist()
        .expect(button("Stop asker"))
        .toExist()
        .expect(button("Stop boxed"))
        .toExist()
    }),
  )

  it.effect("Start and Stop go to the server, and the list is read again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotsPage, { terminals: [] })
      s.resolve(
        ListBots,
        BotsPageMessage.SucceededListBots({
          bots: [bot("a", { terminal: "t1" }), bot("b", { held: true })],
        }),
      )
      s.click(button("Stop a")).expectExact(StopBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "a" })
      s.resolve(StopBot, BotsPageMessage.CompletedStopBot({ reason: null }))
        .expectExact(ListBots)
        .resolve(
          ListBots,
          BotsPageMessage.SucceededListBots({
            bots: [bot("a", { held: true }), bot("b", { held: true })],
          }),
        )
        .expect(button("Start a"))
        .toExist()
        .click(button("Start b"))
        .resolve(StartBot, BotsPageMessage.CompletedStartBot({ reason: "its folder is gone" }))
        .resolve(ListBots, BotsPageMessage.FailedListBots({ reason: "lasso did not answer" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("lasso did not answer")
    }),
  )

  it.effect("says so when there is no bot, and New bot opens the form", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotsPage, { terminals: [] })
      s.resolve(ListBots, BotsPageMessage.SucceededListBots({ bots: [] }))
        .expect(Locator.text("No bots yet"))
        .toExist()
        .click(button("New bot"))
        .expect(HtmlLocator.role("heading", { name: "New bot" }))
        .toExist()
        // The form's own scene covers what it sends; here it reports a save.
        .childEmit(BotForm, BotFormEvents.Saved({ name: "fresh" }))
        .expectExact(ListBots)
        .resolve(ListBots, BotsPageMessage.SucceededListBots({ bots: [bot("fresh")] }))
        .expect(HtmlLocator.role("heading", { name: "New bot" }))
        .toBeAbsent()
        .expect(button("Stop fresh"))
        .toExist()
    }),
  )
})

/** The page of a lasso with no gate, unless the test brings one. */
const page = (
  name: string,
  face: "threads" | "terminal" | "setup" | null = null,
  gate: ReturnType<typeof BotPageMessage.SucceededLoadGateAgent> | null = null,
) =>
  Effect.map(HtmlScene.make(BotPage, { name, terminals: [], face, thread: null, asks: [] }), (s) =>
    s.resolve(LoadGateAgent, gate ?? BotPageMessage.FailedLoadGateAgent({ absent: true })),
  )

const noParley = BotPageMessage.FailedLoadParleyBot({ absent: true })
const inbox = (connected: boolean, last_seen_at?: string) =>
  BotPageMessage.SucceededLoadParleyBot({
    bot: { name: "stub", connected, ...(last_seen_at === undefined ? {} : { last_seen_at }) },
    now: epoch + 185_000,
  })

describe("BotPage", () => {
  it.effect("a held bot says it was stopped by you, and Delete asks once before it goes", () =>
    Effect.gen(function* () {
      const s = yield* page("stub")
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub", { held: true }) }))
        .resolve(LoadParleyBot, noParley)
        .expect(HtmlLocator.role("status"))
        .toHaveText("Stopped by you")
        .expect(button("Start"))
        .toExist()
        .click(button("Delete…"))
        .expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Delete…")).click(button("Delete")).expectExact(DeleteBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "stub" })
      s.resolve(DeleteBot, BotPageMessage.SucceededDeleteBot()).expectExact(Router.Push)
      assert.deepStrictEqual(
        AppRoute.print((s.pending[0]!.command.args as { route: AppRoute }).route),
        AppRoute.print(botsRoute),
      )
      s.resolve(Router.Push, "navigated")
    }),
  )

  it.effect("a name no bot has says so", () =>
    Effect.gen(function* () {
      const s = yield* page("ghost")
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: null }))
        .resolve(LoadParleyBot, noParley)
        .expect(HtmlLocator.role("link", { name: "All bots" }))
        .toHaveAttribute("href", "/bots")
    }),
  )

  it.effect("a bot with an inbox opens on its threads, and says how long its channel is gone", () =>
    Effect.gen(function* () {
      const s = yield* page("stub")
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub") }))
      // Which face is first is parley's to say, so nothing is drawn before it has.
      s.expect(link("Terminal"))
        .toHaveAttribute("href", "/bots/stub/terminal")
        .expect(Locator.text("Reading the bot…"))
        .toExist()
        .resolve(LoadParleyBot, inbox(false, at(0)))
        .expect(link("Threads"))
        .toHaveAttribute("aria-current", "page")
        .expect(Locator.text("inbox last seen 3m ago"))
        .toExist()
      assert.include(s.subscriptions, 'presence:"stub"')
      s.subscription(
        'presence:"stub"',
        BotPageMessage.ChangedPresence({
          connected: true,
          lastSeen: at(190),
          now: epoch + 190_000,
        }),
      )
        .expect(Locator.text("inbox connected"))
        .toExist()
      // What a thread settles about an ask goes up to whoever holds the asks.
      const answered = ask("a1", 1, { state: "answered", revision: 2 })
      s.childEmit(ThreadsFace, "stub", ThreadsFaceEvents.SettledAsk({ ask: answered })).emitted(
        BotPageEvents.SettledAsk({ ask: answered }),
      )
    }),
  )

  it.effect("a bot with no inbox opens on its terminal and has no Threads face", () =>
    Effect.gen(function* () {
      const s = yield* page("stub")
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub", { held: true }) }))
        .resolve(LoadParleyBot, BotPageMessage.SucceededLoadParleyBot({ bot: null, now: epoch }))
        .expect(link("Terminal"))
        .toHaveAttribute("aria-current", "page")
        .expect(link("Threads"))
        .toBeAbsent()
        .expect(Locator.text("Stopped by you. It stays stopped until you start it."))
        .toExist()
    }),
  )

  it.effect("the URL's face wins, and Setup is the bot's form", () =>
    Effect.gen(function* () {
      const s = yield* page("stub", "setup")
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub") }))
        .resolve(LoadParleyBot, inbox(true))
        .expect(link("Setup"))
        .toHaveAttribute("aria-current", "page")
        .childEmit(BotForm, "stub:0:", BotFormEvents.Saved({ name: "stub" }))
        .expectExact(LoadBot)
        .resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub") }))
    }),
  )

  it.effect("Connect makes what is missing and says what the bot now has", () =>
    Effect.gen(function* () {
      const s = yield* page(
        "stub",
        "setup",
        BotPageMessage.SucceededLoadGateAgent({ present: false }),
      )
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub", { terminal: "t1" }) }))
        .resolve(LoadParleyBot, BotPageMessage.SucceededLoadParleyBot({ bot: null, now: epoch }))
        .expect(HtmlLocator.role("list"))
        .toHaveText(/Parley inbox.*None yet\..*Gate agent.*None yet\./s)
        .click(button("Connect"))
        .expectExact(ConnectBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "stub" })
      s.expect(button("Connecting…"))
        .toBeDisabled()
        .resolve(ConnectBot, BotPageMessage.SucceededConnectBot({ parley: true, gate: true }))
        // Everything the connection touched is read again.
        .resolve(
          LoadBot,
          BotPageMessage.SucceededLoadBot({
            bot: bot("stub", { terminal: "t1", channel: "parley" }),
          }),
        )
        .resolve(LoadParleyBot, inbox(false))
        .resolve(LoadGateAgent, BotPageMessage.SucceededLoadGateAgent({ present: true }))
        .expect(
          Locator.text(
            "Connected: it has a parley inbox and a gate agent. It loads them at its next start.",
          ),
        )
        .toExist()
        .expect(button("Connect"))
        .toBeAbsent()
        .expect(HtmlLocator.role("link", { name: "Access" }))
        .toHaveAttribute("href", "/access")
    }),
  )

  it.effect("a refused Connect says why, and a lasso with neither service offers none", () =>
    Effect.gen(function* () {
      const s = yield* page(
        "stub",
        "setup",
        BotPageMessage.SucceededLoadGateAgent({ present: false }),
      )
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub") }))
        .resolve(LoadParleyBot, noParley)
        .click(button("Connect"))
        .resolve(ConnectBot, BotPageMessage.FailedConnectBot({ reason: "gate did not answer" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("gate did not answer")
      const bare = yield* page("stub", "setup")
      bare
        .resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub") }))
        .resolve(LoadParleyBot, noParley)
        .expect(button("Connect"))
        .toBeAbsent()
        .expect(HtmlLocator.role("list"))
        .toHaveText(/This lasso has no parley\..*This lasso has no gate\./s)
    }),
  )
})
