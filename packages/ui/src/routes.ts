import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AgentTab = Schema.Literals(["terminal", "changes"])
export type AgentTab = typeof AgentTab.Type

export const BotTab = Schema.Literals(["chat", "jobs", "terminal", "setup"])
export type BotTab = typeof BotTab.Type

/** A bot tab as a URL names it: `threads` is the chat's other name, kept so its links still parse. */
const BotTabParam = Schema.Literals(["chat", "threads", "jobs", "terminal", "setup"])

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
  "cloudflare",
  "secrets",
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
  Plan: Route.make("/plan"),
  PlanAreas: Route.make("/plan/areas"),
  PlanUpcoming: Route.make("/plan/upcoming"),
  PlanBlocked: Route.make("/plan/blocked"),
  PlanTasks: Route.make("/plan/tasks"),
  /** The Tasks lens opened on one group: "none" (no area) or "route" (no bot covers it). */
  PlanTasksOn: Route.make("/plan/tasks/:on", { params: { on: Schema.String } }),
  PlanReview: Route.make("/plan/review"),
  PlanArea: Route.make("/plan/area/:id", { params: { id: Schema.String } }),
  PlanProject: Route.make("/plan/project/:id", { params: { id: Schema.String } }),
  /** A task's own address: its project's (or area's) page, its sheet open over it. */
  PlanTask: Route.make("/plan/task/:id", { params: { id: Schema.String } }),
  Docs: Route.make("/library"),
  Doc: Route.make("/library/:id", { params: { id: Schema.String } }),
  /** The Library's old addresses, kept so their links still parse; App.ts redirects them. */
  OldDocs: Route.make("/docs"),
  OldDoc: Route.make("/docs/:id", { params: { id: Schema.String } }),
  /** Plan's Clients lens's old address, kept so its links still parse; App.ts redirects it to Plan. */
  OldPlanClients: Route.make("/plan/clients"),
  Jobs: Route.make("/jobs"),
  JobsRuns: Route.make("/runs"),
  JobsTriggers: Route.make("/triggers"),
  JobNew: Route.make("/jobs/new"),
  Job: Route.make("/jobs/:name", { params: { name: Schema.String } }),
  JobEdit: Route.make("/jobs/:name/edit", { params: { name: Schema.String } }),
  Run: Route.make("/runs/:id", { params: { id: Schema.String } }),
  Agents: Route.make("/agents"),
  Agent: Route.make("/agent/:id", { params: { id: Schema.String } }),
  AgentTab: Route.make("/agent/:id/:tab", { params: { id: Schema.String, tab: AgentTab } }),
  Parked: Route.make("/parked/:id", { params: { id: Schema.String } }),
  Bots: Route.make("/bots"),
  Bot: Route.make("/bot/:name", { params: { name: Schema.String } }),
  /** A link into a bot's chat by conversation: it opens the bot's chat. */
  BotChatLink: Route.make("/bot/:name/threads/:thread", {
    params: { name: Schema.String, thread: Schema.String },
  }),
  BotTab: Route.make("/bot/:name/:tab", { params: { name: Schema.String, tab: BotTabParam } }),
  Settings: Route.make("/settings"),
  SettingsAt: Route.make("/settings/:section", { params: { section: SettingsSection } }),
  NotFound: Route.make("/*"),
})
export type AppRoute = typeof AppRoute.Type

export const nowRoute: AppRoute = AppRoute.Now()
export const docsRoute: AppRoute = AppRoute.Docs()

/** Plan's lenses: by area, by date, by what blocks it, every task. */
export type PlanLens = "areas" | "upcoming" | "blocked" | "tasks"

/** The Tasks lens opened on a group: "none" (no area) or "route" (in an area no bot covers). */
export const tasksRoute = (on?: string): AppRoute =>
  on === undefined ? AppRoute.PlanTasks() : AppRoute.PlanTasksOn({ params: { on } })

export const planRoute = (lens: PlanLens = "upcoming"): AppRoute =>
  lens === "tasks"
    ? AppRoute.PlanTasks()
    : lens === "areas"
      ? AppRoute.PlanAreas()
      : lens === "upcoming"
        ? AppRoute.Plan()
        : AppRoute.PlanBlocked()
/** The weekly review. */
export const reviewRoute = (): AppRoute => AppRoute.PlanReview()
export const areaRoute = (id: string): AppRoute => AppRoute.PlanArea({ params: { id } })
export const projectRoute = (id: string): AppRoute => AppRoute.PlanProject({ params: { id } })
export const taskRoute = (id: string): AppRoute => AppRoute.PlanTask({ params: { id } })
export const docRoute = (id: string): AppRoute => AppRoute.Doc({ params: { id } })
export const agentsRoute: AppRoute = AppRoute.Agents()

/** Jobs' tabs: every job, every run, and what fires next. */
export type JobsTab = "jobs" | "runs" | "triggers"
export const jobsRoute = (tab: JobsTab = "jobs"): AppRoute =>
  tab === "runs"
    ? AppRoute.JobsRuns()
    : tab === "triggers"
      ? AppRoute.JobsTriggers()
      : AppRoute.Jobs()
export const jobRoute = (name: string): AppRoute => AppRoute.Job({ params: { name } })
/** A job's editor; with no name, a new job's. */
export const jobEditRoute = (name?: string): AppRoute =>
  name === undefined ? AppRoute.JobNew() : AppRoute.JobEdit({ params: { name } })
