// Plan's sample business, the one the design draws (docs/design/plan.md):
// today is Wed Dec 16. The scenes and tests use it, and a dev server whose
// throne has no /api/plan yet shows it, so the screens can be looked at
// before the server answers. Every derived field is worked out here the way
// the server does, so the cuts read it as they would a real snapshot.
import type {
  AreaView,
  Block,
  Counts,
  Health,
  Milestone,
  NeedsMe,
  OutsideWait,
  Pace,
  PlanSnapshot,
  ProjectUpdate,
  ProjectView,
  Review,
  RhythmView,
  TaskStatus,
  TaskView,
} from "@throne/protocol"
import { addDays } from "./days.ts"
import { isOpen, onlyYouOf, projectName } from "./lens.ts"
import { byMisses, cadenceDayOf, cadenceWord, rhythmsTodayOf } from "./rhythms.ts"

export const fixtureNow = Date.parse("2026-12-16T17:00:00Z")
const today = "2026-12-16"
const day = 86400000
const ago = (days: number) => fixtureNow - days * day
const hoursAgo = (hours: number) => fixtureNow - hours * 3600000

const health = (mark: Health["mark"], reason: string): Health => ({ mark, reason })

interface AreaSeed {
  readonly id: string
  readonly name: string
  readonly aliases?: ReadonlyArray<string>
  readonly lead: string | null
  readonly private?: boolean
  readonly seenBy?: ReadonlyArray<string>
  readonly repos?: ReadonlyArray<string>
  readonly health: Health
  readonly closedWeeks: ReadonlyArray<number>
}

const areaSeeds: ReadonlyArray<AreaSeed> = [
  {
    id: "exa",
    name: "EXA",
    aliases: ["Execution Associates"],
    lead: "eba",
    repos: ["marketing-site", "legal"],
    health: health("off_track", "1 of 4 projects off track"),
    closedWeeks: [3, 4, 5, 4, 6, 5, 6, 6],
  },
  {
    id: "t500",
    name: "Ticket 500",
    aliases: ["T500"],
    lead: "stub",
    repos: ["app"],
    health: health("at_risk", "Launch is at risk"),
    closedWeeks: [2, 3, 3, 5, 3, 5, 6, 5],
  },
  {
    id: "personal",
    name: "Personal",
    lead: "you",
    private: true,
    health: health("at_risk", "Car registration is 2d overdue"),
    closedWeeks: [3, 2, 3, 3, 2, 3, 3, 2],
  },
  {
    id: "norm",
    name: "norm.game",
    lead: null,
    repos: ["norm"],
    health: health("quiet", "Nothing has moved in 19 days"),
    closedWeeks: [2, 1, 1, 1, 1, 1, 0, 0],
  },
  {
    id: "ocai",
    name: "OCAI",
    aliases: ["Orange County AI"],
    lead: "clem",
    repos: ["scratch"],
    health: health("on_track", "next: call Kaiser, today (you)"),
    closedWeeks: [2, 3, 2, 3, 3, 2, 3, 3],
  },
  {
    id: "throne",
    name: "throne",
    lead: "you",
    repos: ["throne"],
    health: health("on_track", "v11 is on pace for Dec 30"),
    closedWeeks: [5, 6, 5, 7, 6, 5, 6, 7],
  },
  {
    id: "labs",
    name: "52 Labs",
    lead: "you",
    health: health("on_track", "next: Q4 report, Dec 29"),
    closedWeeks: [1, 1, 2, 1, 1, 1, 2, 1],
  },
]

interface ProjectSeed {
  readonly id: string
  readonly areaId: string
  readonly name: string
  readonly client?: string
  readonly target: string | null
  readonly lead?: string
  readonly repos?: ReadonlyArray<string>
  readonly state?: ProjectView["state"]
  readonly closedAt?: number
  readonly health: Health
  readonly perWeek?: number
  readonly onPaceFor?: string
  readonly closedWeeks?: ReadonlyArray<number>
}

