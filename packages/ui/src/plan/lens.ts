// The cuts Plan draws, from one snapshot: areas worst first, the projects
// that put an area off track, open tasks by date, what blocks what, a
// project's tasks by milestone or by status. Pure: the server works out
// every mark and its reason, and this only sorts and groups.
import {
  leadYou,
  type AreaView,
  type Block,
  type Counts,
  type Mark,
  type Milestone,
  type PlanSnapshot,
  type ProjectView,
  type RhythmView,
  type TaskStatus,
  type TaskView,
} from "@lasso/protocol"
import { addDays, dayOf, daysBetween, shortDate, sinceShort } from "./days.ts"

/** Worst first: off track, at risk, quiet, on track, delivered. */
export const markRank = (mark: Mark): number =>
  ({ off_track: 0, at_risk: 1, quiet: 2, on_track: 3, delivered: 4 })[mark]

/** A mark that is not "on track" or "delivered": something to look at. */
export const troubled = (mark: Mark): boolean =>
  mark === "off_track" || mark === "at_risk" || mark === "quiet"

export const markWords: Record<Mark, string> = {
  off_track: "off track",
  at_risk: "at risk",
  quiet: "quiet",
  on_track: "on track",
  delivered: "delivered",
}

export const isOpen = (task: { readonly status: TaskStatus }): boolean =>
  task.status === "todo" || task.status === "in_progress"

/** The areas Plan lists, one line each, worst first and then in their own order. */
export const areasWorstFirst = (plan: PlanSnapshot): ReadonlyArray<AreaView> =>
  plan.areas
    .filter((area) => !area.archived)
    .toSorted(
      (a, b) => markRank(a.health.mark) - markRank(b.health.mark) || a.position - b.position,
    )

/**
 * Is the task filed in an area Plan no longer lists (archived, or gone)?
 * The Tasks lens gathers these under "Archived areas" so none goes undrawn.
 */
export const inArchivedArea = (
  plan: PlanSnapshot,
): ((item: { readonly areaId: string | null }) => boolean) => {
  const live = new Set(plan.areas.filter((area) => !area.archived).map((area) => area.id))
  return (item) => item.areaId !== null && !live.has(item.areaId)
}

/** An area's projects: the active ones worst first, by target within a mark. */
export const projectsOf = (
  plan: PlanSnapshot,
  areaId: string,
  state: "active" | "closed" = "active",
): ReadonlyArray<ProjectView> =>
  plan.projects
    .filter(
      (project) =>
        project.areaId === areaId && (state === "active") === (project.state === "active"),
    )
    .toSorted((a, b) =>
      state === "closed"
        ? (b.closedAt ?? 0) - (a.closedAt ?? 0)
        : markRank(a.health.mark) - markRank(b.health.mark) ||
          (a.target ?? "9999").localeCompare(b.target ?? "9999") ||
          a.name.localeCompare(b.name),
    )

/** An area's projects that put it where it is (not on track), and how many more are fine. */
export const troubleOf = (
  plan: PlanSnapshot,
  areaId: string,
): { readonly shown: ReadonlyArray<ProjectView>; readonly rest: number } => {
  const all = projectsOf(plan, areaId)
  const shown = all.filter((project) => troubled(project.health.mark))
  return { shown, rest: all.length - shown.length }
}

/** A project as it is named everywhere: `Acme · Client portal` when it has a client. */
export const projectName = (project: {
  readonly name: string
  readonly client: string | null
}): string => (project.client ? `${project.client} · ${project.name}` : project.name)

/** An area's size, as its Plan line says it: `4 projects · 31 open`. */
export const areaSize = (plan: PlanSnapshot, area: AreaView): string => {
  const projects = projectsOf(plan, area.id).length
  const open = openCount(area.counts)
  const parts = [
    projects > 0 && `${projects} ${projects === 1 ? "project" : "projects"}`,
    area.lead === null && open > 0 ? `${open} open, to route` : `${open} open`,
  ]
  return parts.filter(Boolean).join(" · ")
}

export const openCount = (counts: Counts): number => counts.todo + counts.inProgress

/**
 * The rest of the work, in one line: `54 open · 16 in progress · 12 blocked · 3 to route · 2 to file`.
 * The counts' toRoute holds tasks in an area nobody carries; `noArea` counts the tasks
 * with no area, which are to file.
 */
export const countsLine = (counts: Counts, noArea = 0): string =>
  [
    `${openCount(counts)} open`,
    counts.inProgress > 0 && `${counts.inProgress} in progress`,
    counts.blocked > 0 && `${counts.blocked} blocked`,
    counts.toRoute > 0 && `${counts.toRoute} to route`,
    noArea > 0 && `${noArea} to file`,
  ]
    .filter(Boolean)
    .join(" · ")

