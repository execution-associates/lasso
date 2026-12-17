import { planRules, type Review } from "../../protocol/src/plan.ts"
import { dayMs, monday, open, plus, projectName } from "./plan-capture.ts"
import { derive, rank, type PlanData } from "./plan-derive.ts"

export { monday }
export const midnight = (day: string) => new Date(`${day}T00:00:00`).getTime()

export function weeklyReview(data: PlanData, now: number): Review {
  const {
    views,
    snapshot: { areas, projects, today, lastReviewedAt, rhythms = [] },
  } = derive(data, now)
  const weekOf = monday(today),
    start = midnight(weekOf)
  const delivered = views.filter((t) => t.status === "done" && (t.closedAt ?? 0) >= start)
  const remaining = views.filter(open)
  const milestones = data.milestones.filter((m) => {
    const tasks = views.filter((t) => t.milestoneId === m.id)
    return (
      tasks.some((t) => t.status === "done") &&
      !tasks.some(open) &&
      tasks.some((t) => (t.closedAt ?? 0) >= start)
    )
  })
  const nextWeek: Review["nextWeek"][number][] = []
  const end = plus(today, 7)
  function upcoming(day: string | null, kind: string, id: string, text: string) {
    if (day && day > today && day <= end) nextWeek.push({ day, kind, id, text })
  }
  for (const p of projects) {
    if (p.state !== "active" || areas.some((a) => a.id === p.areaId && a.archived)) continue
    upcoming(p.target, "project", p.id, projectName(p))
    for (const m of data.milestones)
      if (m.projectId === p.id && !milestones.includes(m)) {
        const tasks = views.filter((t) => t.milestoneId === m.id)
        if (!tasks.length || tasks.some(open))
          upcoming(m.due, "milestone", m.id, `${projectName(p)} · ${m.name}`)
      }
  }
  return {
    weekOf,
    rhythms: rhythms.toSorted(
      (a, b) => rank[a.health.mark] - rank[b.health.mark] || a.name.localeCompare(b.name),
    ),
    lastReviewedAt,
    delivered: {
      closed: delivered.length,
      byArea: areas
        .map((a) => ({ areaId: a.id, closed: delivered.filter((t) => t.areaId === a.id).length }))
        .filter((a) => a.closed > 0),
      projects: projects.filter((p) => p.state === "delivered" && (p.closedAt ?? 0) >= start),
      milestones,
    },
    slipped: remaining.filter((t) => t.overdue).toSorted((a, b) => a.due!.localeCompare(b.due!)),
    stalled: remaining
      .filter((t) => t.outside && now - t.outside.since > planRules.outsideStallDays * dayMs)
      .toSorted((a, b) => a.outside!.since - b.outside!.since),
    toRoute: remaining.filter((t) => !t.carriedBy && t.areaId !== null),
    prune: remaining.filter((t) => t.stale).toSorted((a, b) => a.touchedAt - b.touchedAt),
    updates: (data.updates ?? []).filter((u) => lastReviewedAt === null || u.at > lastReviewedAt),
    nextWeek: nextWeek.toSorted((a, b) => a.day.localeCompare(b.day)),
  }
}
