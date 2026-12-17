import {
  planRules as rules,
  type Area,
  type Block,
  type Counts,
  type Health,
  type Milestone,
  type PlanSnapshot,
  type Project,
  type ProjectUpdate,
  type Slip,
  type Task,
  type TaskView,
  type NeedsMe,
} from "../../protocol/src/plan.ts"
import { dayMs, localDay, open, plus, projectName } from "./plan-capture.ts"

import { trends, type Change } from "./plan-pace.ts"
export type AskBlock = Extract<Block, { kind: "you" }> & { taskId: string }
export interface PlanData {
  areas: Area[]
  projects: Project[]
  milestones: Milestone[]
  tasks: Task[]
  asks: AskBlock[]
  updates?: ProjectUpdate[]
  lastReviewedAt?: number | null
  changes?: Change[]
  revision: number
}
export const rank = { off_track: 0, at_risk: 1, quiet: 2, on_track: 3, delivered: 4 }
export const priority = (a: Task, b: Task) =>
  Number(b.starred) - Number(a.starred) ||
  (a.due ?? "z").localeCompare(b.due ?? "z") ||
  a.createdAt - b.createdAt
export function counts(tasks: readonly TaskView[]): Counts {
  const active = tasks.filter(open)
  const blocked = (kind: Block["kind"]) =>
    active.filter((t) => t.blocks.some((b) => b.kind === kind)).length
  return {
    todo: active.filter((t) => t.status === "todo").length,
    inProgress: active.filter((t) => t.status === "in_progress").length,
    blocked: active.filter((t) => t.blocks.length).length,
    blockedOnYou: blocked("you"),
    blockedOutside: blocked("outside"),
    blockedByTask: blocked("task"),
    overdue: active.filter((t) => t.overdue).length,
    toRoute: active.filter((t) => !t.carriedBy).length,
  }
}
const days = (today: string, due: string) => (Date.parse(today) - Date.parse(due)) / dayMs
export function derive(
  data: PlanData,
  now: number,
  at?: { areaId: string | null; projectId: string | null },
  clientOnly = false,
) {
  const { tasks, areas, projects, milestones, asks, revision } = data
  const today = localDay(now)
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const areaById = new Map(areas.map((area) => [area.id, area]))
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const milestoneById = new Map(milestones.map((m) => [m.id, m]))
  const waiting = new Map<string, string[]>()
  for (const t of tasks.filter(open))
    for (const id of t.after) waiting.set(id, [...(waiting.get(id) ?? []), t.id])
  const views = tasks
    .map((t): TaskView => {
      const a = areaById.get(t.areaId ?? ""),
        p = projectById.get(t.projectId ?? ""),
        m = milestoneById.get(t.milestoneId ?? "")
      const blocking = waiting.get(t.id) ?? []
      const blocks: Block[] = []
      if (open(t)) {
        for (const { taskId, ...ask } of asks) if (taskId === t.id) blocks.push(ask)
        if (t.outside) blocks.push({ kind: "outside", ...t.outside })
        for (const id of t.after) {
          const parent = byId.get(id)
          if (parent && open(parent))
            blocks.push({ kind: "task", taskId: id, title: parent.title, status: parent.status })
        }
      }
      return {
        ...t,
        carriedBy: t.owner ?? p?.lead ?? a?.lead ?? null,
        carriedHow: t.owner ? "named" : p?.lead ? "project" : a?.lead ? "area" : null,
        blocks,
        blocking,
        overdue: open(t) && !!t.due && t.due < today,
        stale:
          t.status === "todo" &&
          Math.max(t.touchedAt, t.keptAt ?? 0) <= now - rules.staleDays * dayMs &&
          (!t.due || t.due <= today) &&
          !blocking.length,
        where: [a?.name, p && projectName(p), m?.name].filter(Boolean).join(" › ") || "Plan",
      }
    })
    .toSorted(priority)
  const all = new Map(views.map((t) => [t.id, t]))
  const stalled = (t: TaskView) =>
    t.blocks.find(
      (b) =>
        b.kind !== "task" &&
        now - b.since > (b.kind === "you" ? rules.askWaitDays : rules.outsideStallDays) * dayMs,
    )
  function behind(t: TaskView) {
    const queue = [...t.after],
      seen = new Set<string>()
    for (const id of queue) {
      const parent = all.get(id)
      if (!parent || !open(parent) || seen.has(id)) continue
      seen.add(id)
      if (
        parent.overdue ||
        parent.outside ||
        stalled(parent) ||
        now - parent.touchedAt >= rules.quietDays * dayMs
      )
        return parent
      queue.push(...parent.after)
    }
  }
  const included = projects.filter(
    (p) =>
      (!at?.areaId || p.areaId === at.areaId) &&
      (!at?.projectId || p.id === at.projectId) &&
      (!clientOnly || p.client),
  )
  const ids = new Set(included.map((p) => p.id))
  if (clientOnly)
    included.sort((a, b) => a.client!.localeCompare(b.client!) || a.name.localeCompare(b.name))
  const includes = (t: Pick<Task, "projectId" | "areaId">) =>
    t.projectId
      ? ids.has(t.projectId)
      : !clientOnly && !at?.projectId && (!at?.areaId || t.areaId === at.areaId)
  const selected = views.filter(includes)
  const history = trends(data, today, includes)
  // Keep severity and age separate from the sentence that explains the mark.
  const slips: Slip[] = []
  const age = new Map<string, number>()
  const worstFirst = (a: Slip, b: Slip) =>
    rank[a.mark] - rank[b.mark] || (age.get(b.id) ?? 0) - (age.get(a.id) ?? 0)

  const active = selected.filter(
    (t) =>
      open(t) &&
      (!t.projectId || included.some((p) => p.id === t.projectId && p.state === "active")) &&
      !areas.some((a) => a.id === t.areaId && a.archived),
  )
  const late = (due: string) =>
    days(today, due) > rules.offTrackOverdueDays ? "off_track" : "at_risk"
  for (const t of active) {
    const wait = stalled(t),
      parent = t.due && behind(t)
    const reason = t.overdue
      ? `${days(today, t.due!)}d overdue${parent ? ` · after ${parent.title}` : ""}`
      : parent
        ? `Waiting for ${parent.title}`
        : wait && wait.kind !== "task"
          ? `Waiting on ${wait.kind === "you" ? "you" : wait.who} for ${Math.floor((now - wait.since) / dayMs)}d`
          : null
    if (reason)
      age.set(
        t.id,
        t.overdue
          ? days(today, t.due!)
          : wait && wait.kind !== "task"
            ? (now - wait.since) / dayMs
            : 0,
      )
    if (reason)
      slips.push({
        kind: "task",
        id: t.id,
        title: t.title,
        mark: t.overdue ? late(t.due!) : "at_risk",
        reason,
        bot: t.carriedBy,
        where: t.where,
      })
  }
  const activeMilestones = milestones.filter((m) =>
    included.some((p) => p.id === m.projectId && p.state === "active"),
  )
  const onTrack: Health = { mark: "on_track", reason: "No late work or stalled waits." }
  function health(rows: readonly TaskView[], issues: readonly Slip[], created: number): Health {
    const worst = issues.toSorted(worstFirst)[0]
    if (worst) return { mark: worst.mark, reason: `${worst.title} · ${worst.reason}` }
    const last = rows.reduce((time, t) => Math.max(time, t.touchedAt), created)
    return rows.some(open) && now - last >= rules.quietDays * dayMs
      ? { mark: "quiet", reason: `Nothing moved in ${Math.floor((now - last) / dayMs)} days.` }
      : onTrack
  }
  const projectViews = included.map((p) => {
    const rows = selected.filter((t) => t.projectId === p.id),
      area = areas.find((a) => a.id === p.areaId)!
    const ledBy = p.lead ?? area.lead,
      where = [area.name, projectName(p)].join(" › ")
    const issues = slips.filter((s) => s.kind === "task" && all.get(s.id)?.projectId === p.id)
    for (const m of activeMilestones.filter((item) => item.projectId === p.id))
      if (m.due && m.due < today && active.some((t) => t.milestoneId === m.id)) {
        const slip: Slip = {
          kind: "milestone",
          id: m.id,
          title: m.name,
          mark: "at_risk",
          reason: `${days(today, m.due)}d late`,
          bot: ledBy,
          where,
        }
        age.set(m.id, days(today, m.due))
        issues.push(slip)
        slips.push(slip)
      }
    const pace = history.pace(p.id, rows, all)
    const delay = p.target && pace.onPaceFor ? days(pace.onPaceFor, p.target) : 0
    let mark: Health = health(rows, issues, p.createdAt)
    if (p.state !== "active")
      mark = {
        mark: p.state === "delivered" ? "delivered" : "quiet",
        reason: p.state === "delivered" ? "Delivered." : "Cancelled.",
      }
    else if (p.target && p.target < today)
      mark = { mark: "off_track", reason: `Target passed ${days(today, p.target)}d ago.` }
    else if (delay > 0 && mark.mark !== "off_track") {
      const finish = new Date(pace.onPaceFor!).toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
      })
      mark = { mark: "at_risk", reason: `on pace for ${finish}, ${delay}d after its target` }
      age.set(p.id, delay)
    }
    if (p.target && p.target < today) age.set(p.id, days(today, p.target))
    if (
      !area.archived &&
      p.state === "active" &&
      mark.mark !== "on_track" &&
      (!issues.length || (delay > 0 && mark.mark === "at_risk") || (p.target && p.target < today))
    )
      slips.push({
        kind: "project",
        id: p.id,
        title: projectName(p),
        ...mark,
        bot: ledBy,
        where: area.name,
      })
    const next = rows.filter(open).toSorted((a, b) => (a.due ?? "z").localeCompare(b.due ?? "z"))[0]
    const done = rows.filter((t) => t.status === "done").length
    return {
      ...p,
      health: mark,
      ledBy,
      counts: counts(rows),
      doneCount: done,
      latestUpdate: data.updates?.find((u) => u.projectId === p.id) ?? null,
      next: next ? { taskId: next.id, title: next.title, due: next.due } : null,
      pace,
    }
  })
  const areaViews = areas
    .filter(
      (a) =>
        (!at?.areaId || a.id === at.areaId) &&
        (!clientOnly || included.some((p) => p.areaId === a.id)),
    )
    .map((a) => {
      const rows = selected.filter((t) => t.areaId === a.id)
      let mark = health(
        rows,
        slips.filter((s) => s.kind === "task" && all.get(s.id)?.areaId === a.id),
        a.createdAt,
      )
      for (const p of projectViews)
        if (p.areaId === a.id && p.state === "active" && rank[p.health.mark] < rank[mark.mark])
          mark = p.health
      return {
        ...a,
        health: mark,
        counts: counts(rows),
        closedWeeks: history.areas.get(a.id)!.closedWeeks,
      }
    })
    .toSorted((a, b) => rank[a.health.mark] - rank[b.health.mark] || a.position - b.position)
  const clients = new Map<string, string[]>()
  if (clientOnly)
    for (const p of projectViews) {
      if (!p.client) continue
      const group = clients.get(p.client) ?? []
      group.push(p.id)
      clients.set(p.client, group)
    }
  const snapshot: PlanSnapshot = {
    ...(clientOnly
      ? { clients: Array.from(clients, ([client, projectIds]) => ({ client, projectIds })) }
      : {}),
    revision,
    today,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    areas: areaViews,
    projects: projectViews,
    milestones: activeMilestones,
    tasks: selected.filter((t) => open(t) || (t.closedAt ?? 0) >= now - 30 * dayMs),
    totals: counts(selected),
    closedWeeks: history.total.closedWeeks,
    overdueWeeks: history.total.overdueWeeks,
    lastReviewedAt: data.lastReviewedAt ?? null,
  }
  return { snapshot, views, slips: slips.toSorted(worstFirst) }
}
export function needsMe({ snapshot, slips }: ReturnType<typeof derive>): NeedsMe {
  const { today, tasks, totals } = snapshot
  return {
    asks: tasks.flatMap((task) =>
      task.blocks.flatMap((b) => (b.kind === "you" ? [{ askId: b.askId, task }] : [])),
    ),
    onlyYou: tasks.filter(
      (t) =>
        open(t) &&
        t.me &&
        ((t.due && t.due <= today) || (t.starred && (!t.due || t.due <= plus(today, 6)))),
    ),
    slipping: slips.slice(0, rules.slippingRows),
    rest: totals,
  }
}
