// Jobs' runs on DBOS (durable.ts), bots' jobs among them (jobs/bot-target.ts),
// with a real DBOS in the test's Postgres database. DBOS is one per process,
// so the file launches it once.
import { afterEach, afterAll, beforeAll, expect, test } from "bun:test"
import { sdkFolder, sdkPackage } from "../src/jobs/former-name.ts"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { type Harness, harness, world } from "../../chat/server/test/helpers.ts"
import type { ClaudeUpdates } from "../src/claude-updates.ts"
import { type DurableWork, startDurable } from "../src/durable.ts"
import { jobActions } from "../src/jobs/api.ts"
import { BotTargets, botJobName, migrateBotJobs, type Unmoved } from "../src/jobs/bot-target.ts"
import { HookLimiter, type HookDeps, serveBotJobHook } from "../src/jobs/hook.ts"
import { JobClock } from "../src/jobs/clock.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { JobStore } from "../src/jobs/store.ts"
import { migrateThrone } from "../src/schema.ts"

const OFFLINE = 60_000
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
let targets: BotTargets
/** What a watch's command answers, run by run, in place of the bot's folder (the journeys run it there). */
const watchResults: Array<{ exit_code: number; timed_out: boolean; output: string; ms: number }> =
  []
/** Holds a watch's command until it resolves, while set. */
let watchGate: ReturnType<typeof Promise.withResolvers<void>> | undefined
/** A secret's value as throne would serve it to a job's step. */
const secretValue = "s3cr3t-value-9f2"

beforeAll(async () => {
  h = await harness({ jobOfflineMs: OFFLINE })
  w = await world(h)
  const updates = { passAt: async () => false } as unknown as ClaudeUpdates
  await migrateThrone(h.store.db)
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
    botJobs: {
      fire: (run, due) => targets.fire(run, due),
      state: (run) => targets.state(run),
      online: (bot) => targets.online(bot),
    },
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
    updates,
    runner,
    log: (line) => lines.push(line),
  })
  runner.control = work.runs
  targets = new BotTargets({
    store: jobs,
    runner,
    chat: h.store.jobs,
    reach: async () =>
      ({
        runWatch: async () => {
          await watchGate?.promise
          return watchResults.shift() ?? { exit_code: 0, timed_out: false, output: "", ms: 1 }
        },
      }) as never,
    log: (line) => lines.push(line),
  })
  h.store.jobs.backend = targets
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

// ---- bots' jobs (jobs/bot-target.ts) ----------------------------------------

/** A run to its end, and what it answered. */
const settled = async (run: string) => {
  await eventually(async () => (await jobs.run(run))?.ended_at != null, 30_000)
  return { run: (await jobs.run(run))!, output: (await jobs.runOutput(run)) as any }
}

test("a run whose row was made as throne stopped begins when it is started again", async () => {
  const job = await jobs.create({
    name: "cut off",
    spec: {
      code: `import { job } from "throne/jobs"\nexport default job({ run: ({ input }) => input })`,
    },
    owner_kind: "person",
    owner: "you",
  })
  await runner.build(job.id, job.revision)
  const id = "run_push_cut-off"
  const begin = { id, job, revision: job.revision, trigger_kind: "push", input: { n: 1 } }
  expect((await jobs.beginRun(begin)).status).toBe("queued")
  await runner.startRun(job.id, { id, trigger_kind: "push", input: { n: 1 } })
  const { run, output } = await settled(id)
  expect(run.status).toBe("succeeded")
  expect(output).toEqual({ n: 1 })
  // Asked for once more, it is that run and not another.
  expect((await runner.startRun(job.id, { id, trigger_kind: "push" })).n).toBe(run.n)
  await jobs.remove(job.id)
})

test("a bot's job made with its own tool fires as runs, coalesced into one event until delivered", async () => {
  const made = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "brief",
    message: "Write the brief.",
    cron: "0 0 1 1 *",
    time_zone: "America/Los_Angeles",
  })
  expect(made.status).toBe(200)
  const id = made.json.job.id as string
  expect(made.json.job).toMatchObject({ name: "brief", created_by: "bot", webhook: false })
  expect(await jobs.get(id)).toMatchObject({
    name: botJobName("jess", "brief"),
    owner_kind: "bot",
    owner: "jess",
  })
  // Another bot sees none of it.
  expect((await h.call(w.other.token, "POST", "/bot/v1/job_list", {})).json.jobs).toEqual([])
  await seen()
  const first = await runner.startRun(id, { trigger_kind: "manual" })
  expect((await settled(first.id)).output).toMatchObject({ fired: "prompt", status: "queued" })
  const second = await runner.startRun(id, { trigger_kind: "manual" })
  await settled(second.id)
  const event = await h.claim(w.jess.token)
  expect(event?.meta).toMatchObject({
    event: "job",
    job: "brief",
    job_id: id,
    count: "2",
    trigger: "manual",
    time_zone: "America/Los_Angeles",
  })
  expect(event?.content).toBe("Write the brief.")
  await h.ack(w.jess.token, [event!.id])
  // Away: the firing is dropped, and its run fails saying so.
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  const away = await settled((await runner.startRun(id, { trigger_kind: "manual" })).id)
  expect(away.run.status).toBe("failed")
  expect(away.run.error).toContain("not connected")
  expect(away.output).toMatchObject({ status: "dropped_offline" })
  expect((await h.call(w.jess.token, "POST", "/bot/v1/job_list", {})).json.jobs[0]).toMatchObject({
    last_status: "dropped_offline",
    last_run_id: away.run.id,
  })
  // Throne fired it itself: no script was built or run for it.
  expect(existsSync(join(h.dir, "jobs", id))).toBe(false)
  expect((await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: "brief" })).status).toBe(
    200,
  )
  expect(await jobs.get(id)).toBeUndefined()
}, 60_000)

test("a webhook's run hands the bot its body, fenced, and names the run", async () => {
  const made = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "deploys",
    message: "A deploy happened.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
  })
  const id = made.json.job.id as string
  await seen()
  const run = await runner.startRun(id, { trigger_kind: "webhook", input: { sha: "abc123" } })
  await settled(run.id)
  const event = await h.claim(w.jess.token)
  expect(event?.meta).toMatchObject({ trigger: "webhook", run_id: run.id, webhook_payloads: "1" })
  expect(event?.content).toContain("A deploy happened.")
  expect(event?.content).toMatch(
    /<<<untrusted-webhook-data 1 received=\S+ fence=([0-9a-f]+)>>>\n\{"sha":"abc123"\}\n<<<end fence=\1>>>/,
  )
  await h.ack(w.jess.token, [event!.id])
  await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: id })
}, 60_000)