const projectSeeds: ReadonlyArray<ProjectSeed> = [
  {
    id: "q4",
    areaId: "exa",
    name: "Q4 close",
    target: "2026-12-31",
    health: health("off_track", "Invoice Acme is 12d overdue, behind a task"),
  },
  {
    id: "portal",
    areaId: "exa",
    name: "Client portal",
    client: "Acme",
    target: "2027-01-08",
    repos: ["portal"],
    health: health("at_risk", "on pace for Jan 13, 5d after its target"),
    perWeek: 3.5,
    onPaceFor: "2027-01-13",
    closedWeeks: [3, 3, 4, 4, 4, 5, 4, 5],
  },
  {
    id: "migration",
    areaId: "exa",
    name: "Data migration",
    client: "Northwind",
    target: "2026-12-19",
    health: health("at_risk", "stalled: waiting on Northwind 9d"),
  },
  {
    id: "retainer",
    areaId: "exa",
    name: "December retainer",
    client: "Acme",
    target: "2026-12-31",
    health: health("on_track", "too early to project · nothing late"),
  },
  {
    id: "brand",
    areaId: "exa",
    name: "Brand site",
    client: "Halcyon",
    target: "2026-12-18",
    state: "delivered",
    closedAt: ago(1),
    health: health("delivered", "delivered Tue, 3 days early"),
  },
  {
    id: "launch",
    areaId: "t500",
    name: "Launch",
    target: "2026-12-25",
    health: health("at_risk", "Seed list QA is 2d overdue · 9 days left"),
  },
  {
    id: "meetup",
    areaId: "ocai",
    name: "January meetup",
    target: "2027-01-14",
    health: health("on_track", "nothing late"),
  },
  {
    id: "v11",
    areaId: "throne",
    name: "v11",
    target: "2026-12-30",
    repos: ["throne"],
    health: health("on_track", "on pace for Dec 30"),
    perWeek: 6,
    onPaceFor: "2026-12-30",
  },
  {
    id: "taxes",
    areaId: "personal",
    name: "Taxes 2026",
    target: "2027-04-15",
    health: health("on_track", "next: gather the 1099s, Jan 15"),
  },
  {
    id: "japan",
    areaId: "personal",
    name: "Japan in April",
    target: "2027-03-20",
    health: health("on_track", "next: book the Kyoto nights, Jan 4"),
  },
]

export const fixtureMilestones: ReadonlyArray<Milestone> = [
  { id: "m-auth", projectId: "portal", name: "Auth and accounts", due: "2026-11-20", position: 0 },
  { id: "m-billing", projectId: "portal", name: "Billing", due: "2026-12-11", position: 1 },
  { id: "m-reports", projectId: "portal", name: "Reports", due: "2026-12-23", position: 2 },
  { id: "m-launch", projectId: "portal", name: "Launch", due: "2027-01-08", position: 3 },
  { id: "m-email", projectId: "launch", name: "Email ready", due: "2026-12-10", position: 0 },
  { id: "m-golive", projectId: "launch", name: "Go live", due: "2026-12-25", position: 1 },
]

interface TaskSeed {
  readonly id: string
  readonly title: string
  readonly area: string | null
  readonly project?: string
  readonly milestone?: string
  readonly status?: TaskStatus
  readonly due?: string
  readonly starred?: boolean
  readonly me?: boolean
  readonly owner?: string
  readonly notes?: string
  readonly outside?: OutsideWait
  readonly after?: ReadonlyArray<string>
  readonly agent?: string
  readonly ask?: {
    readonly id: string
    readonly by: string
    readonly question: string
    readonly since: number
  }
  readonly closedDaysAgo?: number
  readonly touchedDaysAgo?: number
  readonly repeat?: string
}

