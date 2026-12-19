// Job firings and watch runs on DBOS (durable.ts), with a real DBOS in the
// test's Postgres database. DBOS is one per process, so the file launches it once.
import { afterEach, afterAll, beforeAll, expect, test } from "bun:test"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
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
let sdk: ReturnType<typeof Bun.serve>
const botSends: Array<{ bot: string; text: string; clientId: string }> = []
/** A secret's value as lasso would serve it to a job's step. */
const secretValue = "s3cr3t-value-9f2"

beforeAll(async () => {
  h = await harness({ jobOfflineMs: OFFLINE })
  w = await world(h)
  const updates = { passAt: async () => false } as unknown as ClaudeUpdates
  await migrateLasso(h.store.db)
  jobs = new JobStore(h.store.db)
  // The local listener's one route a job's script calls (main.ts).
  sdk = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      runner.serveSdk(request, new URL(request.url).pathname.slice("/api/job-sdk/".length)),
  })
  runner = new JobRunner({
    store: jobs,
    root: join(h.dir, "jobs"),
    localUrl: async () => `http://127.0.0.1:${sdk.port}`,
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
    ended: (run) =>
      jobs.emit("run_ended", { job: run.job, job_id: run.job_id, status: run.status, run: run.id }),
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
  sdk.stop(true)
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
  await eventually(async () => (await jobs.run(id))?.ended_at != null, 45_000)
  return (await jobs.run(id))!
}

const script = (body: string) => `import { job } from "lasso/jobs"
import { appendFileSync, existsSync } from "node:fs"
export default job({
  async run(ctx) {
    const { input, step, sleep, waitFor, bot, run, secrets, log } = ctx
${body}
  },
})
`

const make = (name: string, body: string, settings: Record<string, unknown> = {}) =>
  jobs.create({ name, owner_kind: "person", owner: "you", spec: { code: script(body), settings } })

/** How many times a marker file was written: a step's side effect, counted. */
const times = (file: string) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).length
  } catch {
    return 0
  }
}

test("a script's steps run, side by side when awaited together, a secret cut out of what lasso keeps", async () => {
  await make(
    "deploy",
    `    const built = await step("build", () => ({ artifact: input.branch + ".tgz", key: secrets.DEPLOY_KEY }))
    log("key is", secrets.DEPLOY_KEY)
    const [a, b] = await Promise.all([
      step("lint", async () => { await Bun.sleep(300); return "lint ok" }),
      step("unit", async () => { await Bun.sleep(300); return "unit ok" }),
    ])
    await bot("jess", "built " + built.artifact)
    return { a, b }`,
    { secrets: ["DEPLOY_KEY"] },
  )
  const run = await runner.startRun("deploy", { trigger_kind: "manual", input: { branch: "main" } })
  const done = await ended(run.id)
  expect(done.error).toBeNull()
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toEqual({ a: "lint ok", b: "unit ok" })
  const steps = await jobs.steps(run.id)
  expect(steps.map((one) => `${one.step}:${one.status}`).sort()).toEqual([
    "bot jess:succeeded",
    "build:succeeded",
    "lint:succeeded",
    "unit:succeeded",
  ])
  // The two awaited together overlapped.
  const lint = steps.find((one) => one.step === "lint")!
  const unit = steps.find((one) => one.step === "unit")!
  expect(lint.started_at < unit.ended_at! && unit.started_at < lint.ended_at!).toBe(true)
  // The secret went into the script, and out of everything kept.
  expect(steps.find((one) => one.step === "build")!.output).toEqual({
    artifact: "main.tgz",
    key: "••••",
  })
  const log = await jobs.readLog(run.id, "run")
  expect(log).toContain("key is ••••")
  expect(log).not.toContain(secretValue)
  expect(botSends).toEqual([
    { bot: "jess", text: "built main.tgz", clientId: `job-${run.id}-bot jess` },
  ])
  const events = await jobs.pendingEvents()
  expect(events.some((one) => one.event === "run_ended" && one.fields.run === run.id)).toBe(true)
}, 60_000)

