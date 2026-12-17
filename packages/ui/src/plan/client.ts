// Plan's requests: the snapshot every lens is cut from, what Now draws, a
// task with its history, and the writes. The fleet stream carries
// `planRevision`; a change of it reads the snapshot again (planRevisions).
//
// A dev server whose lasso has no /api/plan yet (404) answers from the
// design's sample business instead, kept in this page's memory, so the
// screens can be seen and tried. A built lasso never does.
import {
  NeedsMe,
  PlanSnapshot,
  TaskStatus,
  TaskView,
  type PlanSnapshot as Snapshot,
} from "@lasso/protocol"
import { Effect, Queue, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { parseCapture, placeOf } from "./capture.ts"
import { countsOf, fixtureNeedsMe, fixturePlan } from "./fixtures.ts"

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
const sampleOn = (status: number) => import.meta.env.DEV && status === 404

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
})
export type TaskChange = typeof TaskChange.Type

/** The server's word on a write: the sentence it says back. */
export interface Said {
  readonly said: string
}

const saidOf = (body: unknown): Said => {
  const said = (body as { readonly said?: unknown } | null)?.said
  return { said: typeof said === "string" ? said : "" }
}

export const updateTask = async (id: string, change: TaskChange): Promise<Reply<Said>> => {
  const got = await decoded(
    request("PATCH", `/api/plan/tasks/${encodeURIComponent(id)}`, change),
    saidOf,
  )
  if (!got.ok && sampleOn(got.status) && sample !== null) return changeSample(id, change)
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

// The sample business takes the simple writes, so the dev screens can be tried.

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

const changeSample = (id: string, change: TaskChange): Reply<Said> => {
  const plan = sample!
  const task = plan.tasks.find((one) => one.id === id)
  if (!task) return { ok: false, status: 404, reason: "No such task" }
  const tasks = plan.tasks.map((one) => (one.id === id ? touched(one, change) : one))
  sample = { ...plan, revision: plan.revision + 1, tasks, totals: countsOf(tasks) }
  sampleChanged()
  return { ok: true, value: { said: `Changed ${task.title}.` } }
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
      said: `Added to ${task.where}${bot ? `. ${bot} has it.` : ", to route."}`,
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