const seeds: ReadonlyArray<TaskSeed> = [
  // EXA › Acme · Client portal
  ...[
    "Login and sessions",
    "Password reset",
    "Invite flow",
    "Roles",
    "SSO with Acme's IdP",
    "Audit log",
    "Account settings",
    "Two-factor",
    "Session timeout",
  ].map((title, n): TaskSeed => ({
    id: `t-auth-${n}`,
    title,
    area: "exa",
    project: "portal",
    milestone: "m-auth",
    status: "done",
    closedDaysAgo: 30 + n,
  })),
  ...[
    "Stripe customer sync",
    "Plans and prices",
    "Checkout",
    "Proration",
    "Dunning emails",
    "Tax rates",
    "Receipts",
    "Billing portal",
    "Usage metering",
  ].map((title, n): TaskSeed => ({
    id: `t-billing-${n}`,
    title,
    area: "exa",
    project: "portal",
    milestone: "m-billing",
    status: "done",
    closedDaysAgo: 8 + n,
  })),
  {
    id: "t-pdfs",
    title: "Invoice PDFs",
    area: "exa",
    project: "portal",
    milestone: "m-billing",
    status: "done",
    closedDaysAgo: 5,
  },
  {
    id: "t-webhooks",
    title: "Stripe webhooks",
    area: "exa",
    project: "portal",
    milestone: "m-billing",
    status: "done",
    closedDaysAgo: 6,
  },
  {
    id: "t-legacy",
    title: "Legacy CSV import",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "cancelled",
    closedDaysAgo: 10,
  },
  ...["Report schema", "Date ranges", "Saved views", "Report API"].map((title, n): TaskSeed => ({
    id: `t-reports-done-${n}`,
    title,
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "done",
    closedDaysAgo: 1 + n,
  })),
  {
    id: "t-usage",
    title: "Usage report query",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "in_progress",
    due: "2026-12-17",
    starred: true,
    notes: "The query behind the usage chart: per seat, per day, over any range.",
  },
  {
    id: "t-csv",
    title: "CSV export",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "in_progress",
    due: "2026-12-18",
    agent: "t12",
  },
  {
    id: "t-layouts",
    title: "Report layouts",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "in_progress",
    due: "2026-12-18",
    starred: true,
    ask: {
      id: "ask-layouts",
      by: "eba",
      question: "The report layouts are ready. Sign off?",
      since: ago(1),
    },
  },
  {
    id: "t-sample",
    title: "Sample data for the charts",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    status: "in_progress",
    outside: { who: "Acme", since: ago(3), nudgeOn: "2026-12-18" },
  },
  {
    id: "t-charts",
    title: "Chart components",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    due: "2026-12-21",
    after: ["t-sample"],
  },
  {
    id: "t-filters",
    title: "Report filters",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    due: "2026-12-22",
  },
  {
    id: "t-scheduled",
    title: "Scheduled email reports",
    area: "exa",
    project: "portal",
    milestone: "m-reports",
    due: "2026-12-22",
  },
  ...["PDF export", "Report permissions", "Empty states"].map((title, n): TaskSeed => ({
    id: `t-reports-${n}`,
    title,
    area: "exa",
    project: "portal",
    milestone: "m-reports",
  })),
  {
    id: "t-uat",
    title: "UAT with Acme's team",
    area: "exa",
    project: "portal",
    milestone: "m-launch",
    due: "2027-01-05",
    after: ["t-charts"],
  },
  ...["DNS cutover", "Training session", "Go-live checklist", "Handover doc", "Support rota"].map(
    (title, n): TaskSeed => ({
      id: `t-launch-${n}`,
      title,
      area: "exa",
      project: "portal",
      milestone: "m-launch",
    }),
  ),
  // EXA › Q4 close
  {
    id: "t-invoice",
    title: "Invoice Acme for November",
    area: "exa",
    project: "q4",
    due: "2026-12-04",
    after: ["t-reconcile"],
  },
  {
    id: "t-reconcile",
    title: "Reconcile November hours",
    area: "exa",
    project: "q4",
    status: "in_progress",
    due: "2026-12-18",
    starred: true,
  },
  { id: "t-books", title: "Close the books for Q4", area: "exa", project: "q4", due: "2026-12-31" },
  { id: "t-1099", title: "Send the 1099s", area: "exa", project: "q4", due: "2027-01-15" },
  {
    id: "t-q4-done-0",
    title: "October invoices",
    area: "exa",
    project: "q4",
    status: "done",
    closedDaysAgo: 12,
  },
  {
    id: "t-q4-done-1",
    title: "Expense report",
    area: "exa",
    project: "q4",
    status: "done",
    closedDaysAgo: 4,
  },
  // EXA › Northwind · Data migration
  ...[
    ["t-creds", "Prod credentials from Northwind"],
    ["t-mapping", "Field mapping sign-off"],
    ["t-dryrun", "Dry run import"],
  ].map(([id, title]): TaskSeed => ({
    id: id!,
    title: title!,
    area: "exa",
    project: "migration",
    status: "in_progress",
    outside: { who: "Northwind", since: ago(9), nudgeOn: null },
  })),
  {
    id: "t-cutover",
    title: "Cutover plan",
    area: "exa",
    project: "migration",
    due: "2026-12-19",
  },
  { id: "t-rollback", title: "Rollback plan", area: "exa", project: "migration" },
  ...["Schema audit", "Export script", "Staging import", "Data checks", "Kickoff", "Access"].map(
    (title, n): TaskSeed => ({
      id: `t-migration-done-${n}`,
      title,
      area: "exa",
      project: "migration",
      status: "done",
      closedDaysAgo: 10 + n,
    }),
  ),
  // EXA › Acme · December retainer
  {
    id: "t-analytics",
    title: "Monthly analytics report",
    area: "exa",
    project: "retainer",
    due: "2026-12-28",
    repeat: "monthly on the 28th",
  },
  {
    id: "t-refresh",
    title: "Content refresh",
    area: "exa",
    project: "retainer",
    status: "in_progress",
    due: "2026-12-23",
  },
  {
    id: "t-seo",
    title: "SEO fixes",
    area: "exa",
    project: "retainer",
    due: "2026-12-30",
  },
  ...["Holiday banner", "Blog post", "Newsletter", "Landing page", "A/B test"].map(
    (title, n): TaskSeed => ({
      id: `t-retainer-done-${n}`,
      title,
      area: "exa",
      project: "retainer",
      status: "done",
      closedDaysAgo: 2 + n * 2,
    }),
  ),
  // EXA, in no project
  {
    id: "t-eo",
    title: "Renew E&O insurance",
    area: "exa",
    due: "2027-01-05",
    outside: { who: "Carrier", since: ago(12), nudgeOn: "2026-12-18" },
  },
  {
    id: "t-sow",
    title: "Sign the Acme SOW",
    area: "exa",
    due: today,
    me: true,
    notes: "eba put it in your mail\n\nThe SOW is v2, with the reports scope added.",
  },
  { id: "t-rate", title: "Update the rate card", area: "exa", after: ["t-eo"] },
  {
    id: "t-case",
    title: "Redo the case-study template",
    area: "exa",
    touchedDaysAgo: 64,
  },
  { id: "t-site-copy", title: "Refresh the about page", area: "exa" },
  // Ticket 500 › Launch
  {
    id: "t-seed",
    title: "Seed list QA",
    area: "t500",
    project: "launch",
    milestone: "m-golive",
    status: "in_progress",
    due: "2026-12-14",
  },
  {
    id: "t-email",
    title: "Send the launch email",
    area: "t500",
    project: "launch",
    milestone: "m-golive",
    due: "2026-12-18",
    ask: {
      id: "ask-email",
      by: "stub",
      question: "Send the launch email to all 4,210?",
      since: hoursAgo(2),
    },
  },
  {
    id: "t-video",
    title: "Record the launch video",
    area: "t500",
    project: "launch",
    milestone: "m-golive",
    due: "2026-12-18",
    me: true,
    starred: true,
    notes: "stub wrote the script\n\nTwo minutes, the checkout flow end to end.",
  },
  {
    id: "t-payout",
    title: "Stripe payout hold",
    area: "t500",
    project: "launch",
    milestone: "m-golive",
    status: "in_progress",
    outside: { who: "Stripe", since: ago(2), nudgeOn: "2026-12-21" },
  },
  {
    id: "t-checkout",
    title: "Checkout flow fix",
    area: "t500",
    project: "launch",
    milestone: "m-golive",
    status: "in_progress",
    due: "2026-12-17",
    agent: "t9",
  },
  {
    id: "t-email-v3",
    title: "Email v3",
    area: "t500",
    project: "launch",
    milestone: "m-email",
    status: "done",
    closedDaysAgo: 6,
  },
  // OCAI
  {
    id: "t-kaiser",
    title: "Call Kaiser about the sponsor agreement",
    area: "ocai",
    project: "meetup",
    due: today,
    me: true,
    starred: true,
    notes: "clem has your notes\n\nThey want logo placement and a talk slot.",
  },
  {
    id: "t-venue",
    title: "Book the venue for the January meetup",
    area: "ocai",
    project: "meetup",
    due: "2026-12-18",
  },
  {
    id: "t-kaiser-signed",
    title: "Signed sponsor agreement",
    area: "ocai",
    project: "meetup",
    status: "in_progress",
    outside: { who: "Kaiser", since: ago(4), nudgeOn: "2026-12-17" },
  },
  {
    id: "t-speakers",
    title: "Confirm the speakers",
    area: "ocai",
    project: "meetup",
    due: "2026-12-23",
  },
  { id: "t-deck", title: "Kaiser deck outline", area: "ocai", status: "in_progress", agent: "t14" },
  { id: "t-newsletter", title: "December newsletter", area: "ocai", due: "2026-12-20" },
  // throne
  {
    id: "t-swipe",
    title: "Fix inbox swipe",
    area: "throne",
    project: "v11",
    status: "in_progress",
    agent: "t7",
    ask: {
      id: "ask-swipe",
      by: "fix inbox swipe",
      question: "Allow bun test?",
      since: hoursAgo(0.05),
    },
  },
  {
    id: "t-notes",
    title: "v11 release notes",
    area: "throne",
    project: "v11",
    due: "2026-12-29",
  },
  {
    id: "t-plan-ui",
    title: "Plan design",
    area: "throne",
    project: "v11",
    status: "in_progress",
    due: "2026-12-22",
    starred: true,
  },
  { id: "t-themes", title: "Theme gallery", area: "throne", project: "v11", due: "2026-12-28" },
  // 52 Labs
  { id: "t-q4-report", title: "Q4 report", area: "labs", due: "2026-12-29" },
  // norm.game: no bot covers it
  {
    id: "t-domain",
    title: "Renew the norm.game domain",
    area: "norm",
    due: "2026-12-30",
    touchedDaysAgo: 19,
  },
  { id: "t-matchmaking", title: "Patch the matchmaking bug", area: "norm", touchedDaysAgo: 19 },
  { id: "t-press", title: "Update the press kit", area: "norm", touchedDaysAgo: 21 },
  // Personal: his own, and private
  {
    id: "t-dry-cleaning",
    title: "Pick up dry cleaning",
    area: "personal",
    due: today,
    me: true,
  },
  {
    id: "t-registration",
    title: "Renew the car registration",
    area: "personal",
    status: "in_progress",
    due: "2026-12-14",
    outside: { who: "DMV", since: ago(12), nudgeOn: null },
  },
  { id: "t-dentist", title: "Book a dentist cleaning", area: "personal", due: "2026-12-22" },
  {
    id: "t-mom",
    title: "Call Mom about Christmas",
    area: "personal",
    due: "2026-12-19",
    starred: true,
    me: true,
    notes: "Sun: she prefers the 23rd.",
  },
  {
    id: "t-notarize",
    title: "Get the Acme SOW notarized",
    area: "personal",
    due: "2026-12-17",
    me: true,
  },
  {
    id: "t-1099s",
    title: "Gather the 1099s",
    area: "personal",
    project: "taxes",
    status: "in_progress",
    due: "2027-01-15",
  },
  { id: "t-receipts", title: "Scan the medical receipts", area: "personal", project: "taxes" },
  { id: "t-cpa-docs", title: "Send the CPA the organizer", area: "personal", project: "taxes" },
  ...["Last year's return", "Estimated payments"].map((title, n): TaskSeed => ({
    id: `t-taxes-done-${n}`,
    title,
    area: "personal",
    project: "taxes",
    status: "done",
    closedDaysAgo: 3 + n * 4,
  })),
  {
    id: "t-kyoto",
    title: "Book the Kyoto nights",
    area: "personal",
    project: "japan",
    due: "2027-01-04",
  },
  { id: "t-rail", title: "Price the rail pass", area: "personal", project: "japan" },
  ...["Flights", "Tokyo hotel", "Passport check"].map((title, n): TaskSeed => ({
    id: `t-japan-done-${n}`,
    title,
    area: "personal",
    project: "japan",
    status: "done",
    closedDaysAgo: 2 + n * 3,
  })),
  {
    id: "t-gutters",
    title: "Clean the gutters",
    area: "personal",
    status: "cancelled",
    closedDaysAgo: 2,
  },
  // EXA work that waits on a personal task
  {
    id: "t-send-sow",
    title: "Send Acme the signed SOW",
    area: "exa",
    due: "2026-12-18",
    after: ["t-notarize"],
  },
  // In no area: written down, not filed yet
  { id: "t-costco", title: "Look into the Costco business card", area: null },
  { id: "t-scorp", title: "Ask the CPA about an S corp for 52 Labs", area: null },
  { id: "t-notary", title: "Find a notary near the office", area: null },
]

