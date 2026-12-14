import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AgentTab = Schema.Literals(["terminal", "changes"])
export type AgentTab = typeof AgentTab.Type

export const BotTab = Schema.Literals(["threads", "jobs", "terminal", "setup"])
export type BotTab = typeof BotTab.Type

/** "alerts" is Notifications' old name, kept so its links still parse; App.ts redirects it. */
export const SettingsSection = Schema.Literals([
  "appearance",
  "models",
  "agents",
  "machines",
  "browsers",
  "gateway",
  "alerts",
  "notifications",
  "calendar",
  "server",
])
export type SettingsSection = typeof SettingsSection.Type

/**
 * The app's URLs, in the path. An agent's id is its herdr name, else its
 * address with the machine's slash made a tilde (`laptop~t7`), so it is one
 * segment.
 */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  Now: Route.make("/now"),
  Agents: Route.make("/agents"),
  Agent: Route.make("/agent/:id", { params: { id: Schema.String } }),
  AgentTab: Route.make("/agent/:id/:tab", { params: { id: Schema.String, tab: AgentTab } }),
  Parked: Route.make("/parked/:id", { params: { id: Schema.String } }),
  Bots: Route.make("/bots"),
  Bot: Route.make("/bot/:name", { params: { name: Schema.String } }),
  BotThread: Route.make("/bot/:name/threads/:thread", {
    params: { name: Schema.String, thread: Schema.String },
  }),
  BotTab: Route.make("/bot/:name/:tab", { params: { name: Schema.String, tab: BotTab } }),
  Settings: Route.make("/settings"),
  SettingsAt: Route.make("/settings/:section", { params: { section: SettingsSection } }),
  NotFound: Route.make("/*"),
})
export type AppRoute = typeof AppRoute.Type

export const nowRoute: AppRoute = AppRoute.Now()
export const agentsRoute: AppRoute = AppRoute.Agents()
export const botsRoute: AppRoute = AppRoute.Bots()

export const agentRoute = (id: string, tab: AgentTab = "terminal"): AppRoute =>
  tab === "terminal"
    ? AppRoute.Agent({ params: { id } })
    : AppRoute.AgentTab({ params: { id, tab } })

/** A parked agent's page: its conversation, read while it is parked. */
export const parkedRoute = (id: number): AppRoute => AppRoute.Parked({ params: { id: String(id) } })

/** A bot's page on that tab; with no tab, the bot in the view last picked (Chat or Terminal). */
export const botRoute = (name: string, tab?: BotTab): AppRoute =>
  tab === undefined
    ? AppRoute.Bot({ params: { name } })
    : AppRoute.BotTab({ params: { name, tab } })

export const threadRoute = (name: string, thread: string): AppRoute =>
  AppRoute.BotThread({ params: { name, thread } })

/**
 * Where an ask is answered: the named thread a bot filed it in, where its card
 * is drawn; else its bot, in the view picked for it (Chat or Terminal), which
 * the link leaves as picked; an agent's ask goes to that agent.
 */
export const askRoute = (
  ask: {
    readonly bot: string
    readonly thread_id?: string | undefined
    readonly agent?: { readonly page?: string | undefined } | undefined
  },
  threads: ReadonlyArray<{ readonly id: string; readonly kind: string }> = [],
): AppRoute => {
  const page = ask.agent?.page
  if (ask.agent) {
    if (page?.startsWith("/bot/")) return botRoute(decodeURIComponent(page.slice("/bot/".length)))
    const id = page?.startsWith("/agent/") ? decodeURIComponent(page.slice("/agent/".length)) : ""
    return id === "" ? AppRoute.Agents() : agentRoute(id)
  }
  const named = threads.find((one) => one.id === ask.thread_id && one.kind !== "main")
  return named ? threadRoute(ask.bot, named.id) : botRoute(ask.bot)
}

export const settingsRoute = (section: SettingsSection = "models"): AppRoute =>
  AppRoute.SettingsAt({ params: { section } })

/** The printed href of a route, for links. */
export const href = (route: AppRoute): string => AppRoute.print(route)

/** Where the person is, as the rail and the tab bar mark it. */
export type Place =
  | { readonly kind: "now" }
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly id: string; readonly tab: AgentTab }
  | { readonly kind: "parked"; readonly id: number }
  | { readonly kind: "bots" }
  | {
      readonly kind: "bot"
      readonly name: string
      readonly tab: BotTab
      readonly thread: string | null
    }
  | { readonly kind: "settings"; readonly section: SettingsSection }

export const placeOf = (route: AppRoute): Place => {
  switch (route._tag) {
    case "Agents":
      return { kind: "agents" }
    case "Agent":
      return { kind: "agent", id: route.params.id, tab: "terminal" }
    case "AgentTab":
      return { kind: "agent", id: route.params.id, tab: route.params.tab }
    case "Parked":
      return { kind: "parked", id: Number(route.params.id) }
    case "Bots":
      return { kind: "bots" }
    case "Bot":
      return { kind: "bot", name: route.params.name, tab: "threads", thread: null }
    case "BotThread":
      return { kind: "bot", name: route.params.name, tab: "threads", thread: route.params.thread }
    case "BotTab":
      return { kind: "bot", name: route.params.name, tab: route.params.tab, thread: null }
    case "Settings":
      return { kind: "settings", section: "models" }
    case "SettingsAt":
      return { kind: "settings", section: route.params.section }
    default:
      return { kind: "now" }
  }
}