test("a sleep stops the script, and the replay after it skips the steps already done", async () => {
  const marker = `${h.dir}/slept`
  await make(
    "nap",
    `    await step("before", () => appendFileSync(${JSON.stringify(marker)}, "x\\n"))
    await sleep("1s")
    await step("after", () => appendFileSync(${JSON.stringify(marker)}, "y\\n"))`,
  )
  const run = await runner.startRun("nap", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  // Two parts ran the script; each step's side effect happened once.
  expect(times(marker)).toBe(2)
  expect(readFileSync(marker, "utf8")).toBe("x\ny\n")
  const sleep = (await jobs.steps(run.id)).find((one) => one.kind === "sleep")!
  expect(sleep.status).toBe("succeeded")
}, 60_000)

test("a run waiting for an event goes on when it is sent", async () => {
  await make(
    "approve",
    `    const answer = await waitFor("go", { timeout: "1m" })
    return await step("after", () => "got " + JSON.stringify(answer))`,
  )
  const run = await runner.startRun("approve", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  await runner.send(run.id, "go", { ok: "yes" })
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toBe('got {"ok":"yes"}')
}, 60_000)

test("a failed step is tried again, and a retry from it keeps the steps before", async () => {
  const marker = `${h.dir}/first-ran`
  const flag = `${h.dir}/second-ok`
  await make(
    "flaky",
    `    await step("first", () => appendFileSync(${JSON.stringify(marker)}, "x\\n"))
    await step("second", { retries: 1, backoff_seconds: 0.1 }, () => {
      if (!existsSync(${JSON.stringify(flag)})) throw new Error("not yet")
      return "ok"
    })`,
  )
  const run = await runner.startRun("flaky", { trigger_kind: "manual" })
  const failed = await ended(run.id)
  expect(failed.status).toBe("failed")
  expect(failed.error).toContain("not yet")
  const tries = (await jobs.steps(run.id)).filter((one) => one.step === "second")
  expect(tries.map((one) => `${one.attempt}:${one.status}`)).toEqual(["1:failed", "2:failed"])

  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "second")
  expect(again.forked_from).toBe(run.id)
  expect((await ended(again.id)).status).toBe("succeeded")
  // "first" kept its answer from the failed run and did not run again.
  expect(times(marker)).toBe(1)
}, 60_000)

test("a run starts another job and waits for its answer", async () => {
  await make("double", `    return await step("twice", () => input.n * 2)`)
  await make(
    "parent",
    `    const child = await run("double", { n: 21 })
    return await step("tell", () => child.status + " " + child.output)`,
  )
  const parent = await runner.startRun("parent", { trigger_kind: "manual" })
  const done = await ended(parent.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(parent.id)).toBe("succeeded 42")
  const children = await jobs.children(parent.id)
  expect(children.map((one) => `${one.job}:${one.status}`)).toEqual(["double:succeeded"])
}, 60_000)

test("a missing secret fails the run by name before the script runs", async () => {
  const marker = `${h.dir}/needs-secret`
  await make("needs-secret", `    appendFileSync(${JSON.stringify(marker)}, "ran\\n")`, {
    secrets: ["NOPE"],
  })
  const run = await runner.startRun("needs-secret", { trigger_kind: "manual" })
  const done = await ended(run.id)
  expect(done.status).toBe("failed")
  expect(done.error).toContain("secret NOPE")
  expect(times(marker)).toBe(0)
}, 30_000)

test("a script that does not parse fails its build, and says where", async () => {
  const job = await jobs.create({
    name: "broken",
    owner_kind: "person",
    owner: "you",
    spec: { code: "export default job({ run( {" },
  })
  const build = await runner.build(job.id, job.revision)
  expect(build.ok).toBe(false)
  expect(build.error).toContain("main.ts")
  const run = await runner.startRun("broken", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("failed")
}, 30_000)

test("cancel stops a run's script where it is", async () => {
  const marker = `${h.dir}/never`
  await make(
    "long",
    `    await step("wait", () => Bun.sleep(30_000))
    appendFileSync(${JSON.stringify(marker)}, "x\\n")`,
  )
  const run = await runner.startRun("long", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.steps(run.id)).some((one) => one.step === "wait"))
  const cancelled = await runner.cancel(run.id)
  expect(cancelled.status).toBe("cancelled")
  await Bun.sleep(500)
  expect(times(marker)).toBe(0)
}, 60_000)

test("a schedule fires once however many clocks look, and a webhook takes only its key", async () => {
  await make("tick", `    return await step("say", () => "tick " + JSON.stringify(input))`, {
    one_at_a_time: true,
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
  await ended(run)
  expect(await jobs.runOutput(run)).toBe('tick {"from":"ci"}')
}, 60_000)

test("a run past its job's timeout is stopped as timed out", async () => {
  await make("slow", `    await step("forever", () => Bun.sleep(60_000))`, { timeout_seconds: 1 })
  const run = await runner.startRun("slow", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.steps(run.id)).some((one) => one.step === "forever"))
  await Bun.sleep(1200)
  await runner.expire()
  const done = await jobs.run(run.id)
  expect(done?.status).toBe("cancelled")
  expect(done?.error).toBe("timed out after 1 seconds")
}, 30_000)

test("a cancelled child wakes the run that waits on it", async () => {
  await make("hang", `    await step("forever", () => Bun.sleep(60_000))`)
  await make(
    "waits-on-hang",
    `    const child = await run("hang", {})
    return await step("tell", () => child.status)`,
  )
  const parent = await runner.startRun("waits-on-hang", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.children(parent.id)).length === 1)
  const [child] = await jobs.children(parent.id)
  await eventually(async () => (await jobs.steps(child!.id)).some((one) => one.step === "forever"))
  await runner.cancel(child!.id)
  const done = await ended(parent.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(parent.id)).toBe("cancelled")
}, 60_000)

test("one at a time holds when starts come at once", async () => {
  await make("single", `    await step("hold", () => Bun.sleep(60_000))`, { one_at_a_time: true })
  const tries = await Promise.allSettled(
    [1, 2, 3].map(() => runner.startRun("single", { trigger_kind: "webhook" })),
  )
  const started = tries.filter((one) => one.status === "fulfilled")
  expect(started.length).toBe(1)
  for (const one of tries) {
    if (one.status === "rejected") expect(String(one.reason)).toContain("one at a time")
  }
  const run = (started[0] as PromiseFulfilledResult<{ id: string }>).value
  await runner.cancel(run.id)
}, 60_000)

test("a run_ended trigger never fires on its own job's runs", async () => {
  const clock = new JobClock(jobs, runner, (line) => lines.push(line))
  // Earlier tests' run ends, taken before the trigger is there to see them.
  await clock.tick()
  await make("after-any", `    return await step("note", () => input.job)`)
  await jobs.addTrigger("after-any", "event", { event: "run_ended" })
  await make("plain", `    return await step("x", () => 1)`)
  const first = await runner.startRun("plain", { trigger_kind: "manual" })
  await ended(first.id)
  await clock.tick()
  await eventually(async () => (await jobs.runs({ job: "after-any" })).length === 1)
  const [echo] = await jobs.runs({ job: "after-any" })
  await ended(echo!.id)
  expect(await jobs.runOutput(echo!.id)).toBe("plain")
  // Its own end is an event too, and it is passed over.
  await clock.tick()
  await clock.tick()
  expect((await jobs.runs({ job: "after-any" })).length).toBe(1)
}, 60_000)