const zero: Counts = {
  todo: 0,
  inProgress: 0,
  blocked: 0,
  blockedOnYou: 0,
  blockedOutside: 0,
  blockedByTask: 0,
  overdue: 0,
  toRoute: 0,
}

/** Open tasks added up, as the server adds them. */
export const countsOf = (tasks: ReadonlyArray<TaskView>): Counts =>
  tasks.filter(isOpen).reduce<Counts>(
    (counts, task) => ({
      todo: counts.todo + Number(task.status === "todo"),
      inProgress: counts.inProgress + Number(task.status === "in_progress"),
      blocked: counts.blocked + Number(task.blocks.length > 0),
      blockedOnYou: counts.blockedOnYou + Number(task.blocks.some((b) => b.kind === "you")),
      blockedOutside: counts.blockedOutside + Number(task.blocks.some((b) => b.kind === "outside")),
      blockedByTask: counts.blockedByTask + Number(task.blocks.some((b) => b.kind === "task")),
      overdue: counts.overdue + Number(task.overdue),
      toRoute: counts.toRoute + Number(task.carriedBy === null && task.areaId !== null),
    }),
    zero,
  )

const pace = (seed: ProjectSeed, tasks: ReadonlyArray<TaskView>): Pace => {
  const scope = tasks.filter((task) => task.status !== "cancelled").length
  const done = tasks.filter((task) => task.status === "done").length
  return {
    scope,
    done,
    perWeek: seed.perWeek ?? 0,
    growthPerWeek: seed.id === "portal" ? 2 : 0,
    projected: seed.onPaceFor !== undefined,
    onPaceFor: seed.onPaceFor ?? null,
    ifGrows: seed.id === "portal" ? "2027-02-19" : null,
    heldUpBy:
      seed.id === "portal"
        ? { taskId: "t-sample", title: "Sample data for the charts", why: "Acme, 3d" }
        : null,
    closedWeeks: seed.closedWeeks ?? [0, 1, 1, 2, 1, 2, 1, 2],
    overdueWeeks: seed.id === "q4" ? [0, 0, 0, 0, 1, 1, 1, 1] : [0, 0, 0, 1, 0, 0, 0, 0],
    burnup: seed.id === "portal" ? portalBurnup(scope, done) : [],
  }
}

