// Plan's requests: the snapshot every lens is cut from, what Now draws, a
// task with its history, and the writes. The fleet stream carries
// `planRevision`; a change of it reads the snapshot again (planRevisions).
//
// A dev server whose lasso has no /api/plan yet (404) answers from the
// design's sample business instead, kept in this page's memory, so the
// screens can be seen and tried. A built lasso never does.
import {
  leadYou,
  type Mark,
  NeedsMe,
  PlanSnapshot,
  ProjectUpdate,
  Review,
  RhythmView,
  TaskStatus,
  TaskView,
  type PlanSnapshot as Snapshot,
} from "@lasso/protocol"
import { Effect, Queue, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { parseCapture, placeOf } from "./capture.ts"
import {
  type BotDay,
  countsOf,
  fixtureBotDay,
  fixtureNeedsMe,
  fixturePlan,
  fixtureReview,
  fixtureUpdates,
} from "./fixtures.ts"
import { addDays } from "./days.ts"
import { cadenceDayOf, cadenceWord, hitWords, mondayOf, parseEvery, withHitOn } from "./rhythms.ts"

export type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly status: number; readonly reason: string }

const decodePlan = Schema.decodeUnknownSync(PlanSnapshot)
const decodeNeedsMe = Schema.decodeUnknownSync(NeedsMe)
const decodeTask = Schema.decodeUnknownSync(TaskView)

const decoded = async <A>(
  answer: ReturnType<typeof request>,
  read: (body: unknown) => A,
): Promise<Reply<A>> => {
  const got = await answer
  if (!got.ok) return { ok: false, status: got.status, reason: got.reason }
  try {
    return { ok: true, value: read(got.body) }
  } catch {
    return { ok: false, status: 0, reason: "lasso answered with something this page cannot read" }
  }
}

/** The sample business, while this dev page's lasso has no Plan. */
let sample: Snapshot | null = null
const sampleOn = (status: number) =>
  (import.meta.env.DEV || import.meta.env.MODE === "demo") && status === 404

export const getPlan = async (): Promise<Reply<Snapshot>> => {
  const got = await decoded(request("GET", "/api/plan"), decodePlan)
  if (!got.ok && sampleOn(got.status)) {
    sample ??= fixturePlan()
    return { ok: true, value: sample }
  }
  return got
}

export const getNeedsMe = async (): Promise<Reply<NeedsMe>> => {
  const got = await decoded(request("GET", "/api/plan/needs-me"), decodeNeedsMe)
  if (!got.ok && sampleOn(got.status))
    return { ok: true, value: fixtureNeedsMe(sample ?? undefined) }
  return got
}

/** One change to a task's history: when, who, and what, in words. */
export interface HistoryLine {
  readonly at: number
  readonly by: string
  readonly text: string
}

const historyOf = (body: unknown): ReadonlyArray<HistoryLine> => {
  const raw = (body as { readonly history?: unknown } | null)?.history
  if (!Array.isArray(raw)) return []
  return raw.flatMap((one: unknown) => {
    if (one === null || typeof one !== "object") return []
    const entry = one as Record<string, unknown>
    const at = typeof entry.at === "number" ? entry.at : Date.parse(String(entry.at ?? ""))
    const text = [entry.what, entry.text, entry.change, entry.said].find(
      (value): value is string => typeof value === "string" && value !== "",
    )
    if (!Number.isFinite(at) || text === undefined) return []
    return [{ at, by: typeof entry.by === "string" ? entry.by : "", text }]
  })
}

/** A task, as the server works it out now, and what has happened to it. */
export const getTask = async (
  id: string,
): Promise<Reply<{ readonly task: TaskView; readonly history: ReadonlyArray<HistoryLine> }>> => {
  const got = await decoded(request("GET", `/api/plan/tasks/${encodeURIComponent(id)}`), (body) => {
    const task = (body as { readonly task?: unknown } | null)?.task ?? body
    return { task: decodeTask(task), history: historyOf(body) }
  })
  if (!got.ok && sampleOn(got.status) && sample !== null) {
    const task = sample.tasks.find((one) => one.id === id)
    if (task) return { ok: true, value: { task, history: [] } }
  }
  return got
}