test("a watch is told only when it prints or fails, its failures damped, then its recovery", async () => {
  const job = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "disk",
    message: "Check the disk.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "df -h",
    timeout_seconds: 30,
  })
  const id = job.json.job.id as string
  await seen()
  const fire = async (result: { exit_code: number; timed_out?: boolean; output: string }) => {
    watchResults.push({ timed_out: false, ms: 3, ...result })
    return await settled((await runner.startRun(id, { trigger_kind: "manual" })).id)
  }
  const quiet = await fire({ exit_code: 0, output: "" })
  expect(quiet.run.status).toBe("succeeded")
  expect(quiet.output).toMatchObject({ fired: "watch", status: "silent", exit: 0, streak: 0 })
  expect(await h.claim(w.jess.token)).toBeNull()
  const broken = [
    await fire({ exit_code: 2, output: "no disk\n" }),
    await fire({ exit_code: 124, timed_out: true, output: "" }),
    await fire({ exit_code: 2, output: "still no disk\n" }),
  ]
  expect(broken.map((one) => [one.run.status, one.output.status, one.output.streak])).toEqual([
    ["failed", "failed", 1],
    ["failed", "timed_out", 2],
    ["failed", "failed", 3],
  ])
  await fire({ exit_code: 0, output: "disk back\n" })
  const told = await h.claim(w.jess.token)
  expect(told?.meta).toMatchObject({ watch: "true", job: "disk", count: "3" })
  const content = told!.content
  expect(content).toStartWith("Check the disk.\n\n[Chat: this job is a watch.")
  expect(content).toContain(
    "exit 2, FAILED (1st failure in a row; the next one you are told of is the 2nd)]",
  )
  expect(content).toContain(
    "exit 124, TIMED OUT after 30s and was killed (2nd failure in a row; the next one you are told of is the 4th)]",
  )
  expect(content).not.toContain("still no disk")
  expect(content).toContain("exit 0, RECOVERED after 3 failures in a row]")
  expect(content).toContain("disk back")
  await h.ack(w.jess.token, [told!.id])
  await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: id })
}, 90_000)