/** Acme's portal week by week since it began: scope grew 2 a week, done 3 or 4. */
const portalBurnup = (scope: number, done: number) =>
  [
    "2026-10-26",
    "2026-11-02",
    "2026-11-09",
    "2026-11-16",
    "2026-11-23",
    "2026-11-30",
    "2026-12-07",
    "2026-12-14",
  ].map((week, index, weeks) => {
    const back = weeks.length - 1 - index
    return {
      week,
      scope: Math.max(0, scope - back * 2),
      done: Math.max(0, done - Math.round(back * 3.4)),
    }
  })

/** The updates written on the sample's projects, latest first. */
export const fixtureUpdates: ReadonlyArray<ProjectUpdate> = [
  {
    id: "u-portal-2",
    projectId: "portal",
    mark: "at_risk",
    moved: "Billing shipped (11 of 11). Auth is in UAT with Acme.",
    next: "Reports: usage query Thu, CSV export Fri.",
    inTheWay: "Reports grew by 4. Acme owes sample data. The layouts need your sign-off.",
    by: "bot:eba",
    at: ago(5),
  },
  {
    id: "u-portal-1",
    projectId: "portal",
    mark: "on_track",
    moved: "Auth and accounts done. Billing half way.",
    next: "Finish billing; start Reports.",
    inTheWay: "Nothing.",
    by: "bot:eba",
    at: ago(12),
  },
  {
    id: "u-launch-1",
    projectId: "launch",
    mark: "at_risk",
    moved: "Email v3 is ready.",
    next: "Seed list QA, then the send.",
    inTheWay: "Seed list QA is the last gate and is 2 days late.",
    by: "bot:stub",
    at: hoursAgo(5),
  },
]

