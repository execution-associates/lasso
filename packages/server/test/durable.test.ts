// Job firings and watch runs on DBOS (durable.ts), with a real DBOS in the
// test's Postgres database. DBOS is one per process, so the file launches it once.
import { afterEach, afterAll, beforeAll, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { DBOS } from "@dbos-inc/dbos-sdk"
import { type Harness, harness, world } from "../../chat/server/test/helpers.ts"
import type { ClaudeUpdates } from "../src/claude-updates.ts"
import { type DurableWork, startDurable } from "../src/durable.ts"

const OFFLINE = 1500
let h: Harness
let w: Awaited<ReturnType<typeof world>>
let work: DurableWork
const lines: string[] = []
import { closeShares, harness as sharingHarness, email } from "./share-fixture.ts"
afterEach(closeShares)
let runShare: import("../src/durable.ts").ShareStep | undefined
const shareSteps: string[] = []

beforeAll(async () => {
  h = await harness({ jobOfflineMs: OFFLINE })
  w = await world(h)
  const updates = { passAt: async () => false } as unknown as ClaudeUpdates
  work = await startDurable({
    brief: async () => {},
    share: async (job, input) => {
      if (runShare) return runShare(job, input)
      shareSteps.push(job + input)
    },
    url: h.address,
    jobs: h.store.jobs,
    updates,
    log: (line) => lines.push(line),
  })
  h.store.jobs.dispatch = work.dispatch
  h.store.jobs.watcher = work.watch
  h.store.jobs.runEnded = work.ended
}, 60_000)

afterAll(async () => {
  await work.close()
  const dir = h.dir
  await h.close()
  rmSync(dir, { recursive: true, force: true })
}, 30_000)

/** The bot's channel polled just now. */
const seen = () =>
  h.store.db.run("UPDATE chat_bots SET channel_seen_at = ? WHERE id = ?", Date.now(), w.jess.id)

const eventually = async (check: () => Promise<boolean>, ms = 15_000) => {
  const until = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > until) throw new Error("not in time")
    await Bun.sleep(100)
  }
}

test("a scheduled firing is carried out once, however often it is dispatched", async () => {
  const made = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "ping",
    message: "Ping.",
    cron: "* * * * *",
    time_zone: "UTC",
  })
  expect(made.status).toBe(201)
  const id = made.json.job.id as string
  await seen()
  const due = Date.now() - 1000
  await h.store.db.run("UPDATE chat_jobs SET next_run = ? WHERE id = ?", due, id)
  // Two passes at once, and the same firing dispatched again by name.
  // Both passes see the one workflow's result; the bot gets one event.
  await Promise.all([h.store.jobs.fireDue(), h.store.jobs.fireDue()])
  const again = await work.dispatch(`job-${id}-${due}`, { job: id, trigger: "schedule", due })
  expect("event_id" in again).toBe(true)
  expect(await h.store.db.all("SELECT count FROM chat_bot_events WHERE job_id = ?", id)).toEqual([
    { count: 1 },
  ])
  expect(lines).toEqual([])
}, 30_000)

test("run now goes through a workflow and says why it was refused", async () => {
  const made = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "now",
    message: "Now.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
  })
  const id = made.json.job.id as string
  await seen()
  const ran = await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
  expect(ran.status).toBe(202)
  expect(typeof ran.json.event_id).toBe("number")
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  const offline = await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
  expect(offline.status).toBe(409)
  expect(offline.json.error.code).toBe("bot_offline")
}, 30_000)

test("a watch run its channel never takes is dropped at its deadline by its workflow", async () => {
  const made = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "disk",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "true",
  })
  expect(made.status).toBe(201)
  const id = made.json.job.id as string
  await seen()
  const ran = await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
  expect(ran.status).toBe(202)
  expect(typeof ran.json.run_id).toBe("string")
  await eventually(
    async () =>
      (
        await h.store.db.get<{ last_status: string | null }>(
          "SELECT last_status FROM chat_jobs WHERE id = ?",
          id,
        )
      )?.last_status === "dropped_offline",
  )
  expect(await h.store.db.get("SELECT run_id, run_state FROM chat_jobs WHERE id = ?", id)).toEqual({
    run_id: null,
    run_state: null,
  })
}, 30_000)

test("a run that reports ends its workflow then, not at its deadline", async () => {
  const made = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "reported",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "true",
    timeout_seconds: 600,
  })
  const id = made.json.job.id as string
  await seen()
  const ran = await h.call(w.annToken, "POST", `/v1/jobs/${id}/run`)
  const run = ran.json.run_id as string
  const claimed = await h.store.jobs.claimRun(w.jess.id)
  expect(claimed?.run_id).toBe(run)
  // Running: its deadline is ten minutes off.
  await eventually(async () => (await DBOS.getWorkflowStatus(`watch-${run}`)) !== null)
  await h.store.jobs.report(w.jess.id, {
    run_id: run,
    exit_code: 0,
    timed_out: false,
    output: "",
    ms: 5,
  })
  await eventually(async () => (await DBOS.getWorkflowStatus(`watch-${run}`))?.status === "SUCCESS")
}, 30_000)

test("the runner hands a run queued elsewhere to its workflow", async () => {
  const made = await h.call(w.annToken, "POST", "/v1/bots/jess/jobs", {
    name: "stray",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "true",
  })
  const id = made.json.job.id as string
  await seen()
  // Queued as a lasso without DBOS (a dev server) queues it.
  const out = await h.store.jobs.carryOut({ job: id, trigger: "manual" })
  expect("run_id" in out).toBe(true)
  await h.store.jobs.sweepRuns()
  await eventually(
    async () =>
      (
        await h.store.db.get<{ run_id: string | null }>(
          "SELECT run_id FROM chat_jobs WHERE id = ?",
          id,
        )
      )?.run_id === null,
  )
}, 30_000)

test("the updates' schedule follows the setting", async () => {
  await work.schedule("04:00", "America/Los_Angeles")
  await work.schedule("04:00", "America/Los_Angeles")
  await work.schedule("05:30", "UTC")
  await work.scheduleBriefs("08:00", "15:00", "UTC")
  await work.scheduleBriefs("08:00", "15:00", "America/Los_Angeles")
  await work.scheduleBriefs("08:30", "14:15", "America/Los_Angeles")
})

test("share workflows resume by generation and email without repeating completed steps", async () => {
  for (const job of ["share-setup", "share-publish", "share-invite"] as const) {
    const id = job + "-generation-test"
    await work.share!(job, "input", id)
    await work.share!(job, "input", id)
  }
  expect(shareSteps).toEqual(["share-setupinput", "share-publishinput", "share-inviteinput"])
}, 30000)

test("DBOS retries an invitation after workerd accepted it and the sink gets one email", async () => {
  const { shares, page, id, fault, mail } = await sharingHarness(work)
  runShare = (job, input) => shares.step(job, input)
  try {
    fault.fail = "invite"
    await shares.save(page, id, { visibility: "people", people: { [email]: "view" } })
    expect((await shares.list(page))[0]?.status).toBe("live")
    expect(fault.attempts).toBe(2)
    expect(await mail()).toHaveLength(1)
  } finally {
    runShare = undefined
  }
}, 60000)