/** What a task's sheet, a row or a card can change. */
export const TaskChange = Schema.Struct({
  status: Schema.optionalKey(TaskStatus),
  title: Schema.optionalKey(Schema.String),
  due: Schema.optionalKey(Schema.NullOr(Schema.String)),
  starred: Schema.optionalKey(Schema.Boolean),
  me: Schema.optionalKey(Schema.Boolean),
  owner: Schema.optionalKey(Schema.NullOr(Schema.String)),
  repeat: Schema.optionalKey(Schema.NullOr(Schema.String)),
  notes: Schema.optionalKey(Schema.String),
  areaId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  projectId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  milestoneId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  outside: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ who: Schema.String, nudgeOn: Schema.NullOr(Schema.String) })),
  ),
  after: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The agent working it, by address, once one is started on it. */
  agent: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type TaskChange = typeof TaskChange.Type

/** The server's word on a write: the sentence it says back. */
export interface Said {
  readonly said: string
  /** The task written, when the answer names it. */
  readonly taskId?: string
}

/** The answer's words and the task it names: add_task and update_task answer with the TaskView itself, flat (`{ ...view, said }`); `{ task, said }` is read too. */
export const saidOf = (body: unknown): Said => {
  const answer = body as {
    readonly said?: unknown
    readonly id?: unknown
    readonly task?: { readonly id?: unknown }
  } | null
  const said = answer?.said
  const id = answer?.task?.id ?? answer?.id
  return {
    said: typeof said === "string" ? said : "",
    ...(typeof id === "string" ? { taskId: id } : {}),
  }
}

export const updateTask = async (id: string, change: TaskChange): Promise<Reply<Said>> => {
  const got = await decoded(
    request("PATCH", `/api/plan/tasks/${encodeURIComponent(id)}`, change),
    saidOf,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null) return changeSample(id, change)
  return got
}

/**
 * The page shows the design's sample Plan: its lasso has no Plan, so
 * nothing about these tasks may leave the page (a message to Duet, a bot or
 * an agent would reach real ones about made-up tasks).
 */
export const showingSample = (): boolean => sample !== null

/**
 * A message to Stephan's Duet coordinator (send_to_duet), from lasso. On the
 * sample Plan it goes nowhere and says so.
 */
export const sendToDuet = async (message: string): Promise<Reply<Said>> => {
  if (showingSample())
    return { ok: true, value: { said: "Sample Plan: nothing was sent to Duet." } }
  const got = await decoded(request("POST", "/api/duet/send", { message, from: "lasso" }), () => ({
    said: "Sent to Duet.",
  }))
  return got
}

/** A new task: the capture line, and the place it was typed on unless the line names one. */
export interface NewTask {
  readonly text: string
  readonly areaId?: string | null
  readonly projectId?: string | null
  readonly milestoneId?: string | null
  readonly status?: TaskStatus
}

export const addTask = async (task: NewTask): Promise<Reply<Said>> => {
  const got = await decoded(request("POST", "/api/plan/tasks", task), saidOf)
  if (!got.ok && sampleOn(got.status) && sample !== null) return addSample(task)
  return got
}

