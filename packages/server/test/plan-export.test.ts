import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { refusedOffLocal } from "../src/api-server-settings.ts"
import { botAccess } from "../src/bot-tools.ts"
import { runAction } from "../src/actions.ts"
import { DocStore } from "../src/docs.ts"
import { PlanStore } from "../src/plan.ts"
import { exportActions, exportPlanDocs, exportPlanDocsTool } from "../src/plan-export.ts"
import { memoryStore } from "../src/store.ts"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean()
})

async function filled() {
  const db = await memoryStore()
  const plan = new PlanStore(db)
  const docs = new DocStore(db, { writer: true })
  cleanups.push(async () => {
    await docs.close()
    await db.close()
  })
  const area = await plan.area({ name: "Agency", lead: "lead" }, "owner")
  const project = await plan.project({ name: "Portal", areaId: area.id, lead: "clem" }, "owner")
  const first = await plan.task({ text: "Draft the brief", projectId: project.id }, "owner")
  const second = await plan.task({ text: "Send the brief", projectId: project.id }, "owner")
  await plan.task({ id: second.id, title: "Send the brief to Acme" }, "bot:clem")
  await plan.rhythm({ name: "Walk", every: "daily" }, "owner")
  const doc = await docs.create({ title: "Notes", text: "# Notes\n\nFirst.", by: "owner" })
  await docs.update(doc.id, { text: "# Notes\n\nSecond.", revision: doc.revision, by: "owner" })
  return { db, first, second, doc }
}

const count = async (db: Awaited<ReturnType<typeof memoryStore>>, table: string) =>
  Number((await db.get<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))?.n ?? -1)

test("the export holds every row with its throne id, counts match the tables, nothing is changed", async () => {
  const { db, first, second, doc } = await filled()
  const dir = mkdtempSync(join(tmpdir(), "throne-export-"))
  const before = {
    tasks: await count(db, "plan_tasks"),
    events: await count(db, "plan_task_events"),
    docs: await count(db, "docs"),
  }
  const manifest = await exportPlanDocs(db, dir, () => Date.parse("2026-12-19T12:00:00Z"))

  expect(manifest.counts).toMatchObject({
    tasks: await count(db, "plan_tasks"),
    taskEvents: await count(db, "plan_task_events"),
    areas: await count(db, "plan_areas"),
    projects: await count(db, "plan_projects"),
    rhythms: await count(db, "plan_rhythms"),
    docs: await count(db, "docs"),
    docVersions: await count(db, "doc_snapshots"),
  })
  // The export only reads.
  expect({
    tasks: await count(db, "plan_tasks"),
    events: await count(db, "plan_task_events"),
    docs: await count(db, "docs"),
  }).toEqual(before)

  const tasks = readFileSync(join(dir, "tasks.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { throneId: string; title: string; history: unknown[] })
  expect(tasks.map((one) => one.throneId).sort()).toEqual([first.id, second.id].sort())
  const edited = tasks.find((one) => one.throneId === second.id)!
  expect(edited.title).toBe("Send the brief to Acme")
  expect(edited.history).toContainEqual(expect.objectContaining({ field: "title", by: "bot:clem" }))

  const index = JSON.parse(readFileSync(join(dir, "docs.json"), "utf8")) as Array<{
    throneId: string
    file: string
    history: Array<{ file: string }>
  }>
  const entry = index.find((one) => one.throneId === doc.id)!
  expect(readFileSync(join(dir, entry.file), "utf8")).toContain("Second.")
  expect(entry.history.length).toBe(manifest.counts.docVersions)

  // Each file's checksum is the file's own.
  const written = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as typeof manifest
  expect(written.counts).toEqual(manifest.counts)
  for (const [path, sum] of Object.entries(written.files)) {
    expect(
      createHash("sha256")
        .update(readFileSync(join(dir, path)))
        .digest("hex"),
    ).toBe(sum)
  }
})

test("the export action writes a new folder, answers counts, and is the local listener's alone", async () => {
  const { db } = await filled()
  const root = mkdtempSync(join(tmpdir(), "throne-exports-"))
  const [exporter] = exportActions({ db, root, now: () => Date.parse("2026-12-19T12:00:00Z") })
  const answered = (await runAction(exporter!, {})) as { dir: string; counts: { tasks: number } }
  expect(answered.dir.startsWith(root)).toBe(true)
  expect(answered.counts.tasks).toBe(2)
  expect(refusedOffLocal("access", exportPlanDocsTool)).toBe(true)
  expect(refusedOffLocal("local", exportPlanDocsTool)).toBe(false)
  expect(botAccess[exportPlanDocsTool]).toBe("admin")
})