test("bots' chat jobs move to Jobs once: schedules, one-offs, watches and webhooks at their old addresses", async () => {
  const at = new Date().toISOString()
  const hash = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex")
  const later = Date.now() + 3600_000
  const once = Date.now() + 2 * 3600_000
  // The Job that mirrored one of them, with a run of its own.
  const mirror = await jobs.create({
    name: "jess.nightly",
    spec: {
      code: 'import { job } from "throne/jobs"\nexport default job({ run: (ctx) => ctx.botJob("j_nightly") })\n',
    },
    owner_kind: "bot",
    owner: "jess",
  })
  await jobs.addTrigger(mirror.id, "schedule", { cron: "0 3 * * *", time_zone: "UTC" })
  await jobs.beginRun({
    id: "run_mirrorold",
    job: mirror,
    revision: 1,
    trigger_kind: "schedule",
    input: null,
  })
  const row = (id: string, name: string, extra: Record<string, unknown>) => ({
    id,
    bot_id: w.jess.id,
    name,
    message: `${name} message`,
    cron: "0 3 * * *",
    once_at: null,
    time_zone: "America/New_York",
    enabled: 1,
    next_run: later,
    webhook_key_hash: null,
    legacy_hook: null,
    command: null,
    timeout_seconds: 120,
    created_by: "owner",
    lasso_job: null,
    created_at: at,
    updated_at: at,
    ...extra,
  })
  const rows = [
    row("j_nightly", "nightly", { lasso_job: mirror.id }),
    row("j_soon", "soon", { cron: "", once_at: once, next_run: once }),
    row("j_spent", "spent", { cron: "", once_at: Date.now() - 86400_000, next_run: null }),
    row("j_watch", "watch", { command: "df -h", timeout_seconds: 45, created_by: "bot" }),
    row("j_legacy", "legacy", {
      webhook_key_hash: hash("throne8-legacy-key"),
      legacy_hook: "jess/legacy",
    }),
    row("j_hooked", "hooked", { webhook_key_hash: hash("pwh_hooked_key") }),
    row("j_paused", "paused", { enabled: 0 }),
  ]
  for (const r of rows) {
    const keys = Object.keys(r)
    await h.store.db.run(
      `INSERT INTO chat_jobs (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
      ...Object.values(r),
    )
  }
  // One of them had a firing waiting for its bot.
  await h.store.db.run(
    `INSERT INTO chat_bot_events (bot_id, kind, job_id, body, count, state, created_at)
       VALUES (?, 'job', 'j_hooked', ?, 1, 'queued', ?)`,
    w.jess.id,
    JSON.stringify({
      triggers: ["webhook"],
      first_at: at,
      last_at: at,
      payloads: [{ at, text: "old body" }],
      omitted: 0,
    }),
    at,
  )
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(rows.length)
  // Once: a second start moves nothing.
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(0)
  const moved = await targets.list("jess")
  const by = (name: string) => moved.find((one) => one.name === name)!
  expect(moved.map((one) => one.name)).toEqual([
    "hooked",
    "legacy",
    "nightly",
    "paused",
    "soon",
    "spent",
    "watch",
  ])
  // The mirror is the job now: its id and its runs kept, one schedule, its next time carried.
  expect(by("nightly")).toMatchObject({
    id: mirror.id,
    cron: "0 3 * * *",
    time_zone: "America/New_York",
    next_run: new Date(later).toISOString(),
    last_run_id: "run_mirrorold",
  })
  expect(
    (await jobs.list())
      .find((one) => one.id === mirror.id)
      ?.triggers.filter((t) => t.kind === "schedule"),
  ).toHaveLength(1)
  expect(by("soon")).toMatchObject({
    once_at: new Date(once).toISOString(),
    done: false,
    next_run: new Date(once).toISOString(),
  })
  expect(by("spent")).toMatchObject({ done: true, enabled: true })
  expect(by("spent").next_run).toBeUndefined()
  expect(by("watch")).toMatchObject({
    command: "df -h",
    timeout_seconds: 45,
    created_by: "bot",
    webhook: false,
  })
  expect(by("paused")).toMatchObject({ enabled: false })
  expect(by("legacy")).toMatchObject({ webhook: true, legacy_path: "/hooks/bots/jess/legacy" })
  expect(by("hooked")).toMatchObject({ webhook: true, legacy_path: "/hooks/jobs/j_hooked" })
  // Their old addresses answer their old keys, and nothing else.
  expect((await jobs.botWebhook("/hooks/bots/jess/legacy", "throne8-legacy-key"))?.job_id).toBe(
    by("legacy").id,
  )
  expect((await jobs.botWebhook("/hooks/jobs/j_hooked", "pwh_hooked_key"))?.job_id).toBe(
    by("hooked").id,
  )
  expect(await jobs.botWebhook("/hooks/jobs/j_hooked", "pwh_other")).toBeUndefined()
  // What waited for the bot is the new job's, and reads as before.
  await seen()
  const waiting = await h.claim(w.jess.token)
  expect(waiting?.meta).toMatchObject({
    job: "hooked",
    job_id: by("hooked").id,
    trigger: "webhook",
  })
  expect(waiting?.content).toContain("old body")
  await h.ack(w.jess.token, [waiting!.id])
  for (const one of moved) await targets.remove("jess", one.id)
}, 60_000)

/** A chat_jobs row as production has them, with what a test changes of it. */
const chatRow = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  bot_id: w.jess.id,
  name,
  message: `${name} message`,
  cron: "0 3 * * *",
  once_at: null,
  time_zone: "UTC",
  enabled: 1,
  next_run: Date.now() + 3600_000,
  webhook_key_hash: null,
  legacy_hook: null,
  command: null,
  timeout_seconds: 120,
  created_by: "owner",
  lasso_job: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...extra,
})
const insertChat = (row: Record<string, unknown>) =>
  h.store.db.run(
    `INSERT INTO chat_jobs (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
    ...(Object.values(row) as string[]),
  )
const keyHash = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex")

/** What the release before the move does to a chat job's Job (its bot-jobs.ts). */
const mirrorCode = (id: string) =>
  `import { job } from "throne/jobs"\n\nexport default job({ run: (ctx) => ctx.botJob("${id}") })\n`
const mirrorOf = async (id: string, name: string, enabled: boolean) => {
  const job = await jobs.create({
    name: `jess.${name}`,
    spec: { code: mirrorCode(id), settings: { one_at_a_time: true, timeout_seconds: 300 } },
    enabled,
    owner_kind: "bot",
    owner: "jess",
  })
  await h.store.db.run("UPDATE chat_jobs SET lasso_job = ? WHERE id = ?", job.id, id)
  return job
}

const hookDeps = (): HookDeps => ({ store: jobs, runner, limiter: new HookLimiter() })
const post = async (path: string, key: string, body: string) => {
  const url = new URL(`http://throne${path}`)
  const answer = await serveBotJobHook(
    new Request(url, { method: "POST", headers: { authorization: `Bearer ${key}` }, body }),
    url,
    hookDeps(),
  )
  return { status: answer?.status, json: (await answer?.json()) as any }
}

/** Claims and acks every event waiting, and answers them. */
const drain = async () => {
  const taken = []
  for (;;) {
    const one = await h.claim(w.jess.token)
    if (!one) return taken
    taken.push(one)
    await h.ack(w.jess.token, [one.id])
  }
}

const clearJobs = async () => {
  await targets.removeBot("jess")
  await h.store.db.run("DELETE FROM chat_jobs")
  await h.store.db.run("DELETE FROM job_bot_moves")
  await drain()
}

const tool = (name: string, args: Record<string, unknown>) =>
  h.call(w.jess.token, "POST", `/bot/v1/${name}`, args)

test("a webhook job turned off in chat keeps firing after the move, bursts and all, its schedule off", async () => {
  await insertChat(
    chatRow("j_mail", "mail", {
      cron: "0 0 1 1 *",
      enabled: 0,
      next_run: Date.now() + 86400_000,
      webhook_key_hash: keyHash("pwh_mail_key"),
      legacy_hook: "jess/mail",
    }),
  )
  await mirrorOf("j_mail", "mail", false)
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(1)
  const [job] = await targets.list("jess")
  expect(job).toMatchObject({ enabled: false, webhook: true })
  expect(job!.next_run).toBeUndefined()
  expect(await jobs.due(Date.now() + 400 * 86400_000)).toEqual([])
  // Away: the sender is told to try again, as chat told it.
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  expect((await post("/hooks/bots/jess/mail", "pwh_mail_key", "{}")).status).toBe(409)
  await seen()
  // A burst past the one-at-a-time and the rate limit: none refused, none lost.
  const burst = await Promise.all(
    Array.from({ length: 20 }, (_, n) =>
      post("/hooks/bots/jess/mail", "pwh_mail_key", `mail ${n}`),
    ),
  )
  expect(burst.map((one) => one.status)).toEqual(Array.from({ length: 20 }, () => 202))
  for (const one of burst) await settled(one.json.run_id)
  const events = await drain()
  expect(events).toHaveLength(1)
  expect(events[0]!.meta.webhook_payloads).toBe("20")
  for (let n = 0; n < 25; n++) {
    const more = await post("/hooks/bots/jess/mail", "pwh_mail_key", "again")
    expect(more.status).toBe(202)
    await settled(more.json.run_id)
  }
  await drain()
  // Editing it leaves the webhook on, and turning it on starts its schedule.
  expect((await tool("job_update", { job: "j_mail", message: "Read the mail." })).status).toBe(200)
  expect((await post("/hooks/bots/jess/mail", "pwh_mail_key", "x")).status).toBe(202)
  const on = await tool("job_update", { job: "mail", enabled: true })
  expect(on.json.job).toMatchObject({ enabled: true })
  expect(on.json.job.next_run).toBeDefined()
  const off = await tool("job_update", { job: "mail", enabled: false })
  expect(off.json.job).toMatchObject({ enabled: false, webhook: true })
  const run = await post("/hooks/bots/jess/mail", "pwh_mail_key", "x")
  expect(run.status).toBe(202)
  await settled(run.json.run_id)
  await clearJobs()
}, 120_000)

test("a fired one-off is armed again by a new time, and an old chat id still names its job", async () => {
  await insertChat(
    chatRow("j_fired", "fired", { cron: "", once_at: Date.now() - 86400_000, next_run: null }),
  )
  await mirrorOf("j_fired", "fired", false)
  await migrateBotJobs(h.store.db, jobs, () => {})
  expect((await targets.list("jess"))[0]).toMatchObject({ done: true, enabled: true })
  const at = new Date(Date.now() + 3600_000).toISOString()
  const armed = await tool("job_update", { job: "j_fired", once_at: at })
  expect(armed.json.job).toMatchObject({ done: false, enabled: true, next_run: at })
  expect(await jobs.due(Date.parse(at) + 1000)).toHaveLength(1)
  expect((await tool("job_delete", { job: "j_fired" })).status).toBe(200)
  expect(await targets.list("jess")).toEqual([])
  await clearJobs()
}, 60_000)

test("saving a bot job in Jobs keeps its bot", async () => {
  const made = await tool("job_create", {
    name: "gauge",
    message: "Read it.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "df -h",
  })
  const id = made.json.job.id as string
  const bot = (await jobs.must(id)).spec.bot
  const update = jobActions({ store: jobs, runner }).find((one) => one.name === "update_job")!
  const save = (args: Record<string, unknown>) =>
    (update.run as (args: unknown) => Promise<unknown>)({ job: id, ...args })
  const code = (await jobs.must(id)).spec.code
  await save({ code, settings: { retries: 2 } })
  await save({ ui: { html: "<p>gauge</p>" } })
  await save({ code, dependencies: {} })
  expect((await jobs.must(id)).spec).toMatchObject({ bot, settings: { retries: 2 } })
  await expect(save({ code: "export default 1" })).rejects.toThrow("fires its bot")
  // And the bot's own change keeps what was set here.
  await tool("job_update", { job: id, message: "Read it again." })
  expect((await jobs.must(id)).spec).toMatchObject({
    settings: { retries: 2 },
    ui: { html: "<p>gauge</p>" },
  })
  await clearJobs()
}, 60_000)

test("an agent writes a job in files, edits it, and a change that does not build leaves it be", async () => {
  const actions = jobActions({ store: jobs, runner })
  const act = async <T = any>(name: string, args: Record<string, unknown>): Promise<T> =>
    (await (actions.find((one) => one.name === name)!.run as (args: unknown) => unknown)(args)) as T
  const main = `import { job } from "throne/jobs"
import { greet } from "./lib/greet.ts"
export default job({ run: () => { console.log("one\\ntwo\\n" + greet("Ada")) } })
`
  const greet = 'export const greet = (name: string) => "Hello " + name\n'
  const files = { "main.ts": main, "lib/greet.ts": greet }
  // A check answers and keeps nothing.
  const checked = await act("create_job", { name: "files", files, check: true })
  expect(checked).toEqual({ check: { ok: true } })
  await expect(jobs.must("files")).rejects.toThrow("no job files")
  const lost = await act("create_job", { name: "files", code: main, check: true })
  expect(lost.check).toMatchObject({ ok: false, error: expect.stringContaining("./lib/greet.ts") })

  const made = await act("create_job", { name: "files", files })
  expect(made.job).toMatchObject({ revision: 1, build: { ok: true } })
  const said = async () => {
    const { run } = await act("run_job", { job: "files" })
    for (let n = 0; n < 200 && (await jobs.run(run.id))?.ended_at === null; n++) await Bun.sleep(50)
    expect((await jobs.run(run.id))?.status).toBe("succeeded")
    return (await act("read_run_log", { run: "files", tail: 1 })).log
  }
  expect(await said()).toBe("Hello Ada")

  // One edit; the other file stays.
  const edit = { file: "lib/greet.ts", old: "Hello", new: "Bye $&" }
  const edited = await act("update_job", { job: "files", edits: [edit], revision: 1 })
  expect(edited.job).toMatchObject({ revision: 2, spec: { code: main } })
  expect(await said()).toBe("Bye $& Ada")
  // Written against the revision before: someone else's change is not lost.
  await expect(act("update_job", { job: "files", code: main, revision: 1 })).rejects.toThrow(
    "at revision 2, not 1",
  )
  await expect(
    act("update_job", { job: "files", edits: [{ old: "nowhere", new: "" }] }),
  ).rejects.toThrow("0 times, not once")

  // What does not build is answered with why, and is nowhere after.
  const broken = await act("update_job", {
    job: "files",
    files: { "lib/greet.ts": null },
    enabled: false,
  })
  expect(broken.rejected.error).toContain("greet")
  expect(broken.job).toMatchObject({ revision: 2, enabled: true })
  expect(await said()).toBe("Bye $& Ada")

  const restored = await act("restore_job_revision", { job: "files", revision: 1 })
  expect(restored.job.revision).toBe(3)
  expect(await said()).toBe("Hello Ada")
  const { revisions } = await act("list_job_revisions", { job: "files" })
  expect(revisions.map((one: any) => [one.revision, one.ok, one.live])).toEqual([
    [3, true, true],
    [2, true, false],
    [1, true, false],
  ])

  // A name that is taken changes nothing else.
  await act("create_job", { name: "taken" })
  await expect(
    act("update_job", { job: "files", name: "taken", code: "export default 1" }),
  ).rejects.toThrow("already named")
  expect((await jobs.must("files")).revision).toBe(3)
  await jobs.remove("taken")
  await expect(
    act("update_job", { job: "files", files: { lib: "x", "lib/b.ts": "1" } }),
  ).rejects.toThrow("both a file and a folder")

  for (const path of [
    "../out.ts",
    "/etc/x.ts",
    "a/../../b.ts",
    "package.json",
    "node_modules/a.ts",
  ])
    await expect(act("update_job", { job: "files", files: { [path]: "1" } })).rejects.toThrow(path)
  await expect(
    act("update_job", { job: "files", files: { "lib/z.ts": 'import "left-pad"' } }),
  ).rejects.toThrow("no npm packages: left-pad")
  await jobs.remove("files")
}, 60_000)

test("jobs an older release took back are moved again, firing once", async () => {
  const later = Date.now() + 3600_000
  await insertChat(
    chatRow("j_back", "back", { next_run: later, webhook_key_hash: keyHash("pwh_back") }),
  )
  await insertChat(chatRow("j_new", "new", { next_run: later }))
  await mirrorOf("j_back", "back", true)
  await migrateBotJobs(h.store.db, jobs, () => {})
  const moved = await targets.list("jess")
  // The older release: it mirrors onto the Job each chat row names, over its spec and schedule.
  const linked = await h.store.db.all<{ id: string; lasso_job: string }>(
    "SELECT id, lasso_job FROM chat_jobs",
  )
  expect(linked.map((one) => one.lasso_job).toSorted()).toEqual(
    moved.map((one) => one.id).toSorted(),
  )
  for (const row of linked) {
    await jobs.update(row.lasso_job, { spec: { code: mirrorCode(row.id) }, enabled: true })
    await h.store.db.run(
      "DELETE FROM job_triggers WHERE job_id = ? AND kind = 'schedule'",
      row.lasso_job,
    )
    await jobs.addTrigger(row.lasso_job, "schedule", { cron: "0 3 * * *", time_zone: "UTC" })
  }
  await h.store.db.run(
    "UPDATE chat_jobs SET message = 'changed there', next_run = ? WHERE id = 'j_new'",
    later + 60_000,
  )
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(2)
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(0)
  const again = await targets.list("jess")
  expect(again.map((one) => one.id)).toEqual(moved.map((one) => one.id))
  expect(again.find((one) => one.name === "new")).toMatchObject({
    message: "changed there",
    next_run: new Date(later + 60_000).toISOString(),
  })
  for (const one of await jobs.list()) {
    const kinds = one.triggers.map((t) => t.kind).toSorted()
    expect(kinds.filter((k) => k === "schedule")).toHaveLength(1)
    expect(kinds.filter((k) => k === "webhook").length).toBeLessThanOrEqual(1)
  }
  expect((await jobs.botWebhook("/hooks/jobs/j_back", "pwh_back"))?.job_id).toBe(
    again.find((one) => one.name === "back")!.id,
  )
  // Deleted here, it does not come back with that release.
  await targets.remove("jess", "new")
  expect(await h.store.db.all("SELECT id FROM chat_jobs")).toEqual([{ id: "j_back" }])
  await clearJobs()
}, 60_000)

test("a chat job that cannot be moved is told and tried again, and the rest move", async () => {
  await insertChat(chatRow("j_bad", "bad", { message: "", created_at: "2000-01-01" }))
  await insertChat(chatRow("j_good", "good"))
  const told: Unmoved[] = []
  const tell = async (one: Unmoved) => void told.push(one)
  expect(await migrateBotJobs(h.store.db, jobs, () => {}, Date.now, tell)).toBe(1)
  expect(told).toMatchObject([{ chat_job: "j_bad", bot: "jess", name: "bad" }])
  expect((await targets.list("jess")).map((one) => one.name)).toEqual(["good"])
  await h.store.db.run("UPDATE chat_jobs SET message = 'fixed' WHERE id = 'j_bad'")
  expect(await migrateBotJobs(h.store.db, jobs, () => {}, Date.now, tell)).toBe(1)
  await clearJobs()
}, 60_000)

test("a one-off waiting for its bot at the move still fires, from its new schedule", async () => {
  const at = Date.now() - 60_000
  await insertChat(chatRow("j_wait", "wait", { cron: "", once_at: at, next_run: at }))
  const mirror = await mirrorOf("j_wait", "wait", true)
  await jobs.beginRun({
    id: "run_waiting",
    job: mirror,
    revision: 1,
    trigger_kind: "schedule",
    input: null,
  })
  await migrateBotJobs(h.store.db, jobs, () => {})
  expect((await jobs.run("run_waiting"))?.status).toBe("cancelled")
  await seen()
  await new JobClock(jobs, runner, () => {}).tick()
  await eventually(async () => (await jobs.runs({ job: mirror.id }))[0]?.status === "succeeded")
  expect((await drain()).map((one) => one.meta.job)).toEqual(["wait"])
  await clearJobs()
}, 60_000)

test("a run by hand begun on a mirror's revision fires the bot job it is now", async () => {
  await insertChat(chatRow("j_hand", "hand"))
  const mirror = await mirrorOf("j_hand", "hand", true)
  await jobs.beginRun({
    id: "run_byhand",
    job: mirror,
    revision: 1,
    trigger_kind: "manual",
    input: null,
  })
  await migrateBotJobs(h.store.db, jobs, () => {})
  await seen()
  expect(await targets.fire("run_byhand", null)).toMatchObject({ fired: "prompt" })
  await jobs.markRun("run_byhand", "succeeded")
  await clearJobs()
}, 60_000)

test("a one-off whose bot is away waits, its run asleep, and fires once the bot is back", async () => {
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  const id = (
    await tool("job_create", {
      name: "later",
      message: "Now.",
      once_at: new Date(Date.now() + 1500).toISOString(),
      time_zone: "UTC",
    })
  ).json.job.id as string
  await Bun.sleep(1600)
  await new JobClock(jobs, runner, () => {}).tick()
  const [run] = await jobs.runs({ job: id })
  await eventually(async () => (await jobs.run(run!.id))?.status === "waiting")
  await seen()
  // Its next look, 30 seconds on, comes now.
  await h.store.db.run(
    "UPDATE job_run_steps SET wake_at = ? WHERE run_id = ? AND status = 'waiting'",
    Date.now() - 1,
    run!.id,
  )
  await work.runs.wake(run!.id)
  expect((await settled(run!.id)).output).toMatchObject({ fired: "prompt", status: "queued" })
  expect((await jobs.steps(run!.id)).map((one) => one.step)).toEqual([
    "bot job",
    "sleep 30s",
    "bot job#2",
  ])
  expect((await drain()).map((one) => one.meta.job)).toEqual(["later"])
  await clearJobs()
}, 60_000)

test("a watch's run begun by a script before a restart is finished without firing again", async () => {
  await seen()
  const id = (
    await tool("job_create", {
      name: "tide",
      message: "Tide.",
      cron: "0 0 1 1 *",
      time_zone: "UTC",
      command: "tide",
    })
  ).json.job.id as string
  const job = await jobs.must(id)
  const run = "run_cutoff"
  await jobs.beginRun({ id: run, job, revision: 1, trigger_kind: "manual", input: null })
  await jobs.stepStarted(run, "bot job", 1)
  await jobs.stepEnded(run, "bot job", 1, {
    status: "succeeded",
    output: { fired: "watch", watch_run: run },
  })
  await jobs.stepStarted(run, "bot job ended", 1)
  watchResults.push({ exit_code: 0, timed_out: false, output: "high\n", ms: 2 })
  await work.runs.start(run, { job: id, revision: 1, trigger_kind: "manual", input: null })
  const done = await settled(run)
  expect(done.run.status).toBe("succeeded")
  expect(done.output).toMatchObject({ fired: "watch", status: "output", exit: 0 })
  expect((await jobs.steps(run)).filter((one) => one.step === "bot job")).toHaveLength(1)
  expect(await drain()).toHaveLength(1)
  await clearJobs()
}, 60_000)

test("cancelling a watch's run ends it while its command goes on", async () => {
  await seen()
  const id = (
    await tool("job_create", {
      name: "slow",
      message: "Slow.",
      cron: "0 0 1 1 *",
      time_zone: "UTC",
      command: "sleep 60",
    })
  ).json.job.id as string
  watchGate = Promise.withResolvers<void>()
  const run = await runner.startRun(id, { trigger_kind: "manual" })
  await eventually(async () =>
    (await jobs.steps(run.id)).some((one) => one.step === "bot job ended"),
  )
  expect((await runner.cancel(run.id)).status).toBe("cancelled")
  // The watch runs one at a time: the next is not refused.
  const next = await runner.startRun(id, { trigger_kind: "manual" })
  watchGate.resolve()
  watchGate = undefined
  expect((await settled(next.id)).run.status).toBe("succeeded")
  await Bun.sleep(800)
  expect((await jobs.run(run.id))?.status).toBe("cancelled")
  await clearJobs()
}, 60_000)

test("a deleted chat bot takes its jobs with it", async () => {
  await h.store.addBot("gone")
  const id = (await h.store.botByName("gone")).id
  await h.store.jobs.create(
    id,
    { name: "n", message: "m", cron: "0 3 * * *", time_zone: "UTC" },
    "bot",
  )
  expect(await jobs.list()).toHaveLength(1)
  await h.store.deleteBot("gone")
  expect(await jobs.list()).toEqual([])
}, 60_000)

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

const script = (body: string) => `import { job } from "throne/jobs"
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

test("a script's steps run, side by side when awaited together, a secret cut out of what throne keeps", async () => {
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
  // The run's end is kept just after its row says it ended.
  await eventually(async () =>
    (await jobs.pendingEvents()).some(
      (one) => one.event === "run_ended" && one.fields.run === run.id,
    ),
  )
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

test("branches side by side share step names, and each finds its own answers on a replay", async () => {
  const marker = `${h.dir}/branches`
  // Each branch's steps have the same names; which finishes first changes from
  // step to step. A sleep in each stops the script, so its replay answers all
  // that came before at once.
  await make(
    "branches",
    `    const wait = { a: [250, 10, 120], b: [10, 200, 20], c: [120, 60, 10] }
    const branch = async (id) => {
      const got = []
      for (let i = 0; i < 3; i++) {
        const loaded = await step("load", async () => {
          appendFileSync(${JSON.stringify(marker)}, id + i + "\\n")
          await Bun.sleep(wait[id][i])
          return id + i
        })
        got.push(await step("save", () => loaded + "!"))
        if (i === 1) await sleep("1s")
      }
      return got.join(" ")
    }
    return await Promise.all(["a", "b", "c"].map(branch))`,
  )
  const run = await runner.startRun("branches", { trigger_kind: "manual" })
  const done = await ended(run.id)
  expect(done.error).toBeNull()
  const want = ["a", "b", "c"].map((id) => `${id}0! ${id}1! ${id}2!`)
  expect(await jobs.runOutput(run.id)).toEqual(want)
  expect(times(marker)).toBe(9)
  const steps = await jobs.steps(run.id)
  // The order they finished in is not the order they are written in.
  expect(steps.find((one) => one.step === "save")!.output).toBe("b0!")

  // Again from any step: what came before it is kept, and each branch still finds its own.
  await Promise.all(
    steps
      .filter((one) => one.kind === "step")
      .map(async ({ step: from }) => {
        const again = await runner.retry(run.id, from)
        expect((await ended(again.id)).error).toBeNull()
        expect({ from, output: await jobs.runOutput(again.id) }).toEqual({ from, output: want })
      }),
  )
  // No replay waited for a step it never asked for.
  expect(await jobs.readLog(run.id, "run")).not.toContain("did not ask in time")
}, 120_000)

test("map runs however many items a step found, so many at a time, each finding its own on a replay", async () => {
  const marker = `${h.dir}/mapped`
  await make(
    "fan-out",
    `    const found = await step("list", () => Array.from({ length: input.count }, (_, i) => i))
    let going = 0
    let most = 0
    const out = await ctx.map(found, async (item, index) => {
      most = Math.max(most, ++going)
      const got = await step("fetch", async () => {
        appendFileSync(${JSON.stringify(marker)}, item + "\\n")
        await Bun.sleep((item * 7) % 5)
        return item
      })
      const saved = await step("save", () => got * 2)
      going--
      if (index === 0) await sleep("1s")
      return saved
    }, { concurrency: 25, max: 1000 })
    if (out.some((one, i) => one !== i * 2)) throw new Error("an item got another's answer")
    await sleep("1s")
    return { count: out.length, most }`,
  )
  const start = async (count: number) => {
    const run = await runner.startRun("fan-out", { trigger_kind: "manual", input: { count } })
    const done = await ended(run.id)
    return { error: done.error, output: await jobs.runOutput(run.id), id: run.id }
  }
  const many = await start(400)
  expect(many.error).toBeNull()
  expect(many.output).toEqual({ count: 400, most: 25 })
  expect(times(marker)).toBe(400)
  expect((await jobs.readLog(many.id, "run")) ?? "").not.toContain("did not ask in time")
  expect((await start(0)).output).toEqual({ count: 0, most: 0 })
  expect((await start(1001)).error).toBe("map: 1001 items, more than its max of 1000")
  expect(times(marker)).toBe(400)
}, 60_000)

test("map stops starting items once one fails, and maps a job over items too", async () => {
  const marker = `${h.dir}/map-failed`
  await make(
    "fails-third",
    `    await ctx.map([0, 1, 2, 3, 4, 5], (i) => step("one", () => {
      appendFileSync(${JSON.stringify(marker)}, i + "\\n")
      if (i === 2) throw new Error("no third")
    }), { concurrency: 1 })`,
  )
  const failed = await runner.startRun("fails-third", { trigger_kind: "manual" })
  expect((await ended(failed.id)).error).toBe("no third")
  expect(times(marker)).toBe(3)
  await make("treble", `    return await step("thrice", () => input * 3)`)
  await make(
    "trebles",
    `    return (await ctx.map("treble", [1, 2, 3], { concurrency: 2 })).map((one) => one.output)`,
  )
  const run = await runner.startRun("trebles", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual([3, 6, 9])
}, 60_000)

test("a branch's own work between steps, quicker on a replay, does not mix it up with another", async () => {
  // The first pass works long in the first item and not in the last; every later pass the other way.
  const passes = `${h.dir}/passes`
  await make(
    "own-work",
    `    appendFileSync(${JSON.stringify(passes)}, "x\\n")
    const again = readFileSync(${JSON.stringify(passes)}, "utf8").length > 2
    const work = (i) => Bun.sleep((again ? i : 3 - i) * 25)
    const both = async (i) => {
      const loaded = await step("load", () => i)
      await work(i)
      const saved = await step("save", () => loaded * 10)
      await work(i)
      return [saved, (await run("tenfold", saved)).output]
    }
    const all = await Promise.all([0, 1, 2, 3].map(both))
    const mapped = await ctx.map([0, 1, 2, 3], async (i) => {
      await work(i)
      return await both(i)
    }, { concurrency: 3 })
    const inside = await step("inside", () => ctx.map([0, 1, 2], async (i) => {
      await work(i)
      return await step("load", () => i)
    }))
    await sleep("1s")
    return { all, mapped, inside, after: await step("load", () => "after") }`.replace(
      "appendFileSync(",
      'const { readFileSync } = await import("node:fs"); appendFileSync(',
    ),
  )
  await make("tenfold", `    return await step("times", () => input * 10)`)
  const first = await runner.startRun("own-work", { trigger_kind: "manual" })
  expect((await ended(first.id)).error).toBeNull()
  const each = [0, 1, 2, 3].map((i) => [i * 10, i * 100])
  const want = { all: each, mapped: each, inside: [0, 1, 2], after: "after" }
  expect(await jobs.runOutput(first.id)).toEqual(want)
  const steps = await jobs.steps(first.id)
  expect(steps.filter((one) => one.step.startsWith("save")).length).toBe(8)

  // Picked up near its end, finished child runs are not started again.
  const last = steps.filter((one) => one.step.startsWith("load")).at(-1)!
  const runs = async () => (await jobs.runs({ job: "tenfold", limit: 100 })).length
  const before = await runs()
  const again = await runner.retry(first.id, last.step)
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual(want)
  expect(await runs()).toBe(before)
  expect(await jobs.readLog(again.id, "run")).not.toContain("did not ask in time")
}, 60_000)

test("a run begun before throne kept its calls' order and places goes on after", async () => {
  const marker = `${h.dir}/upgraded`
  await make(
    "upgraded",
    `    const mark = (name) => step(name, () => { appendFileSync(${JSON.stringify(marker)}, name + "\\n"); return name })
    const before = [await mark("one"), await mark("one"), ...(await Promise.all([mark("a"), mark("b")]))]
    await sleep("2s")
    const between = await mark("one")
    await sleep("1s")
    return [...before, between, await mark("one")]`,
  )
  const run = await runner.startRun("upgraded", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  await h.store.db.run(
    "UPDATE job_run_steps SET call_id = NULL, began_seq = NULL, ended_seq = NULL WHERE run_id = ?",
    run.id,
  )
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual(["one", "one", "a", "b", "one", "one"])
  expect(times(marker)).toBe(6)
  expect((await jobs.readLog(run.id, "run")) ?? "").not.toContain("did not ask in time")
}, 60_000)

test("a retry gives a branch that had no answer yet its own, not its neighbour's", async () => {
  // Branch 0 fails while branch 1 is still at its first page, which has branch 0's steps' name.
  const flag = `${h.dir}/pages-ok`
  await make(
    "pages",
    `    const ok = existsSync(${JSON.stringify(flag)})
    return await Promise.all([0, 1].map(async (i) => {
      const one = await step("page", async () => { if (i === 1 && !ok) await Bun.sleep(5000); return "b" + i + "p1" })
      const two = await step("page", () => "b" + i + "p2")
      return await step("save " + i, () => { if (!ok) throw new Error("not yet"); return one + two })
    }))`,
  )
  const run = await runner.startRun("pages", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("not yet")
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "save 0")
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual(["b0p1b0p2", "b1p1b1p2"])
}, 60_000)

test("a retried run whose steps answer otherwise runs each of its steps once", async () => {
  const marker = `${h.dir}/fresh`
  await make(
    "stale-then-fresh",
    `    const fresh = await step("check", () => existsSync(${JSON.stringify(marker)}))
    if (!fresh) await step("refresh", () => 0)
    const page = (n) => step("page", () => { appendFileSync(${JSON.stringify(marker)}, n + "\\n"); return n })
    const one = await page(1)
    if (fresh) await sleep("1s")
    const two = await page(2)
    await step("save", () => { if (!fresh) throw new Error("stale") })
    return [one, two]`,
  )
  const run = await runner.startRun("stale-then-fresh", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("stale")
  expect(times(marker)).toBe(2)
  const again = await runner.retry(run.id)
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual([1, 2])
  expect(times(marker)).toBe(4)
  expect((await jobs.readLog(again.id, "run")) ?? "").not.toContain("did not ask in time")
}, 60_000)

test("a retry keeps caught failures that read the same as the one that ended the run", async () => {
  const marker = `${h.dir}/same-words`
  const flag = `${h.dir}/same-words-ok`
  await make(
    "same-words",
    `    for (let tries = 1; ; tries++) {
      try {
        return await step("fetch", () => {
          appendFileSync(${JSON.stringify(marker)}, "x\\n")
          if (!existsSync(${JSON.stringify(flag)})) throw new Error("HTTP 500")
          return tries
        })
      } catch (error) { if (tries === 3) throw error }
    }`,
  )
  const run = await runner.startRun("same-words", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("HTTP 500")
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "fetch#3")
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toBe(3)
  expect(times(marker)).toBe(4)
}, 60_000)

test("a retry from a step keeps a failure the script went on from, not the one that ended the run", async () => {
  const marker = `${h.dir}/kept-failures`
  const flag = `${h.dir}/fixed`
  await make(
    "went-on",
    `    const caught = await step("caught", () => {
      appendFileSync(${JSON.stringify(marker)}, "x\\n")
      throw new Error("went on from")
    }).catch(() => "caught")
    await step("next", () => 1)
    await step("ends it", () => { if (!existsSync(${JSON.stringify(flag)})) throw new Error("ended it") })
    return caught`,
  )
  const run = await runner.startRun("went-on", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("ended it")
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "ends it")
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toBe("caught")
  expect(times(marker)).toBe(1)
}, 60_000)

test("a branch goes on with its steps while another sleeps", async () => {
  await make(
    "one-sleeps",
    `    await Promise.all([
      sleep("3s"),
      (async () => { for (let i = 0; i < 4; i++) await step("tick", () => i) })(),
    ])`,
  )
  const run = await runner.startRun("one-sleeps", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("succeeded")
  const steps = await jobs.steps(run.id)
  const slept = steps.find((one) => one.kind === "sleep")!
  const ticks = steps.filter((one) => one.kind === "step")
  expect(ticks.map((one) => one.output)).toEqual([0, 1, 2, 3])
  expect(Math.max(...ticks.map((one) => one.ended_at!))).toBeLessThan(slept.wake_at!)
}, 60_000)

test("a name said twice, inside a step, or after a caught failure still finds its own answer", async () => {
  await make(
    "names",
    `    const long = "x".repeat(250)
    const got = [
      await step("save", () => 1),
      await step("save#2", () => 2),
      await step("save", () => 3),
      await step(long, () => 4),
      await step(long, () => 5),
      await step("outer", () => step("inner", () => 6)),
      await step("inner", () => 7),
      await run("no such job").catch((error) => error.message),
      await step("save", () => { throw new Error("eight") }).catch((error) => String(error.message).includes("eight")),
      await step("save", () => 9),
    ]
    await sleep("1s")
    return [...got, await step("save", () => 10)]`,
  )
  const run = await runner.startRun("names", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  const output = (await jobs.runOutput(run.id)) as unknown[]
  expect(output[7]).toContain("no such job")
  expect(output.toSpliced(7, 1)).toEqual([1, 2, 3, 4, 5, 6, 7, true, 9, 10])
  expect(await jobs.readLog(run.id, "run")).not.toContain("did not ask in time")
}, 60_000)

test("a replay that takes another path says so, and runs nothing again", async () => {
  const marker = `${h.dir}/other-path`
  // One call left out on the replays, one made only on them, and branches after both.
  await make(
    "wanders",
    `    const mark = (name) => step(name, () => { appendFileSync(${JSON.stringify(marker)}, name + "\\n"); return name })
    const first = !existsSync(${JSON.stringify(marker)})
    if (first) await mark("only first")
    const kept = [await mark("kept")]
    if (!first) await mark("only later")
    kept.push(await mark("then"), await mark("kept"))
    kept.push(...await Promise.all(["a", "b"].map(async (i) => (await mark("load")) + await mark(i))))
    await sleep("1s")
    return kept`,
  )
  const run = await runner.startRun("wanders", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toEqual(["kept", "then", "kept", "loada", "loadb"])
  expect(readFileSync(marker, "utf8").trim().split("\n").toSorted()).toEqual([
    "a",
    "b",
    "kept",
    "kept",
    "load",
    "load",
    "only first",
    "only later",
    "then",
  ])
  expect(await jobs.readLog(run.id, "run")).toContain("did not ask in time for only first:")
}, 60_000)

test("a branch cut off before a step does not take another branch's answer for it", async () => {
  // As a restart leaves them: every other branch has saved, and one has not.
  await make(
    "one-behind",
    `    const each = async (i) => {
      const loaded = await step("load", () => i)
      await Bun.sleep((3 - i) * 20)
      return await step("save", () => loaded * 10)
    }
    const all = await Promise.all([0, 1, 2, 3].map(each))
    await sleep("1500ms")
    return all`,
  )
  for (const behind of [0, 10, 30]) {
    const run = await runner.startRun("one-behind", { trigger_kind: "manual" })
    await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
    await h.store.db.run(
      "DELETE FROM job_run_steps WHERE run_id = ? AND step LIKE 'save%' AND output = ?::jsonb",
      run.id,
      String(behind),
    )
    expect((await ended(run.id)).error).toBeNull()
    expect(await jobs.runOutput(run.id)).toEqual([0, 10, 20, 30])
  }
}, 60_000)

test("a job built by an older throne runs on this one's SDK", async () => {
  const job = await make("older", `    return await step("one", () => 1)`)
  expect((await runner.build(job.id, job.revision)).ok).toBe(true)
  const folder = join(h.dir, "jobs", job.id, `r${job.revision}`)
  const files = [`${sdkFolder}/jobs.ts`, `node_modules/${sdkPackage}/jobs.ts`].map((at) =>
    join(folder, at),
  )
  for (const file of files) {
    rmSync(file)
    await Bun.write(
      file,
      "export const job = (it) => it\nexport const __start = () => process.exit(9)\n",
    )
  }
  const run = await runner.startRun("older", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  for (const file of files) expect(readFileSync(file, "utf8")).toContain("inTurn")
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

test("a schedule fires once however many clocks look", async () => {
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
  // Looked for again and again, as the clock does: a run's end is kept just
  // after its row says it ended. An earlier test's last one can arrive late
  // for the same reason, so the runs are told apart by what they were told of.
  const told = async () =>
    Promise.all(
      (await jobs.runs({ job: "after-any" })).map(async (one) => {
        await ended(one.id)
        return { id: one.id, job: await jobs.runOutput(one.id) }
      }),
    )
  await eventually(async () => {
    await clock.tick()
    return (await told()).some((one) => one.job === "plain")
  })
  const echo = (await told()).find((one) => one.job === "plain")!
  // Its own end is an event too, and it is passed over.
  await eventually(async () =>
    (await jobs.pendingEvents()).some((one) => one.fields.run === echo.id),
  )
  await clock.tick()
  await clock.tick()
  expect((await told()).map((one) => one.job)).not.toContain("after-any")
}, 60_000)