/** What an area's settings change: its lead ("you" for his own), private, the bots that see it. */
export const AreaChange = Schema.Struct({
  lead: Schema.optionalKey(Schema.NullOr(Schema.String)),
  private: Schema.optionalKey(Schema.Boolean),
  seenBy: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type AreaChange = typeof AreaChange.Type

export const updateArea = async (id: string, change: AreaChange): Promise<Reply<Said>> => {
  const got = await decoded(
    request("PATCH", `/api/plan/areas/${encodeURIComponent(id)}`, change),
    saidOf,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null) return changeSampleArea(id, change)
  return got
}

// Pace, updates, the weekly review and a bot's day (P3–4).

const decodeUpdates = Schema.decodeUnknownSync(Schema.Array(ProjectUpdate))
const decodeReview = Schema.decodeUnknownSync(Review)

/** Updates written in the sample, past what the fixtures carry. */
let sampleUpdates: ReadonlyArray<ProjectUpdate> = fixtureUpdates

/** A project's written updates, latest first. */
export const getUpdates = async (
  projectId: string,
): Promise<Reply<ReadonlyArray<ProjectUpdate>>> => {
  const got = await decoded(
    request("GET", `/api/plan/projects/${encodeURIComponent(projectId)}/updates`),
    (body) =>
      decodeUpdates(
        Array.isArray(body) ? body : ((body as { updates?: unknown })?.updates ?? body),
      ),
  )
  if (!got.ok && sampleOn(got.status))
    return { ok: true, value: sampleUpdates.filter((one) => one.projectId === projectId) }
  return got
}

/** A new update: the mark, then what moved, what is next, what is in the way. */
export interface NewUpdate {
  readonly mark?: Mark
  readonly moved: string
  readonly next: string
  readonly inTheWay: string
}

export const postUpdate = async (projectId: string, update: NewUpdate): Promise<Reply<Said>> => {
  const got = await decoded(
    request("POST", `/api/plan/projects/${encodeURIComponent(projectId)}/updates`, update),
    saidOf,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null) {
    const project = sample.projects.find((one) => one.id === projectId)
    if (!project) return { ok: false, status: 404, reason: "No such project" }
    const written: ProjectUpdate = {
      id: `u-new-${Date.now()}`,
      projectId,
      mark: update.mark ?? project.health.mark,
      moved: update.moved,
      next: update.next,
      inTheWay: update.inTheWay,
      by: "owner",
      at: Date.now(),
    }
    sampleUpdates = [written, ...sampleUpdates]
    sample = {
      ...sample,
      revision: sample.revision + 1,
      projects: sample.projects.map((one) =>
        one.id === projectId ? { ...one, latestUpdate: written } : one,
      ),
    }
    sampleChanged()
    return { ok: true, value: { said: `Posted the update on ${project.name}.` } }
  }
  return got
}

export const getReview = async (): Promise<Reply<Review>> => {
  const got = await decoded(request("GET", "/api/plan/review"), decodeReview)
  if (!got.ok && sampleOn(got.status)) {
    sample ??= fixturePlan()
    return { ok: true, value: fixtureReview(sample) }
  }
  return got
}

export const markReviewed = async (): Promise<Reply<{ readonly lastReviewedAt: number }>> => {
  const got = await decoded(request("POST", "/api/plan/review"), (body) => {
    const at = (body as { lastReviewedAt?: unknown } | null)?.lastReviewedAt
    return { lastReviewedAt: typeof at === "number" ? at : Date.now() }
  })
  if (!got.ok && sampleOn(got.status) && sample !== null) {
    const now = Date.now()
    sample = { ...sample, revision: sample.revision + 1, lastReviewedAt: now }
    sampleChanged()
    return { ok: true, value: { lastReviewedAt: now } }
  }
  return got
}

/** One change to several tasks: cancel them, keep them 30 days more, give them a day. */
export const updateTasks = async (
  ids: ReadonlyArray<string>,
  change: TaskChange & { readonly keep?: boolean },
): Promise<Reply<Said>> => {
  const got = await decoded(request("PATCH", "/api/plan/tasks", { ids, ...change }), (body) => ({
    said: Array.isArray(body)
      ? `Changed ${body.length} ${body.length === 1 ? "task" : "tasks"}.`
      : saidOf(body).said,
  }))
  if (!got.ok && sampleOn(got.status) && sample !== null) {
    const { keep, ...rest } = change
    const now = Date.now()
    for (const id of ids) changeSample(id, rest)
    if (keep === true && sample !== null)
      sample = {
        ...sample,
        tasks: sample.tasks.map((one) =>
          ids.includes(one.id) ? { ...one, keptAt: now, touchedAt: now, stale: false } : one,
        ),
      }
    return {
      ok: true,
      value: { said: `Changed ${ids.length} ${ids.length === 1 ? "task" : "tasks"}.` },
    }
  }
  return got
}

const decodeBotDay = (body: unknown): BotDay => {
  const raw = body as Record<string, unknown>
  const tasks = (key: string) =>
    Array.isArray(raw?.[key])
      ? (raw[key] as Array<unknown>).flatMap((one) => {
          try {
            return [decodeTask(one)]
          } catch {
            return []
          }
        })
      : []
  const asks = Array.isArray(raw?.asks)
    ? (raw.asks as Array<Record<string, unknown>>).flatMap((one) =>
        typeof one?.id === "string"
          ? [
              {
                id: one.id,
                question: typeof one.question === "string" ? one.question : "",
                taskId: typeof one.taskId === "string" ? one.taskId : null,
                at: typeof one.at === "number" ? one.at : Number(one.at ?? 0),
              },
            ]
          : [],
      )
    : []
  return {
    bot: typeof raw?.bot === "string" ? raw.bot : "",
    today: typeof raw?.today === "string" ? raw.today : "",
    added: tasks("added"),
    started: tasks("started"),
    closed: tasks("closed"),
    asks,
  }
}

/** What a bot closed, started and added today, and the asks it opened. */
export const getBotDay = async (bot: string, projectId: string | null): Promise<Reply<BotDay>> => {
  const query = projectId === null ? "" : `?projectId=${encodeURIComponent(projectId)}`
  const got = await decoded(
    request("GET", `/api/plan/bots/${encodeURIComponent(bot)}/today${query}`),
    decodeBotDay,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null)
    return { ok: true, value: fixtureBotDay(sample, bot, projectId) }
  return got
}

// Rhythms: rates to keep, not tasks (docs/design/plan-rhythms.md).

const decodeRhythm = Schema.decodeUnknownSync(RhythmView)

/** A new rhythm: its name, how often ("daily", "3/week", "every fri", "mon wed fri"), where, whose. */
export interface NewRhythm {
  readonly name: string
  readonly every: string
  readonly area?: string | null
  readonly owner?: string | null
}

/** What a rhythm's row menu and its edit change. */
export const RhythmChange = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  every: Schema.optionalKey(Schema.String),
  area: Schema.optionalKey(Schema.NullOr(Schema.String)),
  owner: Schema.optionalKey(Schema.NullOr(Schema.String)),
  paused: Schema.optionalKey(Schema.Boolean),
  archived: Schema.optionalKey(Schema.Boolean),
})
export type RhythmChange = typeof RhythmChange.Type

