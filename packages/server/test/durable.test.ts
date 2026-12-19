// Job firings and watch runs on DBOS (durable.ts), with a real DBOS in the
// test's Postgres database. DBOS is one per process, so the file launches it once.
import { afterEach, afterAll, beforeAll, expect, test } from "bun:test"
import { rmSync } from "node:fs"
import { DBOS } from "@dbos-inc/dbos-sdk"
import { type Harness, harness, world } from "../../chat/server/test/helpers.ts"
import type { ClaudeUpdates } from "../src/claude-updates.ts"
import { type DurableWork, startDurable } from "../src/durable.ts"
import { JobClock, serveJobHook } from "../src/jobs/clock.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { JobStore } from "../src/jobs/store.ts"
import { migrateLasso } from "../src/schema.ts"

const OFFLINE = 1500
let h: Harness
let w: Awaited<ReturnType<typeof world>>
let work: DurableWork
const lines: string[] = []
import { closeShares, harness as sharingHarness, email } from "./share-fixture.ts"
afterEach(closeShares)
let runShare: import("../src/durable.ts").ShareStep | undefined
const shareSteps: string[] = []
let jobs: JobStore
let runner: JobRunner
const botSends: Array<{ bot: string; text: string; clientId: string }> = []
/** A secret's value as lasso would serve it to a job's step. */
const secretValue = "s3cr3t-value-9f2"

