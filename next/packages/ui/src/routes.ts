import { Route } from "@effect/ui"
import { Schema } from "effect"
import { botOf, type Terminal } from "./domain/fleet.ts"

/**
 * The app's URLs. A terminal's address can hold a slash (`machine/t7`), so it
 * is the rest of the path, not one segment.
 */
export const AppRoute = Route.union({
  Now: Route.make("/"),
  Terminal: Route.make("/t/*"),
  Bots: Route.make("/bots"),
  Bot: Route.make("/bots/:name", { params: { name: Schema.String } }),
  BotThread: Route.make("/bots/:name/threads/:thread", {
    params: { name: Schema.String, thread: Schema.String },
  }),
  BotFace: Route.make("/bots/:name/:face", {
    params: {
      name: Schema.String,
      face: Schema.Literals(["threads", "terminal", "setup", "jobs"]),
    },
  }),
  Access: Route.make("/access"),
  Machines: Route.make("/machines"),
  Models: Route.make("/models"),
  NotFound: Route.make("/*"),
})
export type AppRoute = typeof AppRoute.Type

export const nowRoute = AppRoute.Now()
export const botsRoute = AppRoute.Bots()
export const machinesRoute = AppRoute.Machines()
export const modelsRoute = AppRoute.Models()
export const accessRoute = AppRoute.Access()

export const terminalRoute = (address: string): AppRoute =>
  AppRoute.Terminal({ params: { "*": address } })

export const botRoute = (name: string): AppRoute => AppRoute.Bot({ params: { name } })

/** What a bot's page shows: its threads, its terminal, its settings or its jobs. */
export type BotFace = "threads" | "terminal" | "setup" | "jobs"

export const botFaceRoute = (name: string, face: BotFace): AppRoute =>
  AppRoute.BotFace({ params: { name, face } })

/** One of a bot's threads, open on the bot's page. */
export const botThreadRoute = (name: string, thread: string): AppRoute =>
  AppRoute.BotThread({ params: { name, thread } })

/** Where a terminal is shown: a bot's on its own page, any other on the stage. */
export const routeOf = (terminal: Terminal): AppRoute => {
  const bot = botOf(terminal)
  return bot === null ? terminalRoute(terminal.address) : botRoute(bot)
}
