// The cuts Plan draws, from one snapshot: areas worst first, the projects
// that put an area off track, open tasks by date, what blocks what, a
// project's tasks by milestone or by status. Pure: the server works out
// every mark and its reason, and this only sorts and groups.
import type {
  AreaView,
  Block,
  Counts,
  Mark,
  Milestone,
  PlanSnapshot,
  ProjectView,
  TaskStatus,
  TaskView,
} from "@lasso/protocol"
import { addDays, daysBetween, sinceShort } from "./days.ts"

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

/** The rest of the work, in one line: `54 open · 16 in progress · 12 blocked · 4 to route`. */
export const countsLine = (counts: Counts): string =>
  [
    `${openCount(counts)} open`,
    counts.inProgress > 0 && `${counts.inProgress} in progress`,
    counts.blocked > 0 && `${counts.blocked} blocked`,
    counts.toRoute > 0 && `${counts.toRoute} to route`,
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
    toRoute: open.filter((task) => task.carriedBy === null),
  }
}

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
    return { kind: "task", text: `after ${block.title}`, taskId: block.taskId }
  if (task.agent !== null && task.status === "in_progress")
    return { kind: "agent", agent: task.agent }
  if (task.status === "in_progress" && task.carriedBy !== null)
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
      status,
      closedAt: open ? null : (task.closedAt ?? nowMs),
      blocks: open ? task.blocks : [],
      touchedAt: nowMs,
    }
  }),
})
