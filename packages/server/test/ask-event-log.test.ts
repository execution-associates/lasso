// The ask event log's boundaries the journeys cannot reach: a crash between
// writing a line and deleting its row, the switch, pruning, and the asks throne
// closes on their asker's behalf.
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Db } from "@throne/chat-server/pg"
import { AgentAsks } from "../src/agent-asks.ts"
import { AskEventLog, type AskEventLine } from "../src/ask-event-log.ts"
import { memoryStore } from "../src/store.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const one of cleanup.splice(0)) await one()
})

async function setup(enabled = () => true) {
  const db: Db = await memoryStore()
  const root = await mkdtemp(join(tmpdir(), "ask-events-"))
  const dir = join(root, "ask-events")
  cleanup.push(
    () => db.close(),
    () => rm(root, { recursive: true, force: true }),
  )
  const asks = new AgentAsks(db)
  const file = async (question: string) =>
    (await asks.create(asker, { question, options: [{ label: "Yes" }] })).ask.id
  const log = () => new AskEventLog(db, { dir, enabled })
  const lines = async (): Promise<AskEventLine[]> => {
    const out: AskEventLine[] = []
    for (const name of (await readdir(dir).catch(() => [] as string[])).sort()) {
      for (const line of (await readFile(join(dir, name), "utf8")).split("\n")) {
        if (line) out.push(JSON.parse(line) as AskEventLine)
      }
    }
    return out
  }
  return { db, dir, asks, file, log, lines }
}

const asker = { address: "t7", title: "Sweep old agents", page: "/agent/t7" }

test("a line written before a crash is not written again, and nothing is lost", async () => {
  const { db, dir, asks, file, log, lines } = await setup()
  const id = await file("Ship it?")
  // The outbox row as a crash would leave it: its line on disk, the row kept.
  const kept = await db.all<Record<string, unknown>>("SELECT * FROM ask_events")
  expect(await log().drain()).toBe(1)
  for (const row of kept) {
    await db.run(
      "INSERT INTO ask_events (seq, source, kind, settled_by, ask) OVERRIDING SYSTEM VALUE VALUES (?, ?, ?, ?, ?)",
      String(row.seq),
      row.source as string,
      row.kind as string,
      (row.settled_by as string | null) ?? null,
      JSON.stringify(row.ask),
    )
  }
  await asks.answer(id, { choice: "yes" })
  // A fresh process: it reads the day's file before it writes.
  expect(await log().drain()).toBe(1)
  const got = await lines()
  expect(got.map((one) => one.kind)).toEqual(["raised", "answered"])
  expect(got[1]).toMatchObject({
    answer: { choice: "yes", label: "Yes" },
    settled_by: "person",
    state: "answered",
  })
  expect(await db.get("SELECT 1 AS n FROM ask_events")).toBeUndefined()
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  const [name] = await readdir(dir)
  expect((await stat(join(dir, name!))).mode & 0o777).toBe(0o600)
})

test("dismissed, reopened and withdrawn, each a line with its revision", async () => {
  const { asks, file, log, lines } = await setup()
  const id = await file("Merge?")
  await asks.drop(id)
  await asks.reopen(id)
  await asks.withdraw(asker, id)
  await log().drain()
  const got = await lines()
  expect(got.map((one) => [one.kind, one.revision, one.state, one.settled_by])).toEqual([
    ["raised", 1, "open", undefined],
    ["dismissed", 2, "dismissed", "person"],
    ["reopened", 3, "open", "person"],
    ["withdrawn", 4, "withdrawn", "asker"],
  ])
  expect(got[0]).toMatchObject({
    ask_id: id,
    source: "agent",
    asker: { agent: "t7", title: "Sweep old agents", page: "/agent/t7" },
    options: [{ id: "yes", label: "Yes" }],
    allow_other: true,
  })
  expect(new Set(got.map((one) => one.event_id)).size).toBe(got.length)
})

test("an ask throne takes back for its agent says so, and the next one does not", async () => {
  const { asks, file, log, lines } = await setup()
  const one = await file("First?")
  const two = await file("Second?")
  await asks.withdraw(asker, one, "agent_gone")
  await asks.withdraw(asker, two)
  await log().drain()
  const withdrawn = (await lines()).filter((line) => line.kind === "withdrawn")
  expect(withdrawn.map((line) => [line.ask_id, line.settled_by, line.reason])).toEqual([
    [one, "throne", "agent_gone"],
    [two, "asker", undefined],
  ])
})

test("switched off, changes are dropped unwritten", async () => {
  let on = false
  const { db, file, log, lines } = await setup(() => on)
  await file("Quietly?")
  expect(await log().drain()).toBe(0)
  expect(await db.get("SELECT 1 AS n FROM ask_events")).toBeUndefined()
  on = true
  await file("Now?")
  await log().drain()
  expect((await lines()).map((one) => one.question)).toEqual(["Now?"])
})

test("day files older than 30 days are removed", async () => {
  const { dir, file, log } = await setup()
  await file("Keep?")
  await log().drain()
  await writeFile(join(dir, "2000-01-01.jsonl"), "")
  const recent = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
  await writeFile(join(dir, `${recent}.jsonl`), "")
  await file("Again?")
  await log().drain()
  const names = await readdir(dir)
  expect(names).not.toContain("2000-01-01.jsonl")
  expect(names).toContain(`${recent}.jsonl`)
})
