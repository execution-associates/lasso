/**
 * The one-time import of a standalone parley database into lasso's. The
 * source is made by parley's own fixtures and then given a standalone
 * parley's table names, which is the file a deployed parley holds.
 */
import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ImportError, importDatabase, migrate, openDatabase, SCHEMA_VERSION } from "../src/index.ts"
import { type Harness, harness, world } from "./helpers.ts"

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
])
const LA = "America/Los_Angeles"

let dir: string
const opened: Harness[] = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "parley-import-"))
})
afterEach(async () => {
  for (const h of opened.splice(0)) await h.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The tables of lasso's parley, renamed to what a standalone parley calls them. */
function standalone(from: string, to: string): void {
  const db = new Database(from)
  db.query("VACUUM INTO ?").run(to)
  db.close()
  const out = new Database(to)
  const tables = out
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'parley_%'")
    .all() as { name: string }[]
  for (const { name } of tables) {
    out.exec(`ALTER TABLE ${name} RENAME TO ${name.slice("parley_".length)}`)
  }
  out.close()
}

/** A parley with something of everything in it, as its own tests make them. */
async function populated() {
  const h = harness()
  opened.push(h)
  const w = world(h)
  const ann = await w.mainThread(w.annToken, "jess")
  const sent = await w.send(w.annToken, ann, "What is on my calendar?")
  const event = await h.claim(w.jess.token)
  const token = event?.meta.reply_token as string
  await h.call(w.jess.token, "POST", "/bot/v1/reply", {
    thread_id: ann,
    reply_token: token,
    text: "Two meetings.",
  })
  const ask = await h.call(w.jess.token, "POST", "/bot/v1/ask", {
    question: "Pay the invoice?",
    category: "money",
    options: [{ id: "yes", label: "Yes" }],
  })
  expect(ask.status).toBe(200)
  const job = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "brief",
    message: "Write the brief.",
    cron: "30 8 * * *",
    time_zone: LA,
  })
  expect(job.status).toBe(201)
  const hook = await h.call(w.annToken, "POST", `/v1/jobs/${job.json.job.id}/webhook`)
  expect(hook.status).toBe(200)
  const watch = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "disk",
    cron: "*/10 * * * *",
    time_zone: LA,
    command: "df -h /",
  })
  expect(watch.status).toBe(201)
  const upload = await fetch(`${h.url}/v1/attachments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${w.annToken}`, "X-Filename": "chart.png" },
    body: PNG,
  })
  const attachment = ((await upload.json()) as { attachment: { id: string } }).attachment.id
  await h.call(w.annToken, "POST", `/v1/threads/${ann}/messages`, {
    text: "the chart",
    attachments: [attachment],
  })
  await h.call(w.annToken, "PUT", "/v1/me/settings", { time_zone: LA })
  h.store.db
    .query(
      "INSERT INTO parley_push_subscriptions (device_id, transport, endpoint, p256dh, auth, created_at) VALUES (?, 'webpush', 'https://push.example.com/x', 'k', 'a', 'now')",
    )
    .run(w.annDevice.id)
  // The VAPID key, which every push subscription is made against.
  await h.call(w.annToken, "GET", "/v1/push/key")
  await h.down()
  const source = join(dir, "parley.db")
  standalone(h.dbPath, source)
  // The files sit where a standalone parley keeps them: parley-data beside its file.
  const files = join(h.dir, "parley-data")
  const data = join(dir, "parley-data")
  mkdirSync(join(data, "attachments"), { recursive: true })
  writeFileSync(
    join(data, "attachments", attachment),
    readFileSync(join(files, "attachments", attachment)),
  )
  return { w, source, sent, ann, attachment, webhook: hook.json.key as string, job: job.json.job }
}

/** Lasso's side: an empty database of its own, with parley's tables in it. */
function lasso(name = "lasso"): { path: string; data: string; db: Database } {
  const path = join(dir, name, "lasso.db")
  const data = join(dir, name, "data")
  const db = openDatabase(path)
  return { path, data, db }
}