beforeAll(async () => {
  h = await harness({ jobOfflineMs: OFFLINE })
  w = await world(h)
  const updates = { passAt: async () => false } as unknown as ClaudeUpdates
  await migrateLasso(h.store.db)
  jobs = new JobStore(h.store.db)
  runner = new JobRunner({
    store: jobs,
    secrets: {
      values: async (names) => ({
        values: Object.fromEntries(
          names.filter((name) => name === "DEPLOY_KEY").map((name) => [name, secretValue]),
        ),
        missing: Object.fromEntries(
          names.filter((name) => name !== "DEPLOY_KEY").map((name) => [name, "no such secret"]),
        ),
      }),
    },
    sendToBot: async (bot, text, clientId) => {
      botSends.push({ bot, text, clientId })
      return { bot, sent: true }
    },
    createAgent: async () => ({ address: "t99" }),
    agentIdle: () => true,
    ended: (run) => jobs.emit("run_ended", { job: run.job, status: run.status, run: run.id }),
    log: (line) => lines.push(line),
  })
  work = await startDurable({
    brief: async () => {},
    share: async (job, input) => {
      if (runShare) return runShare(job, input)
      shareSteps.push(job + input)
    },
    url: h.address,
    jobs: h.store.jobs,
    updates,
    runner,
    log: (line) => lines.push(line),
  })
  runner.control = work.runs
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

// ---- jobs (jobs/) ---------------------------------------------------------

const ended = async (id: string) => {
  await eventually(async () => (await jobs.run(id))?.ended_at != null, 30_000)
  return (await jobs.run(id))!
}

test("a job's run carries its steps through, a secret cut out of what it kept", async () => {
  await jobs.create({
    name: "deploy",
    owner_kind: "person",
    owner: "you",
    spec: {
      steps: [
        {
          kind: "shell",
          name: "build",
          command:
            'echo "{\\"artifact\\": \\"$LASSO_RUN_ID.tgz\\"}"; echo "key is $DEPLOY_KEY" >&2',
          secrets: ["DEPLOY_KEY"],
        },
        {
          kind: "parallel",
          name: "checks",
          steps: [
            { kind: "shell", name: "lint", command: "echo lint {{input.branch}}" },
            { kind: "shell", name: "unit", command: "echo unit" },
          ],
        },
        { kind: "bot", name: "tell", bot: "jess", message: "built {{steps.build.json.artifact}}" },
      ],
    },
  })
  const run = await runner.startRun("deploy", { trigger_kind: "manual", input: { branch: "main" } })
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  expect(done.n).toBe(1)
  const steps = await jobs.steps(run.id)
  expect(steps.map((one) => `${one.step}:${one.status}`).sort()).toEqual([
    "build:succeeded",
    "lint:succeeded",
    "tell:succeeded",
    "unit:succeeded",
  ])
  const log = await jobs.readLog(run.id, "build")
  expect(log).toContain("key is ••••")
  expect(log).not.toContain(secretValue)
  expect(await jobs.readLog(run.id, "lint")).toBe("lint main\n")
  expect(botSends).toEqual([
    { bot: "jess", text: `built ${run.id}.tgz`, clientId: `job-${run.id}-tell-1` },
  ])
  // The run's end is an event other jobs may start on.
  const events = await jobs.pendingEvents()
  expect(events.some((one) => one.event === "run_ended" && one.fields.run === run.id)).toBe(true)
}, 60_000)

test("a failed step is tried again, and a retry from it keeps the steps before", async () => {
  const flag = `${h.dir}/second-try`
  await jobs.create({
    name: "flaky",
    owner_kind: "person",
    owner: "you",
    spec: {
      steps: [
        { kind: "shell", name: "first", command: "date +%s%N" },
        {
          kind: "shell",
          name: "second",
          command: `test -e ${flag}`,
          retries: 1,
          backoff_seconds: 1,
        },
      ],
    },
  })
  const run = await runner.startRun("flaky", { trigger_kind: "manual" })
  const failed = await ended(run.id)
  expect(failed.status).toBe("failed")
  expect(failed.step).toBe("second")
  const tries = (await jobs.steps(run.id)).filter((one) => one.step === "second")
  expect(tries.map((one) => one.attempt)).toEqual([1, 2])
  const firstOutput = (await jobs.steps(run.id)).find((one) => one.step === "first")!.output

  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "second")
  expect(again.forked_from).toBe(run.id)
  const done = await ended(again.id)
  expect(done.status).toBe("succeeded")
  // The first step was not run again: the fork kept its checkpoint, and no row of its own.
  const steps = await jobs.steps(again.id)
  expect(steps.find((one) => one.step === "first")).toBeUndefined()
  expect(steps.find((one) => one.step === "second")?.status).toBe("succeeded")
  expect(firstOutput).toBeTruthy()
}, 60_000)

test("a missing secret fails its step by name, and nothing runs", async () => {
  await jobs.create({
    name: "needs-secret",
    owner_kind: "person",
    owner: "you",
    spec: { steps: [{ kind: "shell", name: "use", command: "echo ran", secrets: ["NOPE"] }] },
  })
  const run = await runner.startRun("needs-secret", { trigger_kind: "manual" })
  const done = await ended(run.id)
  expect(done.status).toBe("failed")
  expect(done.error).toContain("secret NOPE")
  expect(await jobs.readLog(run.id, "use")).toBe("")
}, 30_000)

test("a schedule fires once however many clocks look, and a webhook takes only its key", async () => {
  await jobs.create({
    name: "tick",
    owner_kind: "person",
    owner: "you",
    spec: { one_at_a_time: true, steps: [{ kind: "shell", name: "say", command: "echo tick" }] },
  })
  const { trigger } = await jobs.addTrigger("tick", "schedule", { every_seconds: 3600 })
  const due = Date.now() - 1000
  await h.store.db.run("UPDATE job_triggers SET next_fire = ? WHERE id = ?", due, trigger.id)
  const clocks = [
    new JobClock(jobs, runner, (line) => lines.push(line)),
    new JobClock(jobs, runner),
  ]
  await Promise.all(clocks.map((clock) => clock.tick()))
  const fired = await jobs.runs({ job: "tick" })
  expect(fired.length).toBe(1)
  expect(fired[0]!.id).toBe(`run_${trigger.id}_${due}`)
  expect((await ended(fired[0]!.id)).status).toBe("succeeded")
  expect((await jobs.trigger(trigger.id))!.next_fire).toBeGreaterThan(Date.now())

  const hook = await jobs.addTrigger("tick", "webhook", {})
  const call = (key: string) =>
    serveJobHook(
      new Request(`http://lasso/hooks/jobs/${hook.trigger.id}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ from: "ci" }),
      }),
      hook.trigger.id,
      { store: jobs, runner },
    )
  expect((await call("jwh_wrong")).status).toBe(404)
  const answered = await call(hook.key!)
  expect(answered.status).toBe(202)
  const { run } = (await answered.json()) as { run: string }
  expect(await jobs.runInput(run)).toEqual({ from: "ci" })
  await ended(run)
}, 60_000)

test("a run waiting on an event goes on when it is sent", async () => {
  await jobs.create({
    name: "approve",
    owner_kind: "person",
    owner: "you",
    spec: {
      steps: [
        { kind: "wait_event", name: "go", topic: "go", timeout_seconds: 60 },
        { kind: "shell", name: "after", command: "echo {{steps.go.ok}}" },
      ],
    },
  })
  const run = await runner.startRun("approve", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  await runner.send(run.id, "go", { ok: "yes" })
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.readLog(run.id, "after")).toBe("yes\n")
}, 60_000)

test("what a shell step is handed from a run is one quoted word, never shell", async () => {
  const marker = `${h.dir}/injected`
  await jobs.create({
    name: "quoted",
    owner_kind: "person",
    owner: "you",
    spec: { steps: [{ kind: "shell", name: "say", command: "printf %s {{input.text}}" }] },
  })
  const text = `it's'; touch ${marker}; echo '$(id)`
  const run = await runner.startRun("quoted", { trigger_kind: "manual", input: { text } })
  expect((await ended(run.id)).status).toBe("succeeded")
  expect(await jobs.readLog(run.id, "say")).toBe(text)
  expect(await Bun.file(marker).exists()).toBe(false)
}, 30_000)
