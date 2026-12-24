import { randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import {
  type Mark,
  type RhythmHit,
  type RhythmView,
  leadYou,
  type Area,
  type Project,
  type Task,
  type Milestone,
  type Brief,
  type ProjectUpdate,
} from "../../protocol/src/plan.ts"
import { ActionError } from "./actions.ts"
import {
  capture,
  dateOf,
  dayMs,
  findTask,
  localDay,
  locate,
  matchingAreas,
  nextRepeat,
  open,
  plus,
  projectName,
} from "./plan-capture.ts"
import { derive, visiblePlan, planOwner, rank, type PlanData } from "./plan-derive.ts"
import { weeklyReview, midnight, monday } from "./plan-review.ts"
import type { ReminderRow } from "./plan-reminders.ts"
import {
  cadenceWords,
  findRhythm,
  hitDay,
  hitWords,
  parseEvery,
  rhythmView,
  type StoredRhythm,
} from "./plan-rhythms.ts"
import type { RhythmInput, TaskInput, TaskFilter } from "./api-plan.ts"

const flag = (v: TaskFilter["me"], actual: boolean) =>
  v === undefined || actual === (v === true || v === "1" || v === "true")
const newId = () => randomBytes(9).toString("base64url")
function required(value: string) {
  if (!value.trim()) throw new ActionError("A non-empty name or title is required")
  return value.trim()
}
function byId<T extends { id: string }>(rows: readonly T[], id: string) {
  const row = rows.find((r) => r.id === id)
  if (!row) throw new ActionError(`Unknown id: ${id}`, 404)
  return row
}
function privateRefusal() {
  return new ActionError("Private area. Move the task or add the bot to seenBy.", 403)
}
function requireLead(actor: string, lead?: string | null) {
  if (!planOwner(actor) && (lead === leadYou || actor !== `bot:${lead ?? ""}`))
    throw new ActionError("Only the owner or lead can change this", 403)
}
// Both single and bulk writes reach this check inside the same transaction
// that resolves the task's location and inherited lead.
function requireTaskAccess(data: PlanData, actor: string, task: Task, destination = false) {
  if (!actor.startsWith("bot:")) return
  const bot = actor.slice(4)
  if (
    bot &&
    bot !== leadYou &&
    (task.owner === bot ||
      data.projects.some((p) => p.id === task.projectId && p.lead === bot) ||
      data.areas.some((a) => a.id === task.areaId && a.lead === bot))
  )
    return
  throw new ActionError(
    destination
      ? "You can move tasks only where you carry them or lead the destination project or area."
      : "You can change only tasks you carry or tasks in a project or area you lead.",
    403,
  )
}
function context(data: PlanData, actor: string, repo?: string) {
  const areas = data.areas.filter((a) => !a.archived)
  const matches = (r: string) => r === repo || r === repo?.split("/").at(-1)
  if (repo) {
    const projects = data.projects.filter(
      (p) => p.state === "active" && p.repos.some(matches) && areas.some((a) => a.id === p.areaId),
    )
    if (projects.length === 1) return projects[0]?.id
    if (projects.length > 1)
      return new Set(projects.map((p) => p.areaId)).size === 1 ? projects[0]?.areaId : undefined
  }
  const candidates = areas.filter((a) =>
    repo ? a.repos.some(matches) : a.lead && a.lead !== leadYou && actor === `bot:${a.lead}`,
  )
  return candidates.length === 1 ? candidates[0]?.id : undefined
}
function location(
  data: PlanData,
  input: TaskInput,
  old: Task | undefined,
  parsed: ReturnType<typeof capture>,
  fallback?: string,
) {
  const { areaId, projectId, milestoneId } = input
  const explicit = areaId !== undefined || projectId !== undefined || milestoneId !== undefined
  const where = input.where ?? parsed.where
  if (!explicit && !where && old)
    return { areaId: old.areaId, projectId: old.projectId, milestoneId: old.milestoneId }
  if (!explicit) {
    return { ...locate(data, where, old ? "" : parsed.title, fallback), milestoneId: null }
  }
  const m = milestoneId ? byId(data.milestones, milestoneId) : null
  const pid =
    m?.projectId ??
    (projectId !== undefined ? projectId : areaId !== undefined ? null : old?.projectId)
  const p = pid ? byId(data.projects, pid) : null
  const aid = p?.areaId ?? (areaId !== undefined ? areaId : old?.areaId)
  if ((areaId != null && aid !== areaId) || (projectId != null && pid !== projectId))
    throw new ActionError("Area, project and milestone must belong together")
  if (aid != null) byId(data.areas, aid)
  return { areaId: aid ?? null, projectId: p?.id ?? null, milestoneId: m?.id ?? null }
}
function dependencies(tasks: Task[], id: string, raw: string | readonly string[], visible: Task[]) {
  const after = [
    ...new Set((typeof raw === "string" ? [raw] : raw).map((q) => findTask(visible, q).id)),
  ]
  const seen = new Set(after)
  for (const key of seen) {
    if (key === id) throw new ActionError("A task cannot depend on itself, even indirectly")
    for (const ancestor of byId(tasks, key).after) seen.add(ancestor)
  }
  return after
}
// Only explicit line labels start a new section. Ordinary prose, including
// punctuation and line breaks, stays together in the current section.
function updateSections(text: string) {
  const sections = { moved: [] as string[], next: [] as string[], inTheWay: [] as string[] }
  let key: keyof typeof sections = "moved"
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(moved|next|in the way)\s*:\s*/i.exec(line)
    if (match) {
      const label = match[1]!.toLowerCase()
      key = label === "moved" ? "moved" : label === "next" ? "next" : "inTheWay"
    }
    sections[key].push(line.slice(match?.[0].length ?? 0))
  }
  return {
    moved: sections.moved.join("\n"),
    next: sections.next.join("\n"),
    inTheWay: sections.inTheWay.join("\n"),
  }
}
const fieldNames: Record<string, string> = {
  areaId: "area",
  projectId: "project",
  milestoneId: "milestone",
  due: "due day",
  repeat: "repeat",
  notes: "notes",
  owner: "bot",
  agent: "agent",
  title: "title",
}
/** One line of a task's history, in words: names, not ids. */
function historyText(
  snapshot: {
    areas: readonly Area[]
    projects: readonly Project[]
    milestones: readonly Milestone[]
  },
  field: string,
  from: unknown,
  to: unknown,
) {
  const name = fieldNames[field] ?? field
  if (to === null || to === "") return `Cleared ${name}`
  if (field === "status") return `Moved to ${String(to).replace("_", " ")}`
  if (field === "starred") return to ? "Starred" : "Unstarred"
  if (field === "me") return to ? "Marked as only you can do it" : "No longer only you"
  if (field === "notes") return "Edited the notes"
  if (field === "due") return `Due ${String(to)}`
  if (field === "outside" && typeof to === "object" && "who" in to)
    return `Waiting on ${String(to.who)}`
  if (field === "areaId" || field === "projectId" || field === "milestoneId") {
    const project = snapshot.projects.find((p) => p.id === to)
    const place =
      field === "areaId"
        ? snapshot.areas.find((a) => a.id === to)?.name
        : field === "projectId"
          ? project && projectName(project)
          : snapshot.milestones.find((m) => m.id === to)?.name
    return `${from === null ? "In" : "Moved to"} ${place ?? `another ${name}`}`
  }
  return `Set ${name} to ${typeof to === "object" ? JSON.stringify(to) : String(to)}`
}
function rhythmArea(areas: readonly Area[], query: string) {
  return locate({ areas, projects: [] }, required(query)).areaId
}
function dueForBot(rhythms: readonly RhythmView[] = [], bot: string) {
  return rhythms.filter((r) => r.carriedBy === bot && !r.yours && r.dueToday && !r.doneToday)
}
export class PlanStore {
  constructor(
    readonly db: Db,
    readonly now = Date.now,
    readonly changed?: (revision: number) => void,
  ) {}
  async revision() {
    return (await this.db.get<{ revision: number }>("SELECT revision FROM plan_version"))!.revision
  }
  private async rows<T>(table: "areas" | "projects" | "milestones" | "tasks" | "rhythms") {
    return (await this.db.all<{ data: T }>(`SELECT data FROM plan_${table} ORDER BY id`)).map(
      (r) => r.data,
    )
  }
  private async load(): Promise<PlanData> {
    const hits = new Map<string, Set<string>>()
    for (const { rhythm_id, day } of await this.db.all<{ rhythm_id: string; day: string }>(
      "SELECT rhythm_id,day FROM plan_rhythm_hits",
    )) {
      const days = hits.get(rhythm_id) ?? new Set<string>()
      days.add(day)
      hits.set(rhythm_id, days)
    }
    const tasks = await this.rows<Task>("tasks")
    const links = await this.db.all<{ task_id: string; predecessor: string }>(
      "SELECT * FROM plan_task_after ORDER BY task_id,predecessor",
    )
    const after = new Map<string, string[]>()
    for (const l of links) after.set(l.task_id, [...(after.get(l.task_id) ?? []), l.predecessor])
    const asks = await this.db.all<{
      task: string
      id: string
      question: string
      by: string
      since: number
    }>(`SELECT task_id AS task,id,question,COALESCE(NULLIF(terminal,''),title) AS by,created_ms AS since FROM agent_asks WHERE state='open' AND task_id IS NOT NULL
 UNION ALL SELECT a.task_id,a.id,a.question,b.name,(extract(epoch from a.created_at::timestamptz)*1000)::bigint FROM chat_asks a JOIN chat_bots b ON a.bot_id=b.id WHERE a.state='open' AND a.task_id IS NOT NULL ORDER BY since`)
    return {
      revision: await this.revision(),
      rhythms: await this.rows<StoredRhythm>("rhythms"),
      hits,
      lastReviewedAt: (await this.db.get<{ reviewed_at: number | null }>(
        "SELECT reviewed_at FROM plan_version",
      ))!.reviewed_at,
      updates: await this.allUpdates(),
      changes: await this.db.all(
        `SELECT task_id AS id, field, new_value AS value, at FROM plan_task_events WHERE field IN ('status','due','projectId','areaId') ORDER BY at,seq`,
      ),
      areas: (await this.rows<Area>("areas")).map((a) => ({
        ...a,
        private: a.private ?? false,
        seenBy: a.seenBy ?? [],
      })),
      projects: await this.rows<Project>("projects"),
      milestones: await this.rows<Milestone>("milestones"),
      tasks: tasks.map((t) => ({ ...t, after: after.get(t.id) ?? [] })),
      asks: asks.map(({ task, id, ...a }) => ({ ...a, kind: "you", taskId: task, askId: id })),
    }
  }
  read(at?: string, by?: string, actor = "owner") {
    return this.db.tx(async () => {
      const data = visiblePlan(await this.load(), actor)
      return derive(data, this.now(), at ? locate(data, at) : undefined, by === "client")
    })
  }
  async list(filter: TaskFilter, actor = "owner") {
    const {
      views,
      snapshot: { today, areas, projects },
    } = await this.read(undefined, undefined, actor)
    // Every word, in any order, in the title or the notes: "mom christmas" finds
    // "Call Mom about Christmas".
    const words = filter.text?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
    const where = filter.where ? locate({ areas, projects }, filter.where) : null
    return views.filter(
      (t) =>
        words.every((w) => `${t.title}\n${t.notes}`.toLowerCase().includes(w)) &&
        (!where ||
          (t.areaId === where.areaId && (!where.projectId || t.projectId === where.projectId))) &&
        (!filter.owner || t.carriedBy === filter.owner.replace(/^@/, "")) &&
        (filter.status ? filter.status === t.status : open(t)) &&
        flag(filter.me, t.me) &&
        flag(filter.stale, t.stale) &&
        (!filter.blocked ||
          t.blocks.some((b) => filter.blocked === "any" || b.kind === filter.blocked)) &&
        (!filter.due ||
          (filter.due === "overdue"
            ? t.overdue
            : filter.due === "none"
              ? !t.due
              : filter.due === "today"
                ? t.due === today
                : t.due && t.due >= today && t.due <= plus(today, 6))),
    )
  }
  get(id: string, actor = "owner") {
    return this.db.tx(async () => {
      const { views, snapshot } = await this.read(undefined, undefined, actor),
        task = findTask(views, id)
      const events = await this.db.all<{
        field: string
        from: unknown
        to: unknown
        at: number
        by: string
      }>(
        'SELECT field,old_value AS "from",new_value AS "to",at,actor AS "by" FROM plan_task_events WHERE task_id=? ORDER BY seq',
        task.id,
      )
      // Raw before/after values can contain previous private notes and foreign ids.
      if (!planOwner(actor)) {
        const lastMove = events.findLastIndex(
          (e) =>
            e.field === "areaId" && e.from !== null && !snapshot.areas.some((a) => a.id === e.from),
        )
        if (lastMove >= 0) events.splice(0, lastMove + 1)
      }
      const titles = new Map(views.map((t) => [t.id, t.title]))
      const history = events.flatMap(({ field, from, to, at, by }) => {
        if (field === "status" && from === null) return [{ at, by, text: `Created as ${to}` }]
        if (field === "unblocked") return [{ at, by, text: "Dependencies cleared" }]
        if (field === "closedAt" || field === "createdAt" || (from === null && to === null))
          return []
        if (field === "after" && Array.isArray(to)) {
          const names = to.map((parentId) => titles.get(parentId) ?? "a private task")
          return [
            { at, by, text: names.length ? `After ${names.join(", ")}` : "Cleared dependencies" },
          ]
        }
        return [{ at, by, text: historyText(snapshot, field, from, to) }]
      })
      return {
        ...task,
        events: planOwner(actor) ? events : [],
        history,
        blockingTasks: views.filter((t) => task.blocking.includes(t.id)),
      }
    })
  }
  // Serialize changes before reading dependencies. Every part of a write,
  // including its events, repeat and revision, commits or retries together.
  private async write<T>(fn: (data: PlanData, now: number) => Promise<T>) {
    return this.db.tx(async () => {
      await this.db.run("UPDATE plan_version SET revision=revision+1")
      const data = await this.load()
      this.db.afterCommit(() => this.changed?.(data.revision))
      return fn(data, this.now())
    })
  }
  private async event(
    id: string,
    field: string,
    from: unknown,
    to: unknown,
    at: number,
    actor: string,
  ) {
    await this.db.run(
      "INSERT INTO plan_task_events(task_id,field,old_value,new_value,at,actor) VALUES (?,?,?,?,?,?)",
      id,
      field,
      JSON.stringify(from ?? null),
      JSON.stringify(to),
      at,
      actor,
    )
  }
  private async save(task: Task, actor: string, series: string, old?: Task) {
    const { after, ...fields } = task
    await this.db.run(
      "INSERT INTO plan_tasks(id,data,series) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,import_run=NULL",
      task.id,
      JSON.stringify(fields),
      series,
    )
    await this.db.run("DELETE FROM plan_task_after WHERE task_id=?", task.id)
    for (const predecessor of after)
      await this.db.run("INSERT INTO plan_task_after VALUES (?,?)", task.id, predecessor)
    for (const key of Object.keys(task) as (keyof Task)[])
      if (
        (old ||
          ["status", "projectId", "areaId", "due"].includes(key) ||
          (key === "after" && task.after.length > 0)) &&
        key !== "touchedAt" &&
        JSON.stringify(task[key]) !== JSON.stringify(old?.[key])
      )
        await this.event(task.id, key, old?.[key], task[key], task.touchedAt, actor)
  }
  private async change(
    data: PlanData,
    now: number,
    input: TaskInput & { keep?: boolean },
    actor: string,
    repo?: string,
  ) {
    const scoped = visiblePlan(data, actor)
    const old =
        input.id !== undefined ? byId(data.tasks, findTask(scoped.tasks, input.id).id) : undefined,
      id = old?.id ?? newId(),
      today = localDay(now)
    if (old) requireTaskAccess(data, actor, old)
    const parsed = capture(
      input.text ?? "",
      today,
      input.after === undefined ? scoped.tasks : undefined,
    )
    const day = (raw: string | null | undefined) => (raw == null ? null : dateOf(raw, today))
    const status = input.status ?? old?.status ?? "todo"
    const after = input.after ?? parsed.after
    // A restricted editor can only replace the links it saw. Preserve hidden
    // predecessors, including those already complete, for the owner.
    const hiddenAfter =
      old && after !== undefined && scoped !== data
        ? old.after.filter((parent) => !scoped.tasks.some((t) => t.id === parent))
        : []
    const notes = input.notes ?? old?.notes ?? ""
    let place
    try {
      place = location(scoped, input, old, parsed, context(scoped, actor, repo))
    } catch (error) {
      if (!planOwner(actor) && error instanceof ActionError && error.status === 404)
        throw new ActionError(
          "Unknown or private destination. Move the task or add the bot to seenBy.",
          403,
        )
      throw error
    }
    const task: Task = {
      id,
      title: required(input.title ?? old?.title ?? parsed.title),
      status,
      notes:
        input.note === undefined
          ? notes
          : [notes, `${today} · ${required(input.note)}`].filter(Boolean).join("\n"),
      ...place,
      after:
        after === undefined
          ? (old?.after ?? [])
          : [...dependencies(data.tasks, id, after, scoped.tasks), ...hiddenAfter],
      due: input.due === undefined ? (old?.due ?? parsed.due) : day(input.due),
      me: input.me ?? old?.me ?? parsed.me,
      starred: input.starred ?? old?.starred ?? parsed.starred,
      owner:
        input.owner === undefined
          ? (old?.owner ?? parsed.owner)
          : input.owner === null
            ? null
            : required(input.owner.replace(/^@/, "")),
      repeat: input.repeat === undefined ? (old?.repeat ?? null) : input.repeat,
      agent: input.agent === undefined ? (old?.agent ?? null) : input.agent,
      outside:
        input.outside === undefined
          ? (old?.outside ?? null)
          : input.outside
            ? {
                who: required(input.outside.who),
                since: old?.outside?.who === input.outside.who ? old.outside.since : now,
                nudgeOn: day(input.outside.nudgeOn),
              }
            : null,
      createdBy: old?.createdBy ?? actor,
      createdAt: old?.createdAt ?? now,
      touchedAt: now,
      keptAt: input.keep ? now : (old?.keptAt ?? null),
      closedAt:
        status === "done" || status === "cancelled"
          ? status === old?.status
            ? old.closedAt
            : now
          : null,
    }
    const area = data.areas.find((a) => a.id === task.areaId)
    if (
      area?.private &&
      task.owner &&
      task.owner !== leadYou &&
      !area.seenBy.includes(task.owner) &&
      (old?.owner !== task.owner || old.areaId !== task.areaId || input.owner !== undefined)
    )
      throw privateRefusal()
    if (
      old &&
      !planOwner(actor) &&
      data.areas.some((a) => a.id === old.areaId && a.private) &&
      (task.areaId !== old.areaId || task.agent !== old.agent)
    )
      throw privateRefusal()
    if (
      old &&
      (old.areaId !== task.areaId ||
        old.projectId !== task.projectId ||
        old.milestoneId !== task.milestoneId)
    ) {
      // A simultaneous reassignment cannot grant access to the destination.
      requireTaskAccess(
        data,
        actor,
        { ...task, owner: task.owner === old.owner ? task.owner : null },
        true,
      )
    }
    const due = task.repeat !== null ? nextRepeat(task.repeat, task.due ?? today) : null
    const series = old
      ? (await this.db.get<{ series: string }>("SELECT series FROM plan_tasks WHERE id=?", id))!
          .series
      : id
    if (
      old &&
      !open(old) &&
      open(task) &&
      (await this.db.get(
        "SELECT id FROM plan_tasks WHERE series=? AND data->>'status' IN ('todo','in_progress')",
        series,
      ))
    )
      throw new ActionError("This repeat already has an open copy")
    await this.save(task, actor, series, old)
    if (old && open(old) && !open(task)) {
      for (const child of data.tasks)
        if (
          open(child) &&
          child.after.includes(id) &&
          !child.after.some((other) => other !== id && open(byId(data.tasks, other)))
        )
          await this.event(child.id, "unblocked", id, null, now, actor)
    }
    if (due && status === "done" && (!old || open(old)))
      await this.save(
        {
          ...task,
          id: newId(),
          due,
          status: "todo",
          outside: null,
          after: [],
          agent: null,
          createdBy: actor,
          createdAt: now,
          closedAt: null,
          keptAt: null,
        },
        actor,
        series,
      )
    if (old) data.tasks[data.tasks.indexOf(old)] = task
    const revealed =
      old && old.areaId !== task.areaId && data.areas.some((a) => a.id === old.areaId && a.private)
    const lead =
      task.owner ?? data.projects.find((p) => p.id === task.projectId)?.lead ?? area?.lead
    const audience = area?.private
      ? area.seenBy.join(", ")
      : lead && lead !== leadYou
        ? `All bots, including ${lead},`
        : "All bots"
    return { id, notice: revealed && audience ? `${audience} will now see this task.` : "" }
  }
  importReminders(rows: readonly ReminderRow[], actor: string) {
    if (!planOwner(actor)) throw new ActionError("Owner required", 403)
    return this.write(async (data, now) => {
      const run = newId(),
        expires = now + 7 * dayMs
      const known = new Set(
        (
          await this.db.all<{ reminder_id: string }>(
            "SELECT reminder_id FROM plan_tasks WHERE reminder_id IS NOT NULL",
          )
        ).map((r) => r.reminder_id),
      )
      const areas: Area[] = [],
        taskIds: string[] = [],
        counts = new Map<string, number>(),
        lists = new Set<string>()
      for (const r of rows) {
        if (r.completed || known.has(r.id) || r.list.toLowerCase() === "reminders") continue
        if (!taskIds.length)
          await this.db.run("INSERT INTO plan_reminder_runs VALUES (?,?,0,'[]')", run, expires)
        known.add(required(r.id))
        const name = required(r.list),
          key = name.toLowerCase()
        let area: Area | undefined
        if (key !== "inbox") {
          const matches = matchingAreas(data.areas, name)
          if (matches.length > 1)
            throw new ActionError(
              `More than one area matches ${name}. Check names and aliases before importing.`,
            )
          area = matches[0]
          if (!area) {
            area = await this.put("areas", {
              id: newId(),
              name,
              lead: leadYou,
              private: key === "personal",
              seenBy: [],
              repos: [],
              aliases: [],
              position: data.areas.length,
              archived: false,
              createdAt: now,
            })
            data.areas.push(area)
            areas.push(area)
          }
        }
        const time = !r.all_day && r.due?.split("T")[1]?.slice(0, 5)
        const { id } = await this.change(
          data,
          now,
          {
            title: r.title.trim() || "Untitled reminder",
            areaId: area?.id ?? null,
            due: r.due?.slice(0, 10) ?? null,
            notes: [r.notes, time && `Due at ${time}`].filter(Boolean).join("\n"),
            starred: r.flagged || r.priority === "high",
          },
          actor,
        )
        await this.db.run(
          "UPDATE plan_tasks SET reminder_id=?,import_run=? WHERE id=?",
          r.id,
          run,
          id,
        )
        taskIds.push(id)
        lists.add(name)
        const label = area?.name ?? "No area"
        counts.set(label, (counts.get(label) ?? 0) + 1)
      }
      const added = taskIds.length
      if (added)
        await this.db.run(
          "UPDATE plan_reminder_runs SET added=?,areas=? WHERE id=?",
          added,
          JSON.stringify(areas),
          run,
        )
      return {
        added,
        lists: lists.size,
        counts: Object.fromEntries(counts),
        newAreas: areas.map((a) => a.name),
        taskIds,
        runId: added ? run : null,
        undoUntil: added ? expires : null,
      }
    })
  }
  undoReminders(run: string, actor: string) {
    if (!planOwner(actor)) throw new ActionError("Owner required", 403)
    return this.write(async (_data, now) => {
      const row = await this.db.get<{ expires: number; added: number; areas: Area[] }>(
        "SELECT * FROM plan_reminder_runs WHERE id=?",
        run,
      )
      if (!row || now >= row.expires) throw new ActionError("Unknown or expired import", 410)
      // save() clears import_run on any subsequent edit, even at the same
      // timestamp. Also retain tasks used in a dependency or an ask.
      const untouched = await this.db.all<{ id: string }>(
        `SELECT id FROM plan_tasks t WHERE import_run=?
        AND NOT EXISTS (SELECT FROM plan_task_after WHERE predecessor=t.id OR task_id=t.id)
        AND NOT EXISTS (SELECT FROM agent_asks WHERE task_id=t.id)
        AND NOT EXISTS (SELECT FROM chat_asks WHERE task_id=t.id)`,
        run,
      )
      for (const { id } of untouched) {
        await this.db.run("DELETE FROM plan_task_events WHERE task_id=?", id)
        await this.db.run("DELETE FROM plan_tasks WHERE id=?", id)
      }
      for (const a of row.areas)
        await this.db.run(
          `DELETE FROM plan_areas WHERE id=? AND data=?::jsonb
        AND NOT EXISTS (SELECT FROM plan_tasks WHERE area_id=?)
        AND NOT EXISTS (SELECT FROM plan_projects WHERE area_id=?)
        AND NOT EXISTS (SELECT FROM plan_rhythms WHERE area_id=?)`,
          a.id,
          JSON.stringify(a),
          a.id,
          a.id,
          a.id,
        )
      await this.db.run("UPDATE plan_tasks SET import_run=NULL WHERE import_run=?", run)
      await this.db.run("DELETE FROM plan_reminder_runs WHERE id=?", run)
      return { removed: untouched.length, kept: row.added - untouched.length }
    })
  }
  bulk(ids: readonly string[], patch: TaskInput & { keep?: boolean }, actor: string) {
    return this.write(async (data, now) => {
      if (!ids.length) throw new ActionError("Provide at least one task id")
      const visible = new Set(visiblePlan(data, actor).tasks.map((t) => t.id))
      const selected = new Set(ids)
      for (const id of selected)
        if (!visible.has(id)) throw new ActionError(`No matching task: ${id}`, 404)
      const notices = new Map<string, string>()
      for (const id of selected)
        notices.set(id, (await this.change(data, now, { ...patch, id }, actor)).notice)
      return (await this.read(undefined, undefined, actor)).views
        .filter((t) => selected.has(t.id))
        .map((t) => (notices.get(t.id) ? { ...t, said: notices.get(t.id) } : t))
    })
  }
  task(input: TaskInput, actor: string, repo?: string) {
    return this.write(async (data, now) => {
      const { id, notice } = await this.change(data, now, input, actor, repo)
      const updating = input.id !== undefined
      const view = byId((await this.read(undefined, undefined, actor)).views, id)
      const dueText = view.due
        ? `, due ${new Date(view.due).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric", ...(view.due.slice(0, 4) !== localDay(now).slice(0, 4) ? { year: "numeric" } : {}) })}`
        : ""
      // A task with no area is to file, not to route: routing is for an area no bot covers.
      const unplaced = view.carriedBy ? "" : view.areaId ? "To route" : ""
      const handoff =
        view.carriedBy === leadYou
          ? "It’s yours"
          : view.me
            ? `Marked as yours${view.carriedBy ? `. ${view.carriedBy} gets it ready` : unplaced ? `. ${unplaced}` : ""}`
            : view.carriedBy
              ? `${view.carriedBy} has it`
              : unplaced
      return {
        ...view,
        said: `${updating ? `Updated ${view.title} (${view.status.replace("_", " ")}) in` : "Added to"} ${view.areaId ? view.where : "Plan with no area yet"}${dueText}.${handoff ? ` ${handoff}.` : ""}${notice ? ` ${notice}` : ""}`,
      }
    })
  }
  async updates(projectId?: string, actor = "owner") {
    return this.db.tx(async () =>
      (visiblePlan(await this.load(), actor).updates ?? []).filter(
        (u) => !projectId || u.projectId === projectId,
      ),
    )
  }
  private async allUpdates() {
    const rows = await this.db.all<{ data: ProjectUpdate }>(
      `SELECT data FROM plan_updates ORDER BY at DESC,seq DESC`,
    )
    return rows.map((r) => r.data)
  }
  postUpdate(
    id: string,
    input: Partial<Pick<ProjectUpdate, "mark" | "moved" | "next" | "inTheWay">> & { text?: string },
    actor: string,
  ) {
    return this.write(async (data, now) => {
      const project = byId(derive(visiblePlan(data, actor), now).snapshot.projects, id)
      requireLead(actor, project.ledBy)
      const sections = updateSections(input.text ?? "")
      const update: ProjectUpdate = {
        id: newId(),
        projectId: id,
        mark: input.mark ?? project.health.mark,
        moved: (input.moved ?? sections.moved).trim(),
        next: (input.next ?? sections.next).trim(),
        inTheWay: (input.inTheWay ?? sections.inTheWay).trim(),
        by: actor,
        at: now,
      }
      if (!update.moved && !update.next && !update.inTheWay)
        throw new ActionError("Write an update")
      await this.db.run(
        "INSERT INTO plan_updates(id,project_id,data,at) VALUES (?,?,?,?)",
        update.id,
        id,
        JSON.stringify(update),
        now,
      )
      return update
    })
  }
  async listRhythms(area: string | undefined, actor: string) {
    const { snapshot } = await this.read(undefined, undefined, actor)
    const id = area === undefined ? undefined : rhythmArea(snapshot.areas, area)
    return (snapshot.rhythms ?? []).filter((r) => id === undefined || r.areaId === id)
  }
  rhythm(input: RhythmInput, actor: string) {
    return this.write(async (data, now) => {
      const { areas, rhythms = [], hits } = visiblePlan(data, actor)
      const old = input.id === undefined ? undefined : byId(rhythms, input.id)
      const areaId =
        input.area === undefined
          ? (old?.areaId ?? null)
          : input.area === null
            ? null
            : rhythmArea(areas, input.area)
      const area = areas.find((a) => a.id === areaId)
      const owner =
        input.owner === undefined
          ? (old?.owner ?? null)
          : input.owner?.trim().replace(/^@/, "") || null
      const canEdit = (who: string | null, where: string | null) =>
        planOwner(actor) ||
        (actor.startsWith("bot:") &&
          actor !== `bot:${leadYou}` &&
          (actor.slice(4) === who ||
            areas.some((a) => a.id === where && actor.slice(4) === a.lead)))
      if (
        (old && !canEdit(old.owner, old.areaId)) ||
        ((!old || old.areaId !== areaId) && !canEdit(owner, areaId))
      )
        throw new ActionError("You can only manage rhythms you carry or lead.", 403)
      if (area?.private && owner && owner !== leadYou && !area.seenBy.includes(owner))
        throw new ActionError("Add the bot to seenBy before assigning this rhythm.", 403)
      const every = input.every ?? old?.every ?? ""
      const paused = input.paused ?? old?.paused ?? false
      const today = localDay(now)
      const pauses = [...(old?.pauses ?? [])]
      if (paused && !old?.paused) pauses.push({ from: today, until: null })
      if (!paused && old?.paused && pauses.length)
        pauses[pauses.length - 1] = { from: pauses.at(-1)!.from, until: today }
      const saved = await this.put("rhythms", {
        id: old?.id ?? newId(),
        name: required(input.name ?? old?.name ?? ""),
        areaId,
        owner,
        every,
        cadence: parseEvery(every),
        paused,
        pauses,
        archived: input.archived ?? old?.archived ?? false,
        createdAt: old?.createdAt ?? now,
      })
      const view = rhythmView(saved, hits?.get(saved.id) ?? new Set(), today, area?.lead ?? null)
      const said =
        old && saved.archived !== old.archived
          ? saved.archived
            ? `Archived ${view.name}.`
            : `${view.name} is back.`
          : old && paused !== old.paused
            ? paused
              ? `Paused ${view.name}: no misses while it rests.`
              : `${view.name} counts again.`
            : `${old ? "Updated" : "Added"} ${view.name}, ${cadenceWords(view.cadence)}${area ? ` in ${area.name}` : ""}${view.carriedBy && !view.yours ? `. ${view.carriedBy} keeps it` : ""}.`
      return { ...view, said }
    })
  }
  logHit(input: { rhythm: string; day?: string; note?: string; undo?: boolean }, actor: string) {
    return this.db.tx(async () => {
      // Serialize against changes in ownership or visibility. Duplicate hits leave the revision alone.
      await this.db.get("SELECT revision FROM plan_version FOR UPDATE")
      const data = visiblePlan(await this.load(), actor)
      const rows = (data.rhythms ?? []).filter((r) => !r.archived)
      const r = findRhythm(
        rows,
        required(input.rhythm),
        (r) => data.areas.find((a) => a.id === r.areaId)?.name ?? "No area",
      )
      const lead = data.areas.find((a) => a.id === r.areaId)?.lead ?? null
      // A bot logs what it carries, or one of his it can see: his posting rhythm kept by its job.
      // data is already scoped to what the caller can see, and `by` is always the caller.
      const carrier = r.owner ?? (r.areaId === null ? leadYou : lead)
      if (
        !planOwner(actor) &&
        !(actor.startsWith("bot:") && (carrier === leadYou || actor === `bot:${carrier}`))
      )
        throw new ActionError("Log hits only on rhythms you carry or that are his.", 403)
      const now = this.now(),
        today = localDay(now)
      const day = hitDay(input.day ?? today, today)
      if (day > today) throw new ActionError("A hit cannot be in the future.")
      const hit: RhythmHit = {
        rhythmId: r.id,
        day,
        at: now,
        by: actor === "Duet" ? "duet" : planOwner(actor) ? "owner" : actor,
        note: input.note ?? "",
      }
      const result = input.undo
        ? await this.db.run("DELETE FROM plan_rhythm_hits WHERE rhythm_id=? AND day=?", r.id, day)
        : await this.db.run(
            "INSERT INTO plan_rhythm_hits(data) VALUES (?) ON CONFLICT DO NOTHING",
            JSON.stringify(hit),
          )
      const days = data.hits?.get(r.id) ?? new Set<string>()
      if (result.changes) {
        if (input.undo) days.delete(day)
        else days.add(day)
        await this.db.run("UPDATE plan_version SET revision=revision+1")
        this.db.afterCommit(() => this.changed?.(data.revision + 1))
      }
      const rhythm = rhythmView(r, days, today, lead)
      return { rhythm, said: hitWords(rhythm, day, today, input.undo === true) }
    })
  }
  review(actor = "owner") {
    return this.db.tx(async () => weeklyReview(visiblePlan(await this.load(), actor), this.now()))
  }
  markReviewed() {
    return this.write(async (_data, now) => {
      await this.db.run("UPDATE plan_version SET reviewed_at=?", now)
      return { lastReviewedAt: now }
    })
  }
  botDay(bot: string, projectId?: string, actor = "owner") {
    return this.db.tx(async () => {
      const { views, snapshot } = await this.read(undefined, undefined, actor)
      const start = midnight(snapshot.today)
      const events = await this.db.all<{ id: string; status: string; added: boolean }>(
        `SELECT task_id AS id,new_value AS status,old_value='null'::jsonb AS added FROM plan_task_events WHERE field='status' AND at>=? AND actor=?`,
        start,
        `bot:${bot}`,
      )
      const tasks = views.filter((t) => !projectId || t.projectId === projectId)
      const matching = (action: string) =>
        tasks.filter((t) =>
          events.some((e) => e.id === t.id && (action === "added" ? e.added : e.status === action)),
        )
      const asks = await this.db.all<{
        id: string
        question: string
        taskId: string | null
        at: number
      }>(
        `SELECT a.id,a.question,a.task_id AS "taskId",(extract(epoch from a.created_at::timestamptz)*1000)::bigint AS at FROM chat_asks a JOIN chat_bots b ON a.bot_id=b.id WHERE b.name=? AND a.created_at::timestamptz>=?::timestamptz ORDER BY a.created_at`,
        bot,
        new Date(start).toISOString(),
      )
      return {
        bot,
        today: snapshot.today,
        rhythmsDue: dueForBot(snapshot.rhythms, bot),
        added: matching("added"),
        started: matching("in_progress"),
        closed: matching("done"),
        asks: asks.filter((a) => (!projectId && !a.taskId) || tasks.some((t) => t.id === a.taskId)),
      }
    })
  }
  brief(bot: string) {
    return this.db.tx(async () =>
      this.buildBrief(bot, derive(visiblePlan(await this.load(), `bot:${bot}`), this.now()), true),
    )
  }
  // A scheduled nudge must leave the unread changes for my_brief itself.
  pendingBriefs() {
    return this.db.tx(async () => {
      const data = await this.load()
      const { areas, projects } = data
      const active = new Set(areas.filter((a) => !a.archived).map((a) => a.id))
      const leads = new Set([
        ...[
          ...areas.filter((a) => !a.archived),
          ...projects.filter((p) => active.has(p.areaId) && p.state === "active"),
        ].map((a) => a.lead),
        // A bot named on a rhythm wakes for it even where it leads nothing.
        ...(data.rhythms ?? [])
          .filter((r) => !r.archived && (r.areaId === null || active.has(r.areaId)))
          .map((r) => r.owner),
      ])
      const bots: string[] = []
      for (const bot of leads) {
        if (!bot || bot === leadYou) continue
        const b = await this.buildBrief(
          bot,
          derive(visiblePlan(data, `bot:${bot}`), this.now()),
          false,
        )
        if (
          b.unblocked.length ||
          b.slipping.length ||
          b.stale.length ||
          b.updatesDue.length ||
          b.rhythmsDue?.length
        )
          bots.push(bot)
      }
      return bots
    })
  }
  private async buildBrief(
    bot: string,
    { snapshot, views, slips }: ReturnType<typeof derive>,
    consume: boolean,
  ): Promise<Brief> {
    const previous = await this.db.get<{
      seq: number
      marks: Record<string, Mark>
      blocked: string[]
    }>("SELECT seq,marks,blocked FROM plan_briefs WHERE bot=?", bot)
    const areas = snapshot.areas.filter((a) => !a.archived)
    const projects = snapshot.projects.filter(
      (p) => p.state === "active" && areas.some((a) => a.id === p.areaId),
    )
    const led = projects.filter((p) => p.ledBy === bot && p.ledBy !== leadYou)
    const carrying = views.filter(
      (t) =>
        open(t) &&
        t.carriedBy === bot &&
        (!t.areaId || areas.some((a) => a.id === t.areaId)) &&
        (!t.projectId || projects.some((p) => p.id === t.projectId)),
    )
    const freed = await this.db.all<{ task_id: string }>(
      `SELECT task_id FROM plan_task_events WHERE field='unblocked' AND seq>?`,
      previous?.seq ?? 0,
    )
    const ready = new Set([...(previous?.blocked ?? []), ...freed.map((f) => f.task_id)])
    const issues = slips.filter((s) => s.bot === bot)
    // The public list avoids repeating the project's worst task. The lead
    // also tracks the project mark independently of its individual tasks.
    for (const p of led)
      if (p.health.mark !== "on_track" && !issues.some((s) => s.id === p.id)) {
        issues.push({
          kind: "project",
          id: p.id,
          title: projectName(p),
          ...p.health,
          bot,
          where: areas.find((a) => a.id === p.areaId)!.name,
        })
      }
    const slipping = issues.map((s) =>
      rank[s.mark] < rank[previous?.marks[s.id] ?? "on_track"] ? { ...s, new: true } : s,
    )
    if (consume) {
      const marks = Object.fromEntries([
        ...issues.map((s) => [s.id, s.mark]),
        ...led.map((p) => [p.id, p.health.mark]),
      ])
      const blocked = carrying.filter((t) => t.blocks.length).map((t) => t.id)
      await this.db.run(
        `INSERT INTO plan_briefs(bot,at,seq,marks,blocked) VALUES (?,?,(SELECT COALESCE(MAX(seq),0) FROM plan_task_events),?,?) ON CONFLICT(bot) DO UPDATE SET at=excluded.at,seq=excluded.seq,marks=excluded.marks,blocked=excluded.blocked`,
        bot,
        this.now(),
        JSON.stringify(marks),
        JSON.stringify(blocked),
      )
    }
    const week = monday(snapshot.today)
    return {
      bot,
      rhythmsDue: dueForBot(snapshot.rhythms, bot),
      covers: [...areas, ...projects].filter((a) => a.lead === bot).map((a) => a.name),
      carrying,
      unblocked: carrying.filter((t) => !t.blocks.length && ready.has(t.id)),
      blockedOnYou: carrying.filter((t) => t.blocks.some((b) => b.kind === "you")),
      blockedOutside: carrying.filter((t) => t.outside),
      hisToDo: carrying.filter((t) => t.me),
      slipping,
      stale: carrying.filter((t) => t.stale),
      updatesDue:
        snapshot.today < plus(week, 4)
          ? []
          : led
              .filter((p) => !p.latestUpdate || p.latestUpdate.at < midnight(week))
              .map((p) => ({ projectId: p.id, name: projectName(p) })),
    }
  }
  private async put<T extends Area | Project | Milestone | StoredRhythm>(
    table: "areas" | "projects" | "milestones" | "rhythms",
    record: T,
  ) {
    await this.db.run(
      `INSERT INTO plan_${table}(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
      record.id,
      JSON.stringify(record),
    )
    return record
  }
  area(input: Partial<Area>, actor: string) {
    return this.write(async (data, now) => {
      const old =
        input.id === undefined ? undefined : byId(visiblePlan(data, actor).areas, input.id)
      if (!planOwner(actor) && (input.private !== undefined || input.seenBy !== undefined))
        throw new ActionError("Only the owner can change area privacy", 403)
      requireLead(actor, old?.lead)
      const area: Area = {
        id: newId(),
        lead: null,
        private: false,
        seenBy: [],
        aliases: [],
        repos: [],
        position: data.areas.length,
        archived: false,
        createdAt: now,
        ...old,
        ...input,
        name: required(input.name ?? old?.name ?? ""),
      }
      let saved = area
      const notices: string[] = []
      const { lead } = area
      if (area.private && lead && lead !== leadYou && !area.seenBy.includes(lead)) {
        if (!planOwner(actor)) throw new ActionError("Only the owner can change area privacy", 403)
        saved = { ...area, seenBy: [...area.seenBy, lead] }
        notices.push(`Added ${lead} to seenBy so it can see and lead ${area.name}.`)
      }
      await this.put("areas", saved)
      if (old && saved.private && (!old.private || input.seenBy !== undefined)) {
        const lostAccess = (item: Pick<Task, "owner" | "areaId">) =>
          item.areaId === saved.id &&
          item.owner &&
          item.owner !== leadYou &&
          !saved.seenBy.includes(item.owner)
        const tasks = data.tasks.filter(lostAccess)
        const rhythms = (data.rhythms ?? []).filter(lostAccess)
        for (const t of tasks) {
          await this.db.run(
            `UPDATE plan_tasks SET data=jsonb_set(data,'{owner}','null'::jsonb),import_run=NULL WHERE id=?`,
            t.id,
          )
          await this.event(t.id, "owner", t.owner, null, now, actor)
        }
        for (const r of rhythms) await this.put("rhythms", { ...r, owner: null })
        // A project lead that can no longer see the area cannot lead it either.
        const projects = data.projects.filter((p) =>
          lostAccess({ areaId: p.areaId, owner: p.lead }),
        )
        for (const p of projects) await this.put("projects", { ...p, lead: null })
        const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
        notices.push(
          `Cleared named owners on ${count(tasks.length, "task")} and ${count(rhythms.length, "rhythm")}${projects.length ? `, and the lead on ${count(projects.length, "project")}` : ""}.`,
        )
      }
      return notices.length ? { ...saved, said: notices.join(" ") } : saved
    })
  }
  project(input: Partial<Project>, actor: string) {
    return this.write(async (data, now) => {
      data = visiblePlan(data, actor)
      const old = input.id === undefined ? undefined : byId(data.projects, input.id)
      const query = input.areaId ?? old?.areaId
      if (!query?.trim()) throw new ActionError("Name an area or give its id")
      const { areaId } = locate({ areas: data.areas, projects: [] }, query)
      const area = byId(data.areas, areaId ?? "")
      if (old && old.areaId !== area.id) throw new ActionError("A project stays in its area")
      requireLead(actor, old?.lead ?? area.lead)
      const lead = input.lead === undefined ? old?.lead : input.lead
      if (area.private && lead && lead !== leadYou && !area.seenBy.includes(lead))
        throw new ActionError(
          `Add ${lead} to seenBy on ${area.name} before making it project lead.`,
          403,
        )
      const state = input.state ?? old?.state ?? "active",
        target = input.target === undefined ? old?.target : input.target
      return this.put("projects", {
        id: newId(),
        lead: null,
        client: null,
        repos: [],
        note: "",
        createdAt: now,
        ...old,
        ...input,
        areaId: area.id,
        state,
        target: target == null ? null : dateOf(target, localDay(now)),
        closedAt: state === "active" ? null : (old?.closedAt ?? now),
        name: required(input.name ?? old?.name ?? ""),
      })
    })
  }
  milestone({ remove, ...input }: Partial<Milestone> & { remove?: boolean }, actor: string) {
    return this.write(async (data, now) => {
      data = visiblePlan(data, actor)
      const old = input.id === undefined ? undefined : byId(data.milestones, input.id)
      const query = input.projectId ?? old?.projectId
      if (!query?.trim()) throw new ActionError("Name a project or give its id")
      const { projectId } = locate(data, query)
      if (!projectId) throw new ActionError(`Name a project within ${query}`)
      const project = byId(data.projects, projectId)
      if (old && old.projectId !== project.id)
        throw new ActionError("A milestone stays in its project")
      requireLead(actor, project.lead ?? byId(data.areas, project.areaId).lead)
      if (remove && old) {
        if (data.tasks.some((t) => t.milestoneId === old.id))
          throw new ActionError("Only an empty milestone can be removed")
        await this.db.run("DELETE FROM plan_milestones WHERE id=?", old.id)
        return { removed: old.id }
      }
      const due = input.due === undefined ? old?.due : input.due
      return this.put("milestones", {
        id: newId(),
        position: data.milestones.length,
        ...old,
        ...input,
        projectId: project.id,
        due: due == null ? null : dateOf(due, localDay(now)),
        name: required(input.name ?? old?.name ?? ""),
      })
    })
  }
}
