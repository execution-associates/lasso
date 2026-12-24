// Plan's and the Library's data, written out whole, so Duet (or anything else)
// can take in what they hold. Nothing here changes or marks a row: the export
// only reads, and a second export is the same as the first (but for its time).
//
// The folder it writes:
//   manifest.json      when, throne's version, counts by kind, each file's sha256
//   areas.json, projects.json, milestones.json, rhythms.json (each with its hits)
//   tasks.jsonl        one task a line: its throne id (`throneId`), what Plan keeps
//                      for it, what it waits on (`after`), and its history
//   updates.jsonl      project updates
//   docs.json          each doc's throne id, title, who made it, when, and its files
//   docs/<id>.md       a doc's text as Markdown
//   docs/<id>.history/<n>.md   each saved version, oldest first
//
// Every row carries its throne id, so whoever imports it (Duet) can skip what
// it already holds and import only what is missing.
import type { Db } from "@throne/chat-server/pg"
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { action, type ThroneAction } from "./actions.ts"
import { throneVersion } from "./version.ts"

export interface ExportCounts {
  readonly areas: number
  readonly projects: number
  readonly milestones: number
  readonly tasks: number
  readonly taskEvents: number
  readonly updates: number
  readonly rhythms: number
  readonly rhythmHits: number
  readonly docs: number
  readonly docVersions: number
}

export interface ExportManifest {
  readonly exportedAt: string
  readonly throne: string
  readonly counts: ExportCounts
  /** Each file's path in the folder and its sha256. */
  readonly files: Record<string, string>
}

type Row = { readonly id: string; readonly data: Record<string, unknown> }

const groupBy = <A>(rows: ReadonlyArray<A>, key: (row: A) => string): Map<string, Array<A>> => {
  const groups = new Map<string, Array<A>>()
  for (const row of rows) {
    const k = key(row)
    const group = groups.get(k)
    if (group) group.push(row)
    else groups.set(k, [row])
  }
  return groups
}

/** A doc id as a file name: throne's ids are already safe, but nothing outside the folder. */
const fileId = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "_")