interface RhythmSeed {
  readonly id: string
  readonly name: string
  readonly area: string | null
  readonly cadence: RhythmView["cadence"]
  readonly owner?: string
  readonly health: Health
  readonly streak: number
  /** Daily and on days: the past 13 days, oldest first, "x" kept and "o" missed (off days are skipped). */
  readonly kept?: string
  /** Weekly: the 3 weeks before this one, oldest first, and this week's hits so far. */
  readonly weeks?: readonly [number, number, number, number]
  readonly daysOld?: number
}

/** The rates the design keeps: Duolingo, a workout, LinkedIn and the newsletter. */
const rhythmSeeds: ReadonlyArray<RhythmSeed> = [
  {
    id: "r-duolingo",
    name: "Duolingo",
    area: "personal",
    cadence: { kind: "daily" },
    health: health("on_track", "12-day streak"),
    streak: 12,
    kept: "oxxxxxxxxxxxx",
  },
  {
    id: "r-workout",
    name: "Workout",
    area: "personal",
    cadence: { kind: "weekly", times: 3 },
    health: health("on_track", "this week 2 of 3"),
    streak: 1,
    weeks: [3, 2, 3, 2],
  },
  {
    id: "r-linkedin",
    name: "LinkedIn post",
    area: "ocai",
    cadence: { kind: "weekly", times: 3 },
    health: health("at_risk", "1 of 3 this week, 2 days left"),
    streak: 0,
    weeks: [3, 3, 2, 1],
  },
  {
    id: "r-newsletter",
    name: "Newsletter",
    area: "ocai",
    cadence: { kind: "days", days: [4] },
    owner: "clem",
    health: health("at_risk", "missed Dec 11"),
    streak: 0,
    kept: "xo",
  },
]

/** The sample's rhythms, worked out as the server does: who carries each, its week and its strip. */
export const fixtureRhythms = (): ReadonlyArray<RhythmView> =>
  rhythmSeeds.map((seed) => {
    const area = areaSeeds.find((one) => one.id === seed.area)
    const carriedBy = seed.owner ?? area?.lead ?? null
    const monday = addDays(today, -cadenceDayOf(today))
    const counts = (day: string) =>
      seed.cadence.kind !== "days" || seed.cadence.days.includes(cadenceDayOf(day))
    // The past due days, newest last, take the seed's marks from its end.
    const past = Array.from({ length: 13 }, (_, index) => addDays(today, index - 13))
    const due = past.filter(counts)
    const marks = seed.kept ?? ""
    const stateOf = (day: string) => {
      const at = due.indexOf(day) - (due.length - marks.length)
      return at < 0 ? ("off" as const) : marks[at] === "x" ? ("hit" as const) : ("miss" as const)
    }
    const days =
      seed.cadence.kind === "weekly"
        ? []
        : [
            ...past.map((day) => ({ day, state: counts(day) ? stateOf(day) : ("off" as const) })),
            { day: today, state: counts(today) ? ("open" as const) : ("off" as const) },
          ]
    const times = seed.cadence.kind === "weekly" ? seed.cadence.times : 0
    const weeks =
      seed.cadence.kind === "weekly"
        ? (seed.weeks ?? [0, 0, 0, 0]).map((hits, index) => ({
            week: addDays(monday, (index - 3) * 7),
            hits,
            wants: times,
          }))
        : []
    const thisWeek = Array.from({ length: 7 }, (_, index) => addDays(monday, index))
    const hits =
      seed.cadence.kind === "weekly"
        ? (seed.weeks?.[3] ?? 0)
        : thisWeek.filter((day) => days.some((one) => one.day === day && one.state === "hit"))
            .length
    const wants = seed.cadence.kind === "weekly" ? times : thisWeek.filter(counts).length
    const dueToday = seed.cadence.kind === "weekly" ? hits < wants : counts(today)
    return {
      id: seed.id,
      name: seed.name,
      areaId: seed.area,
      cadence: seed.cadence,
      every: cadenceWord(seed.cadence),
      owner: seed.owner ?? null,
      paused: false,
      archived: false,
      createdAt: ago(seed.daysOld ?? 90),
      carriedBy,
      yours: carriedBy === "you",
      health: seed.health,
      streak: seed.streak,
      dueToday,
      doneToday: false,
      week: { hits, wants, daysLeft: 7 - cadenceDayOf(today) },
      days,
      weeks,
    }
  })