export const addRhythm = async (rhythm: NewRhythm): Promise<Reply<Said>> => {
  const got = await decoded(request("POST", "/api/plan/rhythms", rhythm), saidOf)
  if (!got.ok && sampleOn(got.status) && sample !== null) return addSampleRhythm(rhythm)
  return got
}

export const updateRhythm = async (id: string, change: RhythmChange): Promise<Reply<Said>> => {
  const got = await decoded(
    request("PATCH", `/api/plan/rhythms/${encodeURIComponent(id)}`, change),
    saidOf,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null) return changeSampleRhythm(id, change)
  return got
}

/** A hit logged today (or on `day`), or taken back with `undo`: the rhythm after, and its words. */
export const logHit = async (
  id: string,
  hit: { readonly day?: string; readonly note?: string; readonly undo?: boolean },
): Promise<Reply<{ readonly rhythm: RhythmView | null; readonly said: string }>> => {
  const got = await decoded(
    request("POST", `/api/plan/rhythms/${encodeURIComponent(id)}/hits`, hit),
    (body) => {
      const raw = (body as { readonly rhythm?: unknown } | null)?.rhythm ?? body
      let rhythm: RhythmView | null = null
      try {
        rhythm = decodeRhythm(raw)
      } catch {
        rhythm = null
      }
      const said = saidOf(body).said
      return {
        rhythm,
        said: said !== "" ? said : rhythm === null ? "" : hitWords(rhythm, hit.undo === true),
      }
    },
  )
  if (!got.ok && sampleOn(got.status) && sample !== null)
    return logSampleHit(id, hit.undo === true, hit.day)
  return got
}