describe("importing a standalone parley database", () => {
  test("carries every record over, and the tokens keep working", async () => {
    const before = await populated()
    const into = lasso()
    const result = importDatabase(into.db, before.source, { dataDir: into.data })
    expect(result.imported).toBe(true)
    expect(result.rows).toMatchObject({ people: 3, bots: 2, grants: 3, devices: 3, jobs: 2 })
    expect(result.rows.messages).toBeGreaterThanOrEqual(3)
    expect(result.rows.asks).toBe(1)
    expect(result.rows.push_subscriptions).toBe(1)
    expect(result.files).toBe(1)
    expect(result.missingFiles).toBe(0)
    // The process's own credential is not data, and is not carried.
    expect(
      into.db.query("SELECT key FROM parley_settings WHERE key = 'admin_token_hash'").all(),
    ).toEqual([])
    into.db.close()

    const h = harness({ dbPath: into.path, dataDir: into.data })
    opened.push(h)
    const w = before.w
    // A bot's token, a person's device token and a webhook's key, as they were.
    expect((await h.call(w.jess.token, "GET", "/bot/v1/config")).json).toMatchObject({
      bot: "jess",
    })
    const messages = await h.call(w.annToken, "GET", `/v1/threads/${before.ann}/messages`)
    expect(messages.json.messages.map((m: { text: string }) => m.text)).toEqual([
      "What is on my calendar?",
      "Two meetings.",
      "the chart",
    ])
    const asks = await h.call(w.annToken, "GET", "/v1/asks")
    expect(asks.json.asks.map((a: { question: string }) => a.question)).toEqual([
      "Pay the invoice?",
    ])
    const jobs = await h.call(w.annToken, "GET", "/v1/bots/jess/jobs")
    expect(jobs.json.jobs.map((j: { name: string }) => j.name).toSorted()).toEqual([
      "brief",
      "disk",
    ])
    expect(jobs.json.jobs.find((j: { name: string }) => j.name === "disk").command).toBe("df -h /")
    const file = await fetch(`${h.url}/v1/attachments/${before.attachment}`, {
      headers: { Authorization: `Bearer ${w.annToken}` },
    })
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG)
    const hooked = await fetch(`${h.url}/hooks/jobs/${before.job.id}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${before.webhook}` },
      body: "x",
    })
    expect(hooked.status).not.toBe(401)
    expect((await h.call(w.annToken, "GET", "/v1/me")).json.settings.time_zone).toBe(LA)
    expect((await h.call(w.cyToken, "GET", `/v1/threads/${before.ann}`)).status).toBe(404)
  })

  test("ids go on from where the source's left off", async () => {
    const before = await populated()
    const src = new Database(before.source)
    const last = (src.query("SELECT MAX(id) AS id FROM events").get() as { id: number }).id
    src.exec("UPDATE sqlite_sequence SET seq = seq + 100 WHERE name = 'events'")
    src.close()
    const into = lasso()
    importDatabase(into.db, before.source, { dataDir: into.data })
    expect(
      into.db.query("SELECT seq FROM sqlite_sequence WHERE name = 'parley_events'").get(),
    ).toEqual({ seq: last + 100 })
  })

  test("runs once, and never over a lasso that holds parley data of its own", async () => {
    const before = await populated()
    const into = lasso()
    expect(importDatabase(into.db, before.source, { dataDir: into.data }).imported).toBe(true)
    const again = importDatabase(into.db, before.source, { dataDir: into.data })
    expect(again.imported).toBe(false)
    expect(again.reason).toContain("already imported")
    expect(
      (into.db.query("SELECT COUNT(*) AS n FROM parley_people").get() as { n: number }).n,
    ).toBe(3)

    const other = openDatabase(join(dir, "other.db"))
    other.exec("INSERT INTO parley_people (id, name, created_at) VALUES ('u_x', 'Zed', 'now')")
    expect(() => importDatabase(other, before.source, { dataDir: into.data })).toThrow(ImportError)
    other.close()
  })

  test("leaves the source as it was, and names a file that is not there", async () => {
    const before = await populated()
    const bytes = readFileSync(before.source)
    const into = lasso()
    importDatabase(into.db, before.source, { dataDir: into.data })
    expect(readFileSync(before.source)).toEqual(bytes)
    expect(existsSync(`${before.source}-wal`)).toBe(false)
    expect(() =>
      importDatabase(lasso("fresh").db, join(dir, "nope.db"), { dataDir: into.data }),
    ).toThrow(/no parley database/)
  })

  test("an older parley database is brought forward on a snapshot, not in place", () => {
    const source = join(dir, "old.db")
    const old = new Database(source, { create: true, strict: true })
    old.exec("PRAGMA foreign_keys = ON")
    migrate(old, 1, "")
    old.exec(`
      INSERT INTO people (id, name, created_at) VALUES ('u_1', 'Ann', 'now');
      INSERT INTO bots (id, name, created_at) VALUES ('b_1', 'jess', 'now');
      INSERT INTO grants (person_id, bot_id, owner, created_at) VALUES ('u_1', 'b_1', 1, 'now');
      INSERT INTO threads (id, person_id, bot_id, kind, title, created_at) VALUES ('t_1', 'u_1', 'b_1', 'main', '', 'now');
      INSERT INTO asks (id, person_id, bot_id, thread_id, question, options, allow_other, state, created_at, updated_at)
        VALUES ('ask_1', 'u_1', 'b_1', 't_1', 'Send?', '[]', 1, 'open', 'now', 'now');
    `)
    old.close()
    const into = lasso()
    const result = importDatabase(into.db, source, { dataDir: into.data })
    expect(result.rows).toMatchObject({ people: 1, bots: 1, asks: 1 })
    expect(into.db.query("SELECT id, category FROM parley_asks").all()).toEqual([
      { id: "ask_1", category: "other" },
    ])
    const was = new Database(source, { readonly: true })
    expect(was.query("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({ v: 1 })
    was.close()
    expect(SCHEMA_VERSION).toBeGreaterThan(1)
  })
})