export const runRoute = (id: string): AppRoute => AppRoute.Run({ params: { id } })

/** Whether the person is somewhere in Jobs. */
export const inJobs = (place: Place): boolean =>
  place.kind === "jobs" || place.kind === "job" || place.kind === "jobEdit" || place.kind === "run"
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

/**
 * The bot's chat a link under its `threads` name means (`/bot/:name/threads`
 * and `/bot/:name/threads/:id`), which the app puts in its place; undefined
 * for any other route.
 */
export const chatLinkOf = (route: AppRoute): AppRoute | undefined =>
  route._tag === "BotChatLink" || (route._tag === "BotTab" && route.params.tab === "threads")
    ? botRoute(route.params.name, "chat")
    : undefined

/**
 * Where an ask is answered: its bot, in the view picked for it (Chat or
 * Terminal), which the link leaves as picked; an agent's ask goes to that agent.
 */
export const askRoute = (ask: {
  readonly bot: string
  readonly agent?: { readonly page?: string | undefined } | undefined
}): AppRoute => {
  const page = ask.agent?.page
  if (ask.agent) {
    if (page?.startsWith("/bot/")) return botRoute(decodeURIComponent(page.slice("/bot/".length)))
    const id = page?.startsWith("/agent/") ? decodeURIComponent(page.slice("/agent/".length)) : ""
    return id === "" ? AppRoute.Agents() : agentRoute(id)
  }
  return botRoute(ask.bot)
}

/**
 * Where an old link now is: `/docs` in the Library, `/plan/clients` on Plan;
 * undefined for any other route.
 */
export const oldLinkOf = (route: AppRoute): AppRoute | undefined =>
  route._tag === "OldDocs"
    ? docsRoute
    : route._tag === "OldDoc"
      ? docRoute(route.params.id)
      : route._tag === "OldPlanClients"
        ? AppRoute.Plan()
        : undefined

export const settingsRoute = (section: SettingsSection = "models"): AppRoute =>
  AppRoute.SettingsAt({ params: { section } })

/** The printed href of a route, for links. */
export const href = (route: AppRoute): string => AppRoute.print(route)

/** Whether the person is somewhere in Plan: a lens, an area, a project or a task. */
export const inPlan = (place: Place): boolean =>
  place.kind === "plan" ||
  place.kind === "review" ||
  place.kind === "area" ||
  place.kind === "project" ||
  place.kind === "task"

/** Where the person is, as the rail and the tab bar mark it. */
export type Place =
  | { readonly kind: "now" }
  | { readonly kind: "plan"; readonly lens: PlanLens; readonly on?: string }
  | { readonly kind: "review" }
  | { readonly kind: "area"; readonly id: string }
  | { readonly kind: "project"; readonly id: string }
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "docs" }
  | { readonly kind: "doc"; readonly id: string }
  | { readonly kind: "jobs"; readonly tab: JobsTab }
  | { readonly kind: "job"; readonly name: string }
  | { readonly kind: "jobEdit"; readonly name: string | null }
  | { readonly kind: "run"; readonly id: string }
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly id: string; readonly tab: AgentTab }
  | { readonly kind: "parked"; readonly id: number }
  | { readonly kind: "bots" }
  | { readonly kind: "bot"; readonly name: string; readonly tab: BotTab }
  | { readonly kind: "settings"; readonly section: SettingsSection }

export const placeOf = (route: AppRoute): Place => {
  switch (route._tag) {
    case "Plan":
      return { kind: "plan", lens: "upcoming" }
    case "PlanAreas":
      return { kind: "plan", lens: "areas" }
    case "PlanUpcoming":
      return { kind: "plan", lens: "upcoming" }
    case "PlanBlocked":
      return { kind: "plan", lens: "blocked" }
    case "OldPlanClients":
      return { kind: "plan", lens: "upcoming" }
    case "PlanTasks":
      return { kind: "plan", lens: "tasks" }
    case "PlanTasksOn":
      return { kind: "plan", lens: "tasks", on: route.params.on }
    case "PlanReview":
      return { kind: "review" }
    case "PlanArea":
      return { kind: "area", id: route.params.id }
    case "PlanProject":
      return { kind: "project", id: route.params.id }
    case "PlanTask":
      return { kind: "task", id: route.params.id }
    case "Docs":
    case "OldDocs":
      return { kind: "docs" }
    case "Doc":
    case "OldDoc":
      return { kind: "doc", id: route.params.id }
    case "Jobs":
      return { kind: "jobs", tab: "jobs" }
    case "JobsRuns":
      return { kind: "jobs", tab: "runs" }
    case "JobsTriggers":
      return { kind: "jobs", tab: "triggers" }
    case "JobNew":
      return { kind: "jobEdit", name: null }
    case "Job":
      return { kind: "job", name: route.params.name }
    case "JobEdit":
      return { kind: "jobEdit", name: route.params.name }
    case "Run":
      return { kind: "run", id: route.params.id }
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
    case "BotChatLink":
      return { kind: "bot", name: route.params.name, tab: "chat" }
    case "BotTab": {
      const tab = route.params.tab
      return { kind: "bot", name: route.params.name, tab: tab === "threads" ? "chat" : tab }
    }
    case "Settings":
      return { kind: "settings", section: "models" }
    case "SettingsAt":
      return { kind: "settings", section: route.params.section }
    default:
      return { kind: "now" }
  }
}