// The sample business takes the simple writes, so the dev screens can be tried.

const logSampleHit = (
  id: string,
  undo: boolean,
  day?: string,
): Reply<{ readonly rhythm: RhythmView; readonly said: string }> => {
  const plan = sample!
  const rhythm = plan.rhythms?.find((one) => one.id === id)
  if (!rhythm) return { ok: false, status: 404, reason: "No such rhythm" }
  if (day !== undefined && day > plan.today)
    return { ok: false, status: 400, reason: "A hit cannot be in the future." }
  const after = withHitOn(rhythm, day ?? plan.today, plan.today, !undo)
  sample = {
    ...plan,
    revision: plan.revision + 1,
    rhythms: (plan.rhythms ?? []).map((one) => (one.id === id ? after : one)),
  }
  sampleChanged()
  return { ok: true, value: { rhythm: after, said: hitWords(after, undo) } }
}

/** Who carries a rhythm: the bot named on it, else its area's lead, as tasks route. */
const carriedOf = (plan: Snapshot, areaId: string | null, owner: string | null) => {
  // With no area there is no lead to route to: it is his, as the server says.
  const carriedBy =
    owner ??
    (areaId === null ? leadYou : (plan.areas.find((one) => one.id === areaId)?.lead ?? null))
  return { carriedBy, yours: carriedBy === leadYou }
}

const everyProblem = "Say how often: daily, 3/week, every Fri, or Mon Wed Fri."

const addSampleRhythm = (input: NewRhythm): Reply<Said> => {
  const plan = sample!
  const name = input.name.trim()
  if (name === "") return { ok: false, status: 400, reason: "A rhythm needs a name." }
  const cadence = parseEvery(input.every)
  if (cadence === null) return { ok: false, status: 400, reason: everyProblem }
  const areaId = input.area ?? null
  const owner = input.owner ?? null
  const now = Date.now()
  const today = plan.today
  const monday = mondayOf(today)
  const due = (day: string) => cadence.kind !== "days" || cadence.days.includes(cadenceDayOf(day))
  const rhythm: RhythmView = {
    id: `r-new-${now}`,
    name,
    areaId,
    cadence,
    every: cadenceWord(cadence),
    owner,
    paused: false,
    archived: false,
    createdAt: now,
    ...carriedOf(plan, areaId, owner),
    health: { mark: "on_track", reason: "new" },
    streak: 0,
    dueToday: due(today),
    doneToday: false,
    week: {
      hits: 0,
      wants:
        cadence.kind === "weekly"
          ? cadence.times
          : Array.from({ length: 7 }, (_, n) => addDays(monday, n)).filter(due).length,
      daysLeft: 7 - cadenceDayOf(today),
    },
    // Before it began, no day counts.
    days:
      cadence.kind === "weekly"
        ? []
        : Array.from({ length: 14 }, (_, n) => {
            const day = addDays(today, n - 13)
            return { day, state: day === today && due(day) ? ("open" as const) : ("off" as const) }
          }),
    weeks:
      cadence.kind === "weekly"
        ? Array.from({ length: 4 }, (_, n) => ({
            week: addDays(monday, (n - 3) * 7),
            hits: 0,
            wants: n === 3 ? cadence.times : 0,
          }))
        : [],
  }
  sample = { ...plan, revision: plan.revision + 1, rhythms: [...(plan.rhythms ?? []), rhythm] }
  sampleChanged()
  const area = plan.areas.find((one) => one.id === areaId)
  const keeper = rhythm.yours || rhythm.carriedBy === null ? "" : `. ${rhythm.carriedBy} keeps it`
  return {
    ok: true,
    value: { said: `Added ${name}, ${rhythm.every}${area ? `, to ${area.name}` : ""}${keeper}.` },
  }
}