/** The design's business as a snapshot: every area, project, milestone and task. */
export const fixturePlan = (): PlanSnapshot => {
  const areaOf = (id: string | null) => areaSeeds.find((one) => one.id === id)
  const projectOf = (id: string | undefined) => projectSeeds.find((one) => one.id === id)
  const titleOf = (id: string) => seeds.find((one) => one.id === id)?.title ?? id
  const statusOf = (id: string) => seeds.find((one) => one.id === id)?.status ?? "todo"
  const tasks: ReadonlyArray<TaskView> = seeds.map((seed) => {
    const status = seed.status ?? "todo"
    const project = projectOf(seed.project)
    const area = areaOf(seed.area)
    const milestone = fixtureMilestones.find((one) => one.id === seed.milestone)
    const carriedBy = seed.owner ?? project?.lead ?? area?.lead ?? null
    const carriedHow =
      seed.owner !== undefined
        ? ("named" as const)
        : project?.lead !== undefined
          ? ("project" as const)
          : area?.lead
            ? ("area" as const)
            : null
    const open = status === "todo" || status === "in_progress"
    const blocks: Array<Block> = []
    if (open && seed.ask)
      blocks.push({
        kind: "you",
        askId: seed.ask.id,
        by: seed.ask.by,
        question: seed.ask.question,
        since: seed.ask.since,
      })
    if (open && seed.outside)
      blocks.push({
        kind: "outside",
        who: seed.outside.who,
        since: seed.outside.since,
        nudgeOn: seed.outside.nudgeOn,
      })
    for (const id of seed.after ?? []) {
      const before = statusOf(id)
      if (open && before !== "done" && before !== "cancelled")
        blocks.push({ kind: "task", taskId: id, title: titleOf(id), status: before })
    }
    const touched = ago(seed.touchedDaysAgo ?? 1)
    return {
      id: seed.id,
      title: seed.title,
      notes: seed.notes ?? "",
      areaId: seed.area,
      projectId: seed.project ?? null,
      milestoneId: seed.milestone ?? null,
      status,
      due: seed.due ?? null,
      starred: seed.starred ?? false,
      me: seed.me ?? false,
      owner: seed.owner ?? null,
      repeat: seed.repeat ?? null,
      outside: seed.outside ?? null,
      after: seed.after ?? [],
      agent: seed.agent ?? null,
      createdBy: "bot:eba",
      createdAt: ago(40),
      touchedAt: touched,
      keptAt: null,
      closedAt: seed.closedDaysAgo === undefined ? null : ago(seed.closedDaysAgo),
      carriedBy,
      yours: (seed.me ?? false) || carriedBy === "you",
      carriedHow,
      blocks,
      blocking: seeds
        .filter(
          (one) =>
            one.after?.includes(seed.id) &&
            (one.status ?? "todo") !== "done" &&
            (one.status ?? "todo") !== "cancelled",
        )
        .map((one) => one.id),
      overdue: open && seed.due !== undefined && seed.due < today,
      stale: open && status === "todo" && (seed.touchedDaysAgo ?? 0) >= 30,
      where: [
        area?.name ?? "No area",
        project && projectName({ name: project.name, client: project.client ?? null }),
        milestone?.name,
      ]
        .filter(Boolean)
        .join(" › "),
    }
  })
  const projects: ReadonlyArray<ProjectView> = projectSeeds.map((seed) => {
    const mine = tasks.filter((task) => task.projectId === seed.id)
    const area = areaOf(seed.areaId)
    const next = mine
      .filter((task) => isOpen(task) && task.due !== null)
      .toSorted((a, b) => a.due!.localeCompare(b.due!))[0]
    return {
      id: seed.id,
      areaId: seed.areaId,
      name: seed.name,
      client: seed.client ?? null,
      target: seed.target,
      lead: seed.lead ?? null,
      repos: seed.repos ?? [],
      state: seed.state ?? "active",
      closedAt: seed.closedAt ?? null,
      note: "",
      createdAt: ago(60),
      health: seed.health,
      ledBy: seed.lead ?? area?.lead ?? null,
      counts: countsOf(mine),
      doneCount: mine.filter((task) => task.status === "done").length,
      pace: pace(seed, mine),
      latestUpdate: fixtureUpdates.find((one) => one.projectId === seed.id) ?? null,
      next: next ? { taskId: next.id, title: next.title, due: next.due } : null,
    }
  })
  const areas: ReadonlyArray<AreaView> = areaSeeds.map((seed, position) => ({
    id: seed.id,
    name: seed.name,
    aliases: seed.aliases ?? [],
    lead: seed.lead,
    private: seed.private ?? false,
    seenBy: seed.seenBy ?? [],
    repos: seed.repos ?? [],
    position,
    archived: false,
    createdAt: ago(200),
    health: seed.health,
    counts: countsOf(tasks.filter((task) => task.areaId === seed.id)),
    closedWeeks: seed.closedWeeks,
  }))
  return {
    revision: 1,
    today,
    areas,
    projects,
    milestones: fixtureMilestones,
    tasks,
    totals: countsOf(tasks),
    closedWeeks: [17, 19, 18, 22, 19, 23, 21, 23],
    overdueWeeks: [1, 1, 2, 1, 1, 2, 2, 2],
    lastReviewedAt: ago(5),
    rhythms: fixtureRhythms(),
    clients: [...new Set(projects.flatMap((one) => (one.client ? [one.client] : [])))]
      .toSorted()
      .map((client) => ({
        client,
        projectIds: projects.filter((one) => one.client === client).map((one) => one.id),
      })),
  }
}

