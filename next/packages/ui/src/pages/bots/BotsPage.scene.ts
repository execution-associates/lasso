import type { Bot } from "@lasso/protocol"
import { Router } from "@effect/ui"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { BotForm, BotFormEvents } from "../../bots/BotForm.ts"
import { blocked, bot as botTerminal } from "../../domain/fleet.fixtures.ts"
import { AppRoute, botsRoute } from "../../routes.ts"
import { BotPage, BotPageMessage, DeleteBot, LoadBot } from "./BotPage.ts"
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

describe("BotPage", () => {
  it.effect("a held bot says it was stopped by you, and Delete asks once before it goes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotPage, { name: "stub", terminals: [] })
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: bot("stub", { held: true }) }))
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
      const s = yield* HtmlScene.make(BotPage, { name: "ghost", terminals: [] })
      s.resolve(LoadBot, BotPageMessage.SucceededLoadBot({ bot: null }))
        .expect(HtmlLocator.role("link", { name: "All bots" }))
        .toHaveAttribute("href", "/bots")
    }),
  )
})