const changeSampleRhythm = (id: string, change: RhythmChange): Reply<Said> => {
  const plan = sample!
  const rhythm = plan.rhythms?.find((one) => one.id === id)
  if (!rhythm) return { ok: false, status: 404, reason: "No such rhythm" }
  const cadence = change.every === undefined ? rhythm.cadence : parseEvery(change.every)
  if (cadence === null) return { ok: false, status: 400, reason: everyProblem }
  const areaId = change.area === undefined ? rhythm.areaId : change.area
  const owner = change.owner === undefined ? rhythm.owner : change.owner
  const name = change.name?.trim() || rhythm.name
  const after: RhythmView = {
    ...rhythm,
    name,
    areaId,
    owner,
    cadence,
    every: cadenceWord(cadence),
    paused: change.paused ?? rhythm.paused,
    archived: change.archived ?? rhythm.archived,
    ...carriedOf(plan, areaId, owner),
  }
  sample = {
    ...plan,
    revision: plan.revision + 1,
    rhythms: (plan.rhythms ?? []).map((one) => (one.id === id ? after : one)),
  }
  sampleChanged()
  const said =
    change.archived === true
      ? `Archived ${name}.`
      : change.paused === true
        ? `Paused ${name}: no misses while it rests.`
        : change.paused === false
          ? `${name} counts again.`
          : `Changed ${name}.`
  return { ok: true, value: { said } }
}

const touched = (task: TaskView, change: TaskChange): TaskView => {
  const status = change.status ?? task.status
  const open = status === "todo" || status === "in_progress"
  return {
    ...task,
    ...Object.fromEntries(
      Object.entries(change).filter(([key]) => key !== "outside" && key !== "after"),
    ),
    status,
    closedAt: open ? null : (task.closedAt ?? Date.now()),
    touchedAt: Date.now(),
    blocks: open ? task.blocks : [],
  }
}

/** Who carries a task after its place or its area's lead changed, as the server works it out. */
const rerouted = (plan: Snapshot, task: TaskView): TaskView => {
  const area = plan.areas.find((one) => one.id === task.areaId)
  const project = plan.projects.find((one) => one.id === task.projectId)
  const carriedBy = task.owner ?? project?.lead ?? area?.lead ?? null
  return {
    ...task,
    carriedBy,
    carriedHow: task.owner ? "named" : project?.lead ? "project" : area?.lead ? "area" : null,
    yours: task.me || carriedBy === leadYou,
    where: [area?.name ?? "No area", project?.name].filter(Boolean).join(" › "),
  }
}

const changeSample = (id: string, change: TaskChange): Reply<Said> => {
  const plan = sample!
  const task = plan.tasks.find((one) => one.id === id)
  if (!task) return { ok: false, status: 404, reason: "No such task" }
  const tasks = plan.tasks.map((one) =>
    one.id === id ? rerouted(plan, touched(one, change)) : one,
  )
  sample = { ...plan, revision: plan.revision + 1, tasks, totals: countsOf(tasks) }
  sampleChanged()
  const moved = tasks.find((one) => one.id === id)!
  if (change.areaId !== undefined && change.areaId !== task.areaId) {
    const from = plan.areas.find((one) => one.id === task.areaId)
    const to = plan.areas.find((one) => one.id === change.areaId)
    const shown =
      from?.private === true && to?.private !== true
        ? moved.carriedBy !== null && moved.carriedBy !== leadYou
          ? ` ${moved.carriedBy} will see this.`
          : " Your bots will see this."
        : ""
    return { ok: true, value: { said: `Moved ${task.title} to ${to?.name ?? "No area"}.${shown}` } }
  }
  return { ok: true, value: { said: `Changed ${task.title}.` } }
}