/** This week's review of the sample business. */
export const fixtureReview = (plan: PlanSnapshot = fixturePlan()): Review => {
  const open = plan.tasks.filter(isOpen)
  return {
    weekOf: "2026-12-14",
    lastReviewedAt: plan.lastReviewedAt,
    delivered: {
      closed: plan.closedWeeks.at(-1) ?? 0,
      byArea: plan.areas
        .map((area) => ({ areaId: area.id, closed: area.closedWeeks.at(-1) ?? 0 }))
        .filter((one) => one.closed > 0)
        .toSorted((a, b) => b.closed - a.closed),
      projects: plan.projects.filter((one) => one.state === "delivered"),
      milestones: plan.milestones.filter((one) => one.id === "m-email"),
    },
    slipped: open.filter((task) => task.overdue),
    rhythms: (plan.rhythms ?? []).filter((one) => !one.archived).toSorted(byMisses),
    stalled: open.filter((task) =>
      task.blocks.some((block) => block.kind === "outside" && block.since < ago(7)),
    ),
    toRoute: open.filter((task) => task.carriedBy === null),
    prune: open
      .filter((task) => task.stale || task.touchedAt < ago(18))
      .toSorted((a, b) => a.touchedAt - b.touchedAt),
    updates: fixtureUpdates.filter((one) => one.at > ago(1)),
    nextWeek: [
      {
        day: "2026-12-19",
        text: "Northwind's target date passes: move it?",
        kind: "project",
        id: "migration",
      },
      { day: "2026-12-23", text: "Reports milestone, 8 left", kind: "milestone", id: "m-reports" },
      { day: "2026-12-25", text: "Ticket 500 launch", kind: "project", id: "launch" },
    ],
  }
}

/** What a bot did today, as get_bot_day answers. */
export interface BotDay {
  readonly bot: string
  readonly today: string
  readonly added: ReadonlyArray<TaskView>
  readonly started: ReadonlyArray<TaskView>
  readonly closed: ReadonlyArray<TaskView>
  readonly asks: ReadonlyArray<{
    readonly id: string
    readonly question: string
    readonly taskId: string | null
    readonly at: number
  }>
}

export const fixtureBotDay = (
  plan: PlanSnapshot,
  bot: string,
  projectId: string | null,
): BotDay => {
  const mine = plan.tasks.filter(
    (task) => task.carriedBy === bot && (projectId === null || task.projectId === projectId),
  )
  return {
    bot,
    today: plan.today,
    added: [],
    started: mine.filter((task) => task.status === "in_progress").slice(0, 1),
    closed: mine.filter((task) => task.status === "done").slice(0, 2),
    asks: mine.flatMap((task) =>
      task.blocks.flatMap((block) =>
        block.kind === "you" && block.since > ago(1)
          ? [{ id: block.askId, question: block.question, taskId: task.id, at: block.since }]
          : [],
      ),
    ),
  }
}

/** What Now draws below the asks, from the same business. */
export const fixtureNeedsMe = (plan: PlanSnapshot = fixturePlan()): NeedsMe => {
  return {
    asks: plan.tasks.flatMap((one) =>
      one.blocks.flatMap((block) =>
        block.kind === "you" ? [{ askId: block.askId, task: one }] : [],
      ),
    ),
    onlyYou: onlyYouOf(plan),
    rhythmsToday: rhythmsTodayOf(plan.rhythms),
    slipping: [
      {
        kind: "task",
        id: "t-invoice",
        title: "Invoice Acme for November",
        mark: "off_track",
        reason: "12d overdue · after Reconcile November hours",
        bot: "eba",
        where: "EXA › Q4 close",
      },
      {
        kind: "project",
        id: "portal",
        title: "Acme · Client portal",
        mark: "at_risk",
        reason: "on pace for Jan 13, 5d after its target",
        bot: "eba",
        where: "EXA",
      },
      {
        kind: "task",
        id: "t-seed",
        title: "Seed list QA",
        mark: "at_risk",
        reason: "2d overdue · in progress",
        bot: "stub",
        where: "Ticket 500 › Launch",
      },
    ],
    rest: plan.totals,
  }
}