/** Writes the export into `dir` (made if missing) and answers its manifest. */
export async function exportPlanDocs(
  db: Db,
  dir: string,
  now: () => number = Date.now,
): Promise<ExportManifest> {
  mkdirSync(join(dir, "docs"), { recursive: true })
  const files: Record<string, string> = {}
  const write = (path: string, text: string) => {
    const full = join(dir, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, text)
    files[path] = createHash("sha256").update(text).digest("hex")
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
  const lines = (values: ReadonlyArray<unknown>) =>
    values.map((one) => `${JSON.stringify(one)}\n`).join("")
  const withId = (rows: ReadonlyArray<Row>) =>
    rows.map((row) => ({ ...row.data, throneId: row.id }))

  const areas = await db.all<Row>("SELECT id, data FROM plan_areas ORDER BY id")
  const projects = await db.all<Row>("SELECT id, data FROM plan_projects ORDER BY id")
  const milestones = await db.all<Row>("SELECT id, data FROM plan_milestones ORDER BY id")
  write("areas.json", json(withId(areas)))
  write("projects.json", json(withId(projects)))
  write("milestones.json", json(withId(milestones)))

  const tasks = await db.all<Row & { series: string; reminder_id: string | null }>(
    "SELECT id, data, series, reminder_id FROM plan_tasks ORDER BY id",
  )
  const after = await db.all<{ task_id: string; predecessor: string }>(
    "SELECT task_id, predecessor FROM plan_task_after ORDER BY task_id, predecessor",
  )
  const events = await db.all<{
    task_id: string
    seq: number
    field: string
    old_value: unknown
    new_value: unknown
    at: number
    actor: string
  }>(
    "SELECT task_id, seq, field, old_value, new_value, at, actor FROM plan_task_events ORDER BY task_id, seq",
  )
  const afterOf = groupBy(after, (one) => one.task_id)
  const eventsOf = groupBy(events, (one) => one.task_id)
  write(
    "tasks.jsonl",
    lines(
      tasks.map((task) => ({
        ...task.data,
        throneId: task.id,
        series: task.series,
        ...(task.reminder_id === null ? {} : { reminderId: task.reminder_id }),
        after: (afterOf.get(task.id) ?? []).map((one) => one.predecessor),
        history: (eventsOf.get(task.id) ?? []).map((one) => ({
          field: one.field,
          from: one.old_value,
          to: one.new_value,
          at: new Date(Number(one.at)).toISOString(),
          by: one.actor,
        })),
      })),
    ),
  )

  const updates = await db.all<Row & { project_id: string; at: number }>(
    "SELECT id, project_id, data, at FROM plan_updates ORDER BY at, id",
  )
  write(
    "updates.jsonl",
    lines(
      updates.map((one) => ({
        ...one.data,
        throneId: one.id,
        projectId: one.project_id,
        at: new Date(Number(one.at)).toISOString(),
      })),
    ),
  )

  const rhythms = await db.all<Row>("SELECT id, data FROM plan_rhythms ORDER BY id")
  const hits = await db.all<{ rhythm_id: string; data: Record<string, unknown> }>(
    "SELECT rhythm_id, data FROM plan_rhythm_hits ORDER BY rhythm_id, day",
  )
  const hitsOf = groupBy(hits, (one) => one.rhythm_id)
  write(
    "rhythms.json",
    json(
      rhythms.map((one) => ({
        ...one.data,
        throneId: one.id,
        hits: (hitsOf.get(one.id) ?? []).map((hit) => hit.data),
      })),
    ),
  )

  const docs = await db.all<{
    id: string
    title: string
    created_by: string
    agent: string | null
    created_at: string
    updated_at: string
    deleted: number
    archived: number
    text: string | null
  }>(
    "SELECT id, title, created_by, agent, created_at, updated_at, deleted, archived, text FROM docs ORDER BY created_at, id",
  )
  const snapshots = await db.all<{
    doc_id: string
    n: number
    text: string
    by: string
    at: string
    reason: string
  }>("SELECT doc_id, n, text, by, at, reason FROM doc_snapshots ORDER BY doc_id, n")
  const snapshotsOf = groupBy(snapshots, (one) => one.doc_id)
  const index = docs.map((doc) => {
    const name = fileId(doc.id)
    write(`docs/${name}.md`, doc.text ?? "")
    const history = (snapshotsOf.get(doc.id) ?? []).map((one) => {
      const path = `docs/${name}.history/${one.n}.md`
      write(path, one.text)
      return { n: one.n, file: path, by: one.by, at: one.at, reason: one.reason }
    })
    return {
      throneId: doc.id,
      title: doc.title,
      createdBy: doc.created_by,
      ...(doc.agent === null ? {} : { agent: doc.agent }),
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
      archived: doc.archived !== 0,
      deleted: doc.deleted !== 0,
      file: `docs/${name}.md`,
      history,
    }
  })
  write("docs.json", json(index))

  const manifest: ExportManifest = {
    exportedAt: new Date(now()).toISOString(),
    throne: throneVersion,
    counts: {
      areas: areas.length,
      projects: projects.length,
      milestones: milestones.length,
      tasks: tasks.length,
      taskEvents: events.length,
      updates: updates.length,
      rhythms: rhythms.length,
      rhythmHits: hits.length,
      docs: docs.length,
      docVersions: snapshots.length,
    },
    files,
  }
  // The manifest names every other file, so it is written last and names none of its own.
  writeFileSync(join(dir, "manifest.json"), json(manifest))
  return manifest
}

export const exportPlanDocsTool = "export_plan_docs"

/**
 * `export_plan_docs`: writes the export to a new folder under `root`
 * (`<state>/exports`) and answers where, with its counts. The local listener's
 * only (api-server-settings.ts): the folder is on this machine, and the export
 * holds every task and doc.
 */
export function exportActions(deps: {
  readonly db: Db
  readonly root: string
  readonly now?: () => number
}): ReadonlyArray<ThroneAction> {
  const now = deps.now ?? Date.now
  return [
    action({
      name: exportPlanDocsTool,
      description:
        "Export everything Plan and the Library hold, for Duet to import: areas, projects, milestones, every task with its throne id, what it waits on and its history, project updates, rhythms with their hits, and every doc as Markdown with its saved versions. Writes a new folder on this machine and answers its path (dir) and counts; manifest.json there lists each file with its sha256. Reads only: nothing in throne is changed or marked. Only on this machine's local listener.",
      method: "POST",
      path: "export/plan-docs",
      run: async () => {
        const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-")
        const dir = join(deps.root, `plan-docs-${stamp}`)
        const manifest = await exportPlanDocs(deps.db, dir, now)
        return {
          dir,
          exportedAt: manifest.exportedAt,
          counts: manifest.counts,
          files: Object.keys(manifest.files).length + 1,
        }
      },
    }),
  ]
}
