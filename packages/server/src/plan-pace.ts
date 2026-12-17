import { planRules, type Pace, type Task, type TaskView } from "../../protocol/src/plan.ts"
import { dayMs, localDay, open, plus } from "./plan-capture.ts"
import type { PlanData } from "./plan-derive.ts"

export interface Change {
  id: string
  at: number
  field: "status" | "due" | "projectId" | "areaId"
  value: string | null
}
type State = Pick<Task, "projectId" | "areaId" | "due" | "status">
const weeks = () => Array<number>(8).fill(0)
function series() {
  return {
    closedWeeks: weeks(),
    overdueWeeks: weeks(),
    added: 0,
    burnup: [] as { week: string; scope: number; done: number }[],
  }
}
const sum = (values: number[]) => values.slice(-4).reduce((a, b) => a + b, 0)

// Replay only once for the whole portfolio. Bucket by local calendar days so a
// clock change never shifts a closure across a week boundary.
export function trends(data: PlanData, today: string, includes: (row: State) => boolean) {
  const projects = new Map(data.projects.map((p) => [p.id, series()]))
  const areas = new Map(data.areas.map((a) => [a.id, series()]))
  const total = series()
  const changes =
    data.changes ??
    data.tasks
      .flatMap((t) => {
        const initial = (["areaId", "projectId", "due", "status"] as const).map((field) => ({
          id: t.id,
          at: t.createdAt,
          field,
          value: field === "status" && t.closedAt !== null ? "todo" : t[field],
        }))
        if (t.closedAt !== null)
          initial.push({ id: t.id, at: t.closedAt, field: "status", value: t.status })
        return initial
      })
      .toSorted((a, b) => a.at - b.at)
  const age = (at: number) =>
    Math.floor((Date.parse(today) - Date.parse(localDay(at))) / (7 * dayMs))
  const starts = new Map(data.projects.map((p) => [p.id, age(p.createdAt)]))
  const rows = new Map<string, State>()
  let cursor = 0
  for (let i = Math.max(7, ...starts.values()); i >= 0; i--) {
    const week = plus(today, -7 * i)
    const start = new Date(`${plus(week, -6)}T00:00:00`).getTime()
    const end = new Date(`${plus(week, 1)}T00:00:00`).getTime()
    const closed = new Set<string>()
    const added = new Set<string>()
    while (cursor < changes.length && changes[cursor]!.at < end) {
      const { id, field, value, at } = changes[cursor++]!
      const row: State = rows.get(id) ?? {
        projectId: null,
        areaId: null,
        due: null,
        status: "todo",
      }
      if (field === "status" && value === "done" && row.status !== "done" && at >= start)
        closed.add(id)
      if (field === "projectId" && value && row.projectId !== value) added.add(id)
      rows.set(id, { ...row, [field]: value })
    }
    for (const [id, s] of projects)
      if (starts.get(id)! >= i) s.burnup.push({ week, scope: 0, done: 0 })
    for (const [id, row] of rows) {
      const p = projects.get(row.projectId ?? "")
      const point = p?.burnup.at(-1)
      if (point && row.status !== "cancelled") {
        point.scope++
        if (row.status === "done") point.done++
      }
      if (p && i < 4 && added.has(id)) p.added++
      if (i > 7 || !includes(row)) continue
      for (const s of [total, p, areas.get(row.areaId ?? "")]) {
        if (!s) continue
        if (closed.has(id)) s.closedWeeks[7 - i]!++
        if (row.status !== "done" && row.status !== "cancelled" && row.due && row.due < week)
          s.overdueWeeks[7 - i]!++
      }
    }
  }
  function pace(id: string, tasks: readonly TaskView[], all: ReadonlyMap<string, TaskView>): Pace {
    const { closedWeeks, overdueWeeks, burnup, added } = projects.get(id)!
    const done = tasks.filter((t) => t.status === "done").length
    const left = tasks.filter(open)
    const perWeek = sum(closedWeeks) / 4,
      growthPerWeek = added / 4
    const projected =
      starts.get(id)! >= planRules.projectionWeeks && sum(closedWeeks) >= planRules.projectionDone
    const finish = (rate: number) => plus(today, Math.round((7 * left.length) / rate))
    let heldUpBy: Pace["heldUpBy"] = null,
      max = left.length * planRules.heldUpShare
    const behind = new Map<string, number>()
    for (const t of left) {
      const ancestors = new Set(t.after)
      for (const key of ancestors) {
        const parent = all.get(key)
        if (!parent || !open(parent)) continue
        for (const ancestor of parent.after) ancestors.add(ancestor)
        const count = (behind.get(key) ?? 0) + 1
        behind.set(key, count)
        if (count > max) {
          max = count
          heldUpBy = {
            taskId: key,
            title: parent.title,
            why: `${count} of ${left.length} remaining tasks depend on it`,
          }
        }
      }
    }
    return {
      scope: done + left.length,
      done,
      perWeek,
      growthPerWeek,
      projected,
      onPaceFor: projected ? finish(perWeek) : null,
      ifGrows: !projected
        ? null
        : growthPerWeek >= perWeek
          ? "never"
          : finish(perWeek - growthPerWeek),
      heldUpBy,
      closedWeeks,
      overdueWeeks,
      burnup,
    }
  }
  return { total, areas, pace }
}