/** What Plan's place counts in the sidebar: the areas at risk or off track. */
export const planCount = (plan: PlanSnapshot | null): number =>
  plan === null
    ? 0
    : plan.areas.filter(
        (area) =>
          !area.archived && (area.health.mark === "off_track" || area.health.mark === "at_risk"),
      ).length

const bars = "▁▂▃▄▅▆▇█"

/** Eight weeks as eight block characters, scaled to the tallest; all zero is a flat line. */
export const sparkline = (values: ReadonlyArray<number>): string => {
  const top = Math.max(0, ...values)
  return values
    .map((value) =>
      top === 0 ? bars[0] : (bars[Math.min(7, Math.round((value / top) * 7))] ?? bars[0]),
    )
    .join("")
}

/**
 * Open tasks in the order a list shows them: in progress first, then by due
 * day (undated last), starred before the rest on the same day.
 */
export const byWork = (a: TaskView, b: TaskView): number =>
  Number(b.status === "in_progress") - Number(a.status === "in_progress") ||
  (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
  Number(b.starred) - Number(a.starred) ||
  a.createdAt - b.createdAt

export type UpcomingGroup = "overdue" | "today" | "week" | "later"

export const upcomingTitles: Record<UpcomingGroup, string> = {
  overdue: "Overdue",
  today: "Today",
  week: "This week",
  later: "Later",
}

/** Open tasks by when they are due: overdue, today, the six days after, later; and how many have no date. */
export const upcoming = (
  plan: PlanSnapshot,
): {
  readonly groups: ReadonlyArray<{
    readonly group: UpcomingGroup
    readonly tasks: ReadonlyArray<TaskView>
  }>
  readonly undated: number
} => {
  const open = plan.tasks.filter(isOpen)
  const dated = open.filter((task) => task.due !== null).toSorted(byWork)
  const weekEnd = addDays(plan.today, 6)
  const groupOf = (due: string): UpcomingGroup =>
    due < plan.today ? "overdue" : due === plan.today ? "today" : due <= weekEnd ? "week" : "later"
  const order: ReadonlyArray<UpcomingGroup> = ["overdue", "today", "week", "later"]
  return {
    groups: order
      .map((group) => ({
        group,
        tasks: dated
          .filter((task) => groupOf(task.due!) === group)
          .toSorted((a, b) => a.due!.localeCompare(b.due!) || byWork(a, b)),
      }))
      .filter((one) => one.tasks.length > 0),
    undated: open.length - dated.length,
  }
}

type BlockOf<K extends Block["kind"]> = Extract<Block, { readonly kind: K }>

export interface Blocked<K extends Block["kind"]> {
  readonly task: TaskView
  readonly block: BlockOf<K>
}

/** When a block began, for "oldest first": an ask's or a wait's start; a task's, its own touch. */
const blockSince = (task: TaskView, block: Block): number =>
  block.kind === "task" ? task.touchedAt : block.since

/** What cannot move, three ways, oldest first, and what no bot carries. */
export const blockedLens = (
  plan: PlanSnapshot,
): {
  readonly onYou: ReadonlyArray<Blocked<"you">>
  readonly outside: ReadonlyArray<Blocked<"outside">>
  readonly byTask: ReadonlyArray<Blocked<"task">>
  readonly toRoute: ReadonlyArray<TaskView>
} => {
  const open = plan.tasks.filter(isOpen)
  const of = <K extends Block["kind"]>(kind: K): ReadonlyArray<Blocked<K>> =>
    open
      .flatMap((task) =>
        task.blocks
          .filter((block): block is BlockOf<K> => block.kind === kind)
          .slice(0, 1)
          .map((block) => ({ task, block })),
      )
      .toSorted((a, b) => blockSince(a.task, a.block) - blockSince(b.task, b.block))
  return {
    onYou: of("you"),
    outside: of("outside"),
    byTask: of("task"),
    toRoute: toRouteOf(plan),
  }
}

/** Open tasks in an area no bot covers and he does not lead: to route. */
export const toRouteOf = (plan: PlanSnapshot): ReadonlyArray<TaskView> =>
  plan.tasks.filter((task) => isOpen(task) && task.areaId !== null && task.carriedBy === null)

/** Open tasks in no area: written down and not filed yet. */
export const noAreaOf = (plan: PlanSnapshot): ReadonlyArray<TaskView> =>
  plan.tasks.filter((task) => isOpen(task) && task.areaId === null)

/** The area's lead in words: a bot's name, "you", or "to route". */
export const leadWords = (lead: string | null): string => lead ?? "to route"

/** An area he leads: no bot carries it. */
export const ledByYou = (area: { readonly lead: string | null }): boolean => area.lead === leadYou

/**
 * Now's Only you: what is his (marked me, or in an area he leads), open, and
 * due today, overdue, or starred this week. Life and work in one list, by day.
 */
export const onlyYouOf = (plan: PlanSnapshot): ReadonlyArray<TaskView> => {
  const weekEnd = addDays(plan.today, 6)
  return plan.tasks
    .filter(
      (task) =>
        isOpen(task) &&
        task.yours &&
        ((task.due !== null && task.due <= plan.today) ||
          (task.starred && (task.due === null || task.due <= weekEnd))),
    )
    .toSorted(byDay)
}

/** Soonest due first, undated last; starred first on a day, then the older. */
export const byDay = (a: TaskView, b: TaskView): number =>
  (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
  Number(b.starred) - Number(a.starred) ||
  Number(b.status === "in_progress") - Number(a.status === "in_progress") ||
  a.createdAt - b.createdAt

/** Why the tasks to route have no bot: `3 in norm.game, which no bot covers · 1 with no area`. */
export const toRouteWhy = (plan: PlanSnapshot, tasks: ReadonlyArray<TaskView>): string => {
  const byArea = new Map<string | null, number>()
  for (const task of tasks) byArea.set(task.areaId, (byArea.get(task.areaId) ?? 0) + 1)
  return [...byArea]
    .map(([areaId, n]) => {
      if (areaId === null) return `${n} with no area`
      const area = plan.areas.find((one) => one.id === areaId)
      return area?.lead === null
        ? `${n} in ${area.name}, which no bot covers`
        : `${n} in ${area?.name ?? "an area"}`
    })
    .join(" · ")
}

/**
 * How a task stands, for a row's last column: why it is blocked (an ask, an
 * outside wait, the task it comes after), else who is on it. A plain todo
 * says nothing. The view adds an agent's live mark from the fleet.
 */
export type Stands =
  | { readonly kind: "you"; readonly by: string; readonly text: string }
  | { readonly kind: "outside"; readonly text: string }
  | { readonly kind: "task"; readonly text: string; readonly taskId: string }
  /** A blocker in a private area the caller does not see: only that it waits. */
  | { readonly kind: "hidden"; readonly text: string }
  | { readonly kind: "agent"; readonly agent: string }
  | { readonly kind: "working"; readonly bot: string; readonly text: string }
  | { readonly kind: "me"; readonly text: string }
  | { readonly kind: "none" }

export const standsOf = (task: TaskView, nowMs: number): Stands => {
  const block = task.blocks[0]
  if (block?.kind === "you") return { kind: "you", by: block.by, text: `${block.by} asks you` }
  if (block?.kind === "outside")
    return { kind: "outside", text: `→ ${block.who} · ${sinceShort(block.since, nowMs)}` }
  if (block?.kind === "task")
    return block.private === true || block.taskId === ""
      ? { kind: "hidden", text: "after a private task" }
      : { kind: "task", text: `after ${block.title}`, taskId: block.taskId }
  if (task.agent !== null && task.status === "in_progress")
    return { kind: "agent", agent: task.agent }
  if (task.status === "in_progress" && task.carriedBy !== null && task.carriedBy !== leadYou)
    return { kind: "working", bot: task.carriedBy, text: `${task.carriedBy} working` }
  if (task.me) return { kind: "me", text: "you" }
  return { kind: "none" }
}

/** A project's open (or, with `all`, every) task, by its milestone, in the milestones' order; loose ones last. */
export const byMilestone = (
  plan: PlanSnapshot,
  projectId: string,
  keep: (task: TaskView) => boolean = isOpen,
): ReadonlyArray<{
  readonly milestone: Milestone | null
  readonly tasks: ReadonlyArray<TaskView>
  readonly done: number
  readonly total: number
}> => {
  const tasks = plan.tasks.filter((task) => task.projectId === projectId)
  const milestones = plan.milestones
    .filter((one) => one.projectId === projectId)
    .toSorted((a, b) => a.position - b.position)
  const section = (milestone: Milestone | null) => {
    const mine = tasks.filter((task) => task.milestoneId === (milestone?.id ?? null))
    const counted = mine.filter((task) => task.status !== "cancelled")
    return {
      milestone,
      tasks: mine.filter(keep).toSorted(byWork),
      done: counted.filter((task) => task.status === "done").length,
      total: counted.length,
    }
  }
  const loose = section(null)
  return [...milestones.map(section), ...(loose.tasks.length > 0 || loose.total > 0 ? [loose] : [])]
}

export const statuses: ReadonlyArray<TaskStatus> = ["todo", "in_progress", "done", "cancelled"]

export const statusWords: Record<TaskStatus, string> = {
  todo: "Todo",
  in_progress: "In progress",
  done: "Done",
  cancelled: "Cancelled",
}

/** The board's four columns: open ones in work order, closed ones newest first. */
export const boardColumns = (
  tasks: ReadonlyArray<TaskView>,
): Record<TaskStatus, ReadonlyArray<TaskView>> => {
  const column = (status: TaskStatus) =>
    tasks
      .filter((task) => task.status === status)
      .toSorted(isOpen({ status }) ? byWork : (a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
  return {
    todo: column("todo"),
    in_progress: column("in_progress"),
    done: column("done"),
    cancelled: column("cancelled"),
  }
}

/** The status `[` or `]` moves a task to: one column left or right, never off the board. */
export const stepStatus = (status: TaskStatus, by: -1 | 1): TaskStatus =>
  statuses[Math.min(statuses.length - 1, Math.max(0, statuses.indexOf(status) + by))]!

/** Every repository named on an area, or on one of its projects, with that area. */
export const areaOfRepo = (plan: PlanSnapshot): ReadonlyMap<string, AreaView> => {
  const map = new Map<string, AreaView>()
  for (const area of plan.areas) {
    if (area.archived) continue
    for (const repo of area.repos) map.set(repo, area)
  }
  for (const project of plan.projects) {
    const area = plan.areas.find((one) => one.id === project.areaId)
    if (area === undefined || area.archived) continue
    for (const repo of project.repos) if (!map.has(repo)) map.set(repo, area)
  }
  return map
}

/** The repositories whose agents belong to an area or a project: its own, and for an area its projects'. */
export const reposOf = (
  plan: PlanSnapshot,
  at: { readonly kind: "area" | "project"; readonly id: string },
): ReadonlyArray<string> => {
  if (at.kind === "project") return plan.projects.find((one) => one.id === at.id)?.repos ?? []
  const area = plan.areas.find((one) => one.id === at.id)
  const own = area?.repos ?? []
  const projects = plan.projects
    .filter((one) => one.areaId === at.id && one.state === "active")
    .flatMap((one) => one.repos)
  return [...new Set([...own, ...projects])]
}

/** A task's place on the ladder, each rung with what it links to. */
export const crumbsOf = (
  plan: PlanSnapshot,
  task: {
    readonly areaId: string | null
    readonly projectId: string | null
    readonly milestoneId: string | null
  },
): ReadonlyArray<{
  readonly label: string
  readonly to: { readonly kind: "area" | "project"; readonly id: string } | null
}> => {
  const area = plan.areas.find((one) => one.id === task.areaId)
  const project = plan.projects.find((one) => one.id === task.projectId)
  const milestone = plan.milestones.find((one) => one.id === task.milestoneId)
  return [
    ...(area ? [{ label: area.name, to: { kind: "area" as const, id: area.id } }] : []),
    ...(project
      ? [{ label: projectName(project), to: { kind: "project" as const, id: project.id } }]
      : []),
    ...(milestone ? [{ label: milestone.name, to: null }] : []),
  ]
}

/** A milestone's head: `8 left, 7 days`, `done`, or `8 left, 2d late`. */
export const milestoneState = (
  section: { readonly milestone: Milestone | null; readonly done: number; readonly total: number },
  today: string,
): string => {
  const left = section.total - section.done
  if (section.total > 0 && left === 0) return "done"
  const due = section.milestone?.due ?? null
  if (due === null) return left > 0 ? `${left} left` : ""
  const days = daysBetween(today, due)
  return days >= 0
    ? `${left} left, ${days} ${days === 1 ? "day" : "days"}`
    : `${left} left, ${-days}d late`
}

/** The open tasks an area or a project holds, as its Where it stands panel adds them up. */
export const standing = (
  tasks: ReadonlyArray<TaskView>,
): {
  readonly open: number
  readonly inProgress: number
  readonly todo: number
  readonly blocked: number
  readonly onYou: number
  readonly outside: ReadonlyArray<{
    readonly who: string
    readonly n: number
    readonly since: number
  }>
  readonly byTask: number
} => {
  const open = tasks.filter(isOpen)
  const outside = new Map<string, { n: number; since: number }>()
  for (const task of open)
    for (const block of task.blocks.slice(0, 1))
      if (block.kind === "outside") {
        const was = outside.get(block.who)
        outside.set(block.who, {
          n: (was?.n ?? 0) + 1,
          since: Math.min(was?.since ?? block.since, block.since),
        })
      }
  return {
    open: open.length,
    inProgress: open.filter((task) => task.status === "in_progress").length,
    todo: open.filter((task) => task.status === "todo").length,
    blocked: open.filter((task) => task.blocks.length > 0).length,
    onYou: open.filter((task) => task.blocks[0]?.kind === "you").length,
    outside: [...outside].map(([who, one]) => ({ who, ...one })),
    byTask: open.filter((task) => task.blocks[0]?.kind === "task").length,
  }
}

/** The tasks an area holds directly, in no project. */
export const looseTasks = (plan: PlanSnapshot, areaId: string): ReadonlyArray<TaskView> =>
  plan.tasks
    .filter((task) => task.areaId === areaId && task.projectId === null && isOpen(task))
    .toSorted(byWork)

/** The tasks of an area (all of its own and its projects') or of a project. */
export const tasksAt = (
  plan: PlanSnapshot,
  at: { readonly kind: "area" | "project"; readonly id: string },
): ReadonlyArray<TaskView> =>
  plan.tasks.filter((task) =>
    at.kind === "project" ? task.projectId === at.id : task.areaId === at.id,
  )

/**
 * The snapshot with a change shown at once, before lasso has it: the fields
 * set, closed when done or cancelled, its blocks gone once it is. The next
 * snapshot replaces it with what lasso works out.
 */
export const withChange = (
  plan: PlanSnapshot,
  id: string,
  change: {
    readonly status?: TaskStatus
    readonly title?: string
    readonly due?: string | null
    readonly starred?: boolean
    readonly me?: boolean
    readonly notes?: string
    readonly repeat?: string | null
    readonly areaId?: string | null
    readonly projectId?: string | null
    readonly milestoneId?: string | null
    readonly owner?: string | null
  },
  nowMs: number,
): PlanSnapshot => ({
  ...plan,
  tasks: plan.tasks.map((task) => {
    if (task.id !== id) return task
    const status = change.status ?? task.status
    const open = isOpen({ status })
    return {
      ...task,
      ...(change.title !== undefined ? { title: change.title } : {}),
      ...(change.due !== undefined ? { due: change.due } : {}),
      ...(change.starred !== undefined ? { starred: change.starred } : {}),
      ...(change.me !== undefined ? { me: change.me } : {}),
      ...(change.notes !== undefined ? { notes: change.notes } : {}),
      ...(change.repeat !== undefined ? { repeat: change.repeat } : {}),
      ...(change.areaId !== undefined ? { areaId: change.areaId } : {}),
      ...(change.projectId !== undefined ? { projectId: change.projectId } : {}),
      ...(change.milestoneId !== undefined ? { milestoneId: change.milestoneId } : {}),
      ...(change.owner !== undefined ? { owner: change.owner } : {}),
      status,
      closedAt: open ? null : (task.closedAt ?? nowMs),
      blocks: open ? task.blocks : [],
      touchedAt: nowMs,
    }
  }),
})

// Pace, clients and the review (P3).

const perWeekWords = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}/wk`

/** A project's pace as one line: "24 of 38 · 3.5/wk · on pace for Jan 13 · scope +2/wk". */
export const paceLine = (project: ProjectView): string => {
  const pace = project.pace
  const done = `${pace.done} of ${pace.scope}`
  if (!pace.projected) return `${done} · too early to project`
  return [
    done,
    perWeekWords(pace.perWeek),
    pace.onPaceFor !== null && `on pace for ${shortDate(pace.onPaceFor)}`,
    pace.growthPerWeek > 0 && `scope +${perWeekWords(pace.growthPerWeek)}`,
  ]
    .filter(Boolean)
    .join(" · ")
}

/** How the projection stands against the target: "5d after target", "2d early", or nothing. */
export const againstTarget = (project: ProjectView): string | null => {
  const { onPaceFor } = project.pace
  if (!project.pace.projected || onPaceFor === null || project.target === null) return null
  const late = daysBetween(project.target, onPaceFor)
  return late === 0 ? "on its target" : late > 0 ? `${late}d after target` : `${-late}d early`
}

/** "if scope keeps growing": a date, or "not converging". */
export const ifGrowsWords = (project: ProjectView): string | null => {
  const grows = project.pace.ifGrows
  if (grows === null || !project.pace.projected) return null
  return /^\d{4}-\d\d-\d\d$/.test(grows) ? shortDate(grows) : "not converging"
}

/** A trend in a word, from 8 weeks: the last 4 against the 4 before. */
export const trendWord = (values: ReadonlyArray<number>, rising: string, falling: string) => {
  const sum = (part: ReadonlyArray<number>) => part.reduce((a, b) => a + b, 0)
  const recent = sum(values.slice(-4))
  const before = sum(values.slice(-8, -4))
  if (recent === 0 && before === 0) return "none"
  if (recent > before * 1.25) return rising
  if (recent * 1.25 < before) return falling
  return "steady"
}

/** The author of an update in words: "you" or the bot's name. */
export const byWords = (by: string): string =>
  by === "owner" ? "you" : by.startsWith("bot:") ? by.slice(4) : by

/** Projects by who they are for, clients in name order; work with no client is under Areas. */
export const clientsLens = (plan: PlanSnapshot) => {
  const active = plan.areas.filter((area) => !area.archived).map((area) => area.id)
  const projects = plan.projects.filter(
    (one) => active.includes(one.areaId) && one.state !== "cancelled",
  )
  const groups =
    plan.clients ??
    [...new Set(projects.flatMap((one) => (one.client ? [one.client] : [])))]
      .toSorted((a, b) => a.localeCompare(b))
      .map((client) => ({
        client,
        projectIds: projects.filter((one) => one.client === client).map((one) => one.id),
      }))
  const clients = groups
    .map((group) => ({
      client: group.client,
      projects: group.projectIds
        .flatMap((id) => projects.filter((one) => one.id === id))
        .toSorted((a, b) => markRank(a.health.mark) - markRank(b.health.mark)),
    }))
    .filter((group) => group.projects.length > 0)
  const without = projects.filter((one) => one.client === null && one.state === "active")
  return { clients, without }
}

/** The clients' week in a line: "1 delivered · 2 at risk · 1 stalled on its client · 1 blocked on you". */
export const clientsWeek = (
  projects: ReadonlyArray<ProjectView>,
  today: string,
  timeZone?: string,
): string => {
  const weekAgo = addDays(today, -7)
  const delivered = projects.filter(
    (one) =>
      one.state === "delivered" &&
      one.closedAt !== null &&
      dayOf(one.closedAt, timeZone) >= weekAgo,
  ).length
  const risky = projects.filter((one) => one.state === "active" && troubled(one.health.mark)).length
  const stalled = projects.filter(
    (one) => one.state === "active" && one.counts.blockedOutside > 0,
  ).length
  const onYou = projects.filter(
    (one) => one.state === "active" && one.counts.blockedOnYou > 0,
  ).length
  const parts = [
    delivered > 0 && `${delivered} delivered`,
    risky > 0 && `${risky} not on track`,
    stalled > 0 && `${stalled} on their client`,
    onYou > 0 && `${onYou} blocked on you`,
  ].filter(Boolean)
  return parts.length === 0 ? "all on track" : parts.join(" · ")
}

/** The oldest outside wait among a project's open tasks, in days. */
export const oldestOutside = (
  plan: PlanSnapshot,
  projectId: string,
  nowMs: number,
): number | null => {
  const since = plan.tasks
    .filter((task) => task.projectId === projectId && isOpen(task))
    .flatMap((task) =>
      task.blocks.flatMap((block) => (block.kind === "outside" ? [block.since] : [])),
    )
  return since.length === 0 ? null : Math.floor((nowMs - Math.min(...since)) / 86400000)
}

/**
 * A project stalled on its client, in days: its open work waits outside
 * (every open task blocked, one at least by someone outside), or it cannot be
 * projected while something waits outside. Null when it is not.
 */
export const stalledDays = (
  plan: PlanSnapshot,
  project: ProjectView,
  nowMs: number,
): number | null => {
  const counts = project.counts
  if (project.state !== "active" || counts.blockedOutside === 0) return null
  const open = openCount(counts)
  const stuck = counts.blocked >= open || !project.pace.projected
  return stuck ? oldestOutside(plan, project.id, nowMs) : null
}

// The Tasks lens: every task in one place, grouped, filtered, the stale and
// the closed behind their switches.

export type TasksGroupBy = "area" | "project" | "status" | "bot" | "due"

export const tasksGroupBys: ReadonlyArray<TasksGroupBy> = [
  "area",
  "project",
  "status",
  "bot",
  "due",
]

export const tasksGroupWords: Record<TasksGroupBy, string> = {
  area: "Area",
  project: "Project",
  status: "Status",
  bot: "Bot",
  due: "Due",
}

/**
 * The lens's switches and menus. `area` is an area's id, "none" or "archived"
 * (any area Plan no longer lists); `bot` a name, "you" or "route".
 */
export interface TasksFilter {
  readonly area: string | null
  readonly bot: string | null
  /** Me: only what is his. */
  readonly mine: boolean
  readonly blocked: boolean
  readonly dueWeek: boolean
  readonly stale: boolean
  readonly closed: boolean
  /** Rhythms beside the tasks; undefined counts as on. */
  readonly rhythms?: boolean
}

export const noFilter: TasksFilter = {
  area: null,
  bot: null,
  mine: false,
  blocked: false,
  dueWeek: false,
  stale: false,
  closed: false,
  rhythms: true,
}

/** What a drop on a group sets on the task: its place, its status or its bot. Null: it takes no drop. */
export type GroupDrop =
  | { readonly areaId: string | null; readonly projectId: null; readonly milestoneId: null }
  | { readonly areaId: string; readonly projectId: string; readonly milestoneId: null }
  | { readonly status: TaskStatus }
  | { readonly owner: string }

export interface TaskGroup {
  /** Stable across renders and visits: what a fold remembers. */
  readonly key: string
  readonly label: string
  /** Who carries it, after the count: a bot, "you", "to route"; "" says nothing. */
  readonly lead: string
  /** Quiet words at the group's right edge ("to file"), past its numbers. */
  readonly note: string
  readonly tasks: ReadonlyArray<TaskView>
  /** Its rhythms, drawn as a block above its tasks; never in its counts. */
  readonly rhythms: ReadonlyArray<RhythmView>
  readonly drop: GroupDrop | null
}

const closedOrder = (a: TaskView, b: TaskView) => (b.closedAt ?? 0) - (a.closedAt ?? 0)

/** Open first, soonest due first; then the closed, newest first. */
const groupOrder = (a: TaskView, b: TaskView) =>
  Number(!isOpen(a)) - Number(!isOpen(b)) || (isOpen(a) ? byDay(a, b) : closedOrder(a, b))

/** Does the task pass the lens's menus and switches (stale and closed aside)? */
export const passes = (plan: PlanSnapshot, filter: TasksFilter) => {
  const weekEnd = addDays(plan.today, 6)
  const archived = inArchivedArea(plan)
  return (task: TaskView): boolean =>
    (filter.area === null ||
      (filter.area === "none"
        ? task.areaId === null
        : filter.area === "archived"
          ? archived(task)
          : task.areaId === filter.area)) &&
    (filter.bot === null ||
      (filter.bot === "route"
        ? task.carriedBy === null && task.areaId !== null
        : task.carriedBy === filter.bot)) &&
    (!filter.mine || task.yours) &&
    (!filter.blocked || task.blocks.length > 0) &&
    (!filter.dueWeek || (task.due !== null && task.due <= weekEnd))
}

/**
 * The rhythms the lens draws beside its tasks: none with its Rhythms switch
 * off or Blocked on (a rhythm is never blocked). The Area and Bot menus
 * apply as they do to tasks, Me keeps his, and Due this week keeps those due
 * today (and those already kept today, so a hit logged here stays in view).
 * Archived ones never; paused ones as the area page draws them. In the
 * order they were made.
 */
export const rhythmsShown = (
  plan: PlanSnapshot,
  filter: TasksFilter,
): ReadonlyArray<RhythmView> => {
  if (filter.rhythms === false || filter.blocked) return []
  const archived = inArchivedArea(plan)
  return (plan.rhythms ?? [])
    .filter(
      (rhythm) =>
        !rhythm.archived &&
        (filter.area === null ||
          (filter.area === "none"
            ? rhythm.areaId === null
            : filter.area === "archived"
              ? archived(rhythm)
              : rhythm.areaId === filter.area)) &&
        (filter.bot === null ||
          (filter.bot === "route"
            ? rhythm.carriedBy === null && rhythm.areaId !== null
            : rhythm.carriedBy === filter.bot)) &&
        (!filter.mine || rhythm.yours) &&
        (!filter.dueWeek || (!rhythm.paused && (rhythm.dueToday || rhythm.doneToday))),
    )
    .toSorted((a, b) => a.createdAt - b.createdAt)
}

/** The tasks the lens draws, and what its foot says is hidden. */
export const tasksShown = (
  plan: PlanSnapshot,
  filter: TasksFilter,
): {
  readonly tasks: ReadonlyArray<TaskView>
  readonly open: number
  readonly stale: number
  readonly closed: number
} => {
  const kept = plan.tasks.filter(passes(plan, filter))
  const stale = kept.filter((task) => isOpen(task) && task.stale).length
  const closed = kept.filter((task) => !isOpen(task)).length
  const tasks = kept.filter(
    (task) => (filter.closed || isOpen(task)) && (filter.stale || !task.stale || !isOpen(task)),
  )
  return { tasks, open: tasks.filter(isOpen).length, stale, closed }
}

/** The key of the one group the rhythms gather in when the lens is not by area or by bot. */
export const rhythmsGroupKey = "rhythms"

/**
 * The lens's groups, in order: areas as Plan orders them, then "Archived
 * areas" (tasks in an area Plan no longer lists), with "No area" last;
 * projects by area then mark, then "Archived areas" and "No project"; the four statuses; bots by name with
 * "you", then "to route"; due by when. Empty groups are left out.
 *
 * Rhythms ride along: by area or by bot each group carries its own, drawn
 * above its tasks; by project, status or due they gather in one "Rhythms"
 * group placed first.
 */
export const tasksGroups = (
  plan: PlanSnapshot,
  by: TasksGroupBy,
  tasks: ReadonlyArray<TaskView>,
  rhythms: ReadonlyArray<RhythmView> = [],
): ReadonlyArray<TaskGroup> => {
  const sorted = tasks.toSorted(groupOrder)
  const noArea: TaskGroup = {
    key: "area:none",
    label: "No area",
    lead: "",
    note: "to file",
    tasks: sorted.filter((task) => task.areaId === null),
    rhythms:
      by === "area"
        ? rhythms.filter((rhythm) => rhythm.areaId === null)
        : rhythms.filter((rhythm) => rhythm.areaId === null && rhythm.carriedBy === null),
    drop: { areaId: null, projectId: null, milestoneId: null },
  }
  const archived = inArchivedArea(plan)
  const archivedAreas = (key: string): TaskGroup => ({
    key,
    label: "Archived areas",
    lead: "",
    note: "",
    tasks: sorted.filter(archived),
    rhythms: key === "area:archived" ? rhythms.filter(archived) : [],
    drop: null,
  })
  const rhythmsGroup: TaskGroup = {
    key: rhythmsGroupKey,
    label: "Rhythms",
    lead: "",
    note: "",
    tasks: [],
    rhythms,
    drop: null,
  }
  const groups = ((): ReadonlyArray<TaskGroup> => {
    switch (by) {
      case "area":
        return [
          ...areasWorstFirst(plan).map((area): TaskGroup => ({
            key: `area:${area.id}`,
            label: area.name,
            lead: leadWords(area.lead),
            note: "",
            tasks: sorted.filter((task) => task.areaId === area.id),
            rhythms: rhythms.filter((rhythm) => rhythm.areaId === area.id),
            drop: { areaId: area.id, projectId: null, milestoneId: null },
          })),
          archivedAreas("area:archived"),
          noArea,
        ]
      case "project": {
        const projects = areasWorstFirst(plan).flatMap((area) => projectsOf(plan, area.id))
        return [
          rhythmsGroup,
          ...projects.map((project): TaskGroup => ({
            key: `project:${project.id}`,
            label: projectName(project),
            lead: leadWords(project.ledBy),
            note: plan.areas.find((one) => one.id === project.areaId)?.name ?? "",
            tasks: sorted.filter((task) => task.projectId === project.id),
            rhythms: [],
            drop: { areaId: project.areaId, projectId: project.id, milestoneId: null },
          })),
          archivedAreas("project:archived"),
          {
            key: "project:none",
            label: "No project",
            lead: "",
            note: "",
            tasks: sorted.filter(
              (task) =>
                !archived(task) &&
                (task.projectId === null ||
                  !projects.some((project) => project.id === task.projectId)),
            ),
            rhythms: [],
            drop: null,
          },
        ]
      }
      case "status":
        return [
          rhythmsGroup,
          ...statuses.map((status): TaskGroup => ({
            key: `status:${status}`,
            label: statusWords[status],
            lead: "",
            note: "",
            tasks: sorted.filter((task) => task.status === status),
            rhythms: [],
            drop: { status },
          })),
        ]
      case "bot": {
        const bots = [
          ...new Set(
            [...sorted, ...rhythms].flatMap((one) =>
              one.carriedBy !== null && one.carriedBy !== leadYou ? [one.carriedBy] : [],
            ),
          ),
        ].toSorted((a, b) => a.localeCompare(b))
        return [
          ...bots.map((bot): TaskGroup => ({
            key: `bot:${bot}`,
            label: bot,
            lead: "",
            note: "",
            tasks: sorted.filter((task) => task.carriedBy === bot),
            rhythms: rhythms.filter((rhythm) => rhythm.carriedBy === bot),
            drop: { owner: bot },
          })),
          {
            key: "bot:you",
            label: "You",
            lead: "",
            note: "no bot",
            tasks: sorted.filter((task) => task.carriedBy === leadYou),
            rhythms: rhythms.filter((rhythm) => rhythm.carriedBy === leadYou),
            drop: null,
          },
          {
            key: "bot:route",
            label: "To route",
            lead: "",
            note: "no bot covers it",
            tasks: sorted.filter((task) => task.carriedBy === null && task.areaId !== null),
            rhythms: rhythms.filter(
              (rhythm) => rhythm.carriedBy === null && rhythm.areaId !== null,
            ),
            drop: null,
          },
          noArea,
        ]
      }
      case "due": {
        const weekEnd = addDays(plan.today, 6)
        const when = (task: TaskView) =>
          task.due === null
            ? "none"
            : task.due < plan.today
              ? "overdue"
              : task.due === plan.today
                ? "today"
                : task.due <= weekEnd
                  ? "week"
                  : "later"
        return [
          rhythmsGroup,
          ...(
            [
              ["overdue", "Overdue"],
              ["today", "Today"],
              ["week", "This week"],
              ["later", "Later"],
              ["none", "No date"],
            ] as const
          ).map(([key, label]): TaskGroup => ({
            key: `due:${key}`,
            label,
            lead: "",
            note: "",
            tasks: sorted.filter((task) => when(task) === key),
            rhythms: [],
            drop: null,
          })),
        ]
      }
    }
  })()
  return groups.filter((group) => group.tasks.length > 0 || group.rhythms.length > 0)
}

/** A group's numbers at its right: "10 in progress · 8 blocked", of its open tasks. */
export const groupLine = (tasks: ReadonlyArray<TaskView>): string => {
  const open = tasks.filter(isOpen)
  const inProgress = open.filter((task) => task.status === "in_progress").length
  const blocked = open.filter((task) => task.blocks.length > 0).length
  return [inProgress > 0 && `${inProgress} in progress`, blocked > 0 && `${blocked} blocked`]
    .filter(Boolean)
    .join(" · ")
}