const changeSampleArea = (id: string, change: AreaChange): Reply<Said> => {
  const plan = sample!
  const area = plan.areas.find((one) => one.id === id)
  if (!area) return { ok: false, status: 404, reason: "No such area" }
  const areas = plan.areas.map((one) => (one.id === id ? { ...one, ...change } : one))
  const next = { ...plan, areas }
  const tasks = plan.tasks.map((one) => (one.areaId === id ? rerouted(next, one) : one))
  sample = { ...next, revision: plan.revision + 1, tasks, totals: countsOf(tasks) }
  sampleChanged()
  const said =
    change.lead !== undefined
      ? change.lead === leadYou
        ? `${area.name} is yours: no bot carries it.`
        : change.lead === null
          ? `No bot covers ${area.name}: its tasks are to route.`
          : `${change.lead} leads ${area.name}.`
      : change.private !== undefined
        ? change.private
          ? `${area.name} is private: no bot sees it.`
          : `${area.name} is open to your bots.`
        : `Changed who sees ${area.name}.`
  return { ok: true, value: { said } }
}

const addSample = (input: NewTask): Reply<Said> => {
  const plan = sample!
  const captured = parseCapture(input.text, plan.today)
  if (captured.title === "") return { ok: false, status: 400, reason: "A task needs a title" }
  const place = placeOf(plan, captured.where, {
    areaId: input.areaId ?? null,
    projectId: input.projectId ?? null,
  })
  if (place.ambiguous) return { ok: false, status: 400, reason: `Which one? ${captured.where}` }
  const bot = captured.owner ?? place.project?.ledBy ?? place.area?.lead ?? null
  const now = Date.now()
  const task: TaskView = {
    id: `t-new-${now}`,
    title: captured.title,
    notes: "",
    areaId: place.area?.id ?? null,
    projectId: place.project?.id ?? null,
    milestoneId: input.milestoneId ?? null,
    status: input.status ?? "todo",
    due: captured.due,
    starred: captured.starred,
    me: captured.me,
    owner: captured.owner,
    repeat: null,
    outside: null,
    after: [],
    agent: null,
    createdBy: "owner",
    createdAt: now,
    touchedAt: now,
    keptAt: null,
    closedAt: null,
    carriedBy: bot,
    yours: captured.me || bot === leadYou,
    carriedHow: captured.owner ? "named" : place.project?.lead ? "project" : bot ? "area" : null,
    blocks: [],
    blocking: [],
    overdue: false,
    stale: false,
    where: [place.area?.name ?? "No area", place.project?.name].filter(Boolean).join(" › "),
  }
  const tasks = [...plan.tasks, task]
  sample = { ...plan, revision: plan.revision + 1, tasks, totals: countsOf(tasks) }
  sampleChanged()
  return {
    ok: true,
    value: {
      said:
        task.areaId === null
          ? "Added, with no area yet."
          : `Added to ${task.where}${bot === leadYou ? ". It is yours." : bot ? `. ${bot} has it.` : ", to route."}`,
      taskId: task.id,
    },
  }
}

// The revision the fleet stream last carried, and every page that listens for it.

const listeners = new Set<(revision: number) => void>()
let lastRevision: number | null = null

/** Called by the fleet stream with each frame's raw `planRevision`. */
export const notePlanRevision = (raw: unknown): void => {
  if (typeof raw !== "number" || raw === lastRevision) return
  lastRevision = raw
  for (const listener of listeners) listener(raw)
}

/** A write to the sample business: its revision moves, as the server's would. */
const sampleChanged = () => {
  if (sample !== null) for (const listener of listeners) listener(sample.revision)
}

/** Each new plan revision the fleet stream carries, for as long as it is read. */
export const planRevisions: Stream.Stream<number> = Stream.callback<number>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (revision: number) => Queue.offerUnsafe(changes, revision)
        listeners.add(listener)
        return listener
      }),
      (listener) => Effect.sync(() => listeners.delete(listener)),
    )
  }),
)
