import { Route } from "@effect/ui"
import { Schema } from "effect"

export const AgentTab = Schema.Literals(["terminal", "changes"])
export type AgentTab = typeof AgentTab.Type

export const BotTab = Schema.Literals(["chat", "jobs", "terminal", "setup"])

/** A job's tabs past its Overview. */
export const JobTab = Schema.Literals(["ui", "code", "runs", "triggers", "settings"])
export type JobTab = typeof JobTab.Type | "overview"

/** What a new job starts from. */
export const JobStarter = Schema.Literals(["blank", "command", "bot", "agent"])
export type JobStarter = typeof JobStarter.Type
export type BotTab = typeof BotTab.Type

/** A bot tab as a URL names it: `threads` is the chat's other name, kept so its links still parse. */
const BotTabParam = Schema.Literals(["chat", "threads", "jobs", "terminal", "setup"])

/** Settings' sections, in order. */
export const SettingsSection = Schema.Literals([
  "appearance",
  "agents",
  "models",
  "notifications",
  "connections",
  "server",
])
export type SettingsSection = typeof SettingsSection.Type

/** Where each section Settings used to have went. */
const oldSettings = {
  alerts: ["notifications", undefined],
  machines: ["server", "machines"],
  gateway: ["connections", "gateway"],
  calendar: ["connections", "calendar"],
  cloudflare: ["connections", "cloudflare"],
  secrets: ["connections", "secrets"],
} as const satisfies Record<string, readonly [string, string | undefined]>
const OldSettingsSection = Schema.Literals([
  "alerts",
  "machines",
  "gateway",
  "calendar",
  "cloudflare",
  "secrets",
])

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
  /** The old Triggers tab, kept so its links still parse: it opens Jobs. */
  JobsTriggers: Route.make("/triggers"),
  /** Everything that comes in, where it goes, and its log. */
  Webhooks: Route.make("/jobs/webhooks"),
  Webhook: Route.make("/jobs/webhooks/:id", { params: { id: Schema.String } }),
  JobNew: Route.make("/jobs/new"),
  JobNewFrom: Route.make("/jobs/new/:starter", { params: { starter: JobStarter } }),
  Job: Route.make("/jobs/:name", { params: { name: Schema.String } }),
  /** The old editor, kept so its links still parse: it opens the Code tab. */
  JobEdit: Route.make("/jobs/:name/edit", { params: { name: Schema.String } }),
  JobAt: Route.make("/jobs/:name/:tab", { params: { name: Schema.String, tab: JobTab } }),
  /** What passed through throne. */
  Log: Route.make("/log"),
  /** The old Pushes tab, kept so its links still parse: it opens Webhooks. */
  Pushes: Route.make("/log/pushes"),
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
  /** One setting: its row open in its section, or its own page. */
  SettingsRow: Route.make("/settings/:section/:row", {
    params: { section: SettingsSection, row: Schema.String },
  }),
  /** The sections that are rows of another now, kept so their links still parse; App.ts redirects them. */
  OldSettings: Route.make("/settings/:old", { params: { old: OldSettingsSection } }),
  NotFound: Route.make("/*"),
})
export type AppRoute = typeof AppRoute.Type

export const nowRoute: AppRoute = AppRoute.Now()
export const docsRoute: AppRoute = AppRoute.Docs()
export const logRoute: AppRoute = AppRoute.Log()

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

/** Jobs' tabs: every job as a card, every run, and what comes in from outside or from jobs. */
export type JobsTab = "jobs" | "runs" | "webhooks"
export const jobsRoute = (tab: JobsTab = "jobs"): AppRoute =>
  tab === "runs" ? AppRoute.JobsRuns() : tab === "webhooks" ? AppRoute.Webhooks() : AppRoute.Jobs()
/** One webhook, with its log. */
export const webhookRoute = (id: string): AppRoute => AppRoute.Webhook({ params: { id } })
/** A job's page, at one of its tabs (Overview by default). */
export const jobRoute = (name: string, tab: JobTab = "overview"): AppRoute =>
  tab === "overview"
    ? AppRoute.Job({ params: { name } })
    : AppRoute.JobAt({ params: { name, tab } })
/** A new job's page, from a starter. */
export const jobNewRoute = (starter: JobStarter = "blank"): AppRoute =>
  starter === "blank" ? AppRoute.JobNew() : AppRoute.JobNewFrom({ params: { starter } })
export const runRoute = (id: string): AppRoute => AppRoute.Run({ params: { id } })

/** Whether the person is somewhere in Jobs. */
export const inJobs = (place: Place): boolean =>
  place.kind === "jobs" ||
  place.kind === "webhooks" ||
  place.kind === "job" ||
  place.kind === "jobNew" ||
  place.kind === "run" ||
  place.kind === "log"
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
        : route._tag === "OldSettings"
          ? settingsRoute(oldSettings[route.params.old][0], oldSettings[route.params.old][1])
          : undefined

/** Settings; at a section; at one of its rows. */
export const settingsRoute = (section?: SettingsSection, row?: string): AppRoute =>
  section === undefined
    ? AppRoute.Settings()
    : row === undefined
      ? AppRoute.SettingsAt({ params: { section } })
      : AppRoute.SettingsRow({ params: { section, row } })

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
  | { readonly kind: "jobs"; readonly tab: "jobs" | "runs" }
  /** `at`: the webhook open, or none. */
  | { readonly kind: "webhooks"; readonly at: string | null }
  | { readonly kind: "job"; readonly name: string; readonly tab: JobTab }
  | { readonly kind: "jobNew"; readonly starter: JobStarter }
  | { readonly kind: "run"; readonly id: string }
  | { readonly kind: "log" }
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly id: string; readonly tab: AgentTab }
  | { readonly kind: "parked"; readonly id: number }
  | { readonly kind: "bots" }
  | { readonly kind: "bot"; readonly name: string; readonly tab: BotTab }
  /** No section: a phone lists them, a desktop opens the first. */
  | {
      readonly kind: "settings"
      readonly section: SettingsSection | null
      readonly row: string | null
    }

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
      return { kind: "jobs", tab: "jobs" }
    case "JobNew":
      return { kind: "jobNew", starter: "blank" }
    case "JobNewFrom":
      return { kind: "jobNew", starter: route.params.starter }
    case "Job":
      return { kind: "job", name: route.params.name, tab: "overview" }
    case "JobEdit":
      return { kind: "job", name: route.params.name, tab: "code" }
    case "JobAt":
      return { kind: "job", name: route.params.name, tab: route.params.tab }
    case "Run":
      return { kind: "run", id: route.params.id }
    case "Log":
      return { kind: "log" }
    case "Pushes":
    case "Webhooks":
      return { kind: "webhooks", at: null }
    case "Webhook":
      return { kind: "webhooks", at: route.params.id }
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
      return { kind: "settings", section: null, row: null }
    case "SettingsAt":
      return { kind: "settings", section: route.params.section, row: null }
    case "SettingsRow":
      return { kind: "settings", section: route.params.section, row: route.params.row }
    case "OldSettings": {
      const [section, row] = oldSettings[route.params.old]
      return { kind: "settings", section, row: row ?? null }
    }
    default:
      return { kind: "now" }
  }
}
