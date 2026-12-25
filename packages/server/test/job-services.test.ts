// Service jobs with real processes, over the tools an agent has: what starts
// them, sees them fail, puts a bad update back, and leaves nothing behind.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Harness, harness } from "../../chat/server/test/helpers.ts"
import { jobActions } from "../src/jobs/api.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { Services, type ServiceTimes } from "../src/jobs/services.ts"
import { JobStore, type RunSummary } from "../src/jobs/store.ts"
import { migrateThrone } from "../src/schema.ts"

let h: Harness
let store: JobStore
let runner: JobRunner
let services: Services
let sdk: ReturnType<typeof Bun.serve>
let clock: ReturnType<typeof setInterval>
let held = true
const told: RunSummary[] = []
const pushed: Array<{ to: string; id: string; text: string }> = []
const secretValue = "s3cr3t-value-77c"
const times: Partial<ServiceTimes> = {
  probeMs: 200,
  probeTimeoutMs: 400,
  startMs: 6000,
  steadyMs: 500,
  firstBackoffMs: 50,
  mostBackoffMs: 400,
  stopMs: 1000,
}
const make = () =>
  new Services({
    store,
    runner,
    root: join(h.dir, "services"),
    held: () => held,
    failing: async (run) => void told.push(run),
    times,
  })

beforeAll(async () => {
  h = await harness()
  await migrateThrone(h.store.db)
  store = new JobStore(h.store.db)
  sdk = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      runner.serveSdk(request, new URL(request.url).pathname.slice("/api/job-sdk/".length)),
  })
  runner = new JobRunner({
    store,
    root: join(h.dir, "jobs"),
    localUrl: async () => `http://127.0.0.1:${sdk.port}`,
    secrets: {
      values: async (names) => ({
        values: Object.fromEntries(
          names.filter((name) => name === "KEY").map((name) => [name, secretValue]),
        ),
        missing: Object.fromEntries(
          names.filter((name) => name !== "KEY").map((name) => [name, "no such secret"]),
        ),
      }),
    },
    push: async (to, item) => void pushed.push({ to, id: item.id!, text: item.text }),
    sendToBot: async (bot) => ({ bot, sent: true }),
    createAgent: async () => ({ address: "t1" }),
    agentIdle: () => true,
  })
  services = make()
  clock = setInterval(() => void services.tick(), 25)
})
afterAll(async () => {
  clearInterval(clock)
  await services.close()
  void sdk.stop(true)
  await h.close()
})

const act = async <T = any>(name: string, args: Record<string, unknown>): Promise<T> => {
  const actions = jobActions({
    store,
    runner,
    services,
    bind: async (given) =>
      Object.fromEntries(Object.entries(given).map(([as, ref]) => [as, String(ref)])),
  })
  return (await (actions.find((one) => one.name === name)!.run as (args: unknown) => unknown)(
    args,
  )) as T
}
const until = async (what: string, look: () => unknown, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) {
    if (await look()) return
  }
  throw new Error(`never: ${what}`)
}
const view = async (job: string) => (await act("get_job", { job })).job.service
const gone = (pid: number) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

const web = `import { Database } from "bun:sqlite"
import { word } from "./word.ts"
const db = new Database(process.env.STATE_DIR + "/notes.db")
db.exec("create table if not exists notes (text)")
let ill = false
export default {
  async fetch(request: Request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/healthz") return ill ? new Response("ill", { status: 500 }) : new Response("ok")
    if (pathname === "/crash") { setTimeout(() => { throw new Error("it broke " + process.env.KEY) }); return new Response("bye") }
    if (pathname === "/hang") { ill = true; return new Response("hung") }
    if (pathname === "/pid") return new Response(String(process.pid))
    if (request.method === "POST") db.run("insert into notes values (?)", [await request.text()])
    return Response.json({ word, notes: db.query("select text from notes").all() })
  },
}
`

test("a service is served, keeps its data, and comes back from a crash and a hang", async () => {
  const made = await act("create_job", {
    name: "notes",
    files: { "main.ts": web, "word.ts": 'export const word = "one"\n' },
    service: { port: "auto" },
    settings: { secrets: ["KEY"] },
  })
  expect(made.unhealthy).toBeUndefined()
  expect(made.job.service).toMatchObject({ state: "healthy", restarts: 0, last_exit: null })
  const { port } = made.job.service
  const ask = async (path: string, body?: string) =>
    (
      await fetch(
        `http://127.0.0.1:${port}${path}`,
        body === undefined ? {} : { method: "POST", body },
      )
    ).text()
  await ask("/", "first")

  await ask("/crash")
  await until("a second start", async () => (await view("notes")).restarts === 1)
  await until("health again", async () => (await view("notes")).state === "healthy")
  const crashed = await view("notes")
  expect(crashed.port).toBe(port)
  // The secret it threw is nowhere throne keeps.
  expect(crashed.last_exit).toContain("it broke ••••")
  const runs = await store.runs({ job: "notes" })
  expect(runs.map((run) => run.status)).toEqual(["running", "failed"])
  expect(await store.readLog(runs[1]!.id, "run")).not.toContain(secretValue)
  expect(await ask("/")).toBe('{"word":"one","notes":[{"text":"first"}]}')

  await ask("/hang")
  await until("a third start", async () => (await view("notes")).restarts === 2)
  await until("health again", async () => (await view("notes")).state === "healthy")
  expect((await view("notes")).last_exit).toContain("/healthz answered 500")

  // An update that comes up, and one that builds but does not: the one before is back.
  const better = { file: "word.ts", old: "one", new: "two" }
  const updated = await act("update_job", { job: "notes", edits: [better] })
  expect(updated.job).toMatchObject({ revision: 2, service: { state: "healthy", port } })
  expect(await ask("/")).toContain('"word":"two"')
  // The next start has begun, and said nothing yet, by the time the failed one's log is read.
  const settled = services.settled.bind(services)
  services.settled = async (...args) => {
    const how = await settled(...args)
    if (how && !how.ok) {
      const job = await store.must("notes")
      await store.beginRun({
        id: "run_next",
        job,
        revision: job.revision,
        trigger_kind: "service",
        input: null,
      })
    }
    return how
  }
  const bad = await act("update_job", {
    job: "notes",
    files: { "word.ts": 'throw new Error("no word today")\nexport const word = ""\n' },
  })
  services.settled = settled
  expect(bad.rolled_back).toMatchObject({ revision: 3, to: 2 })
  expect(bad.rolled_back.log).toContain("no word today")
  // Put back as a new revision: the live one is the newest there is.
  expect(bad.job).toMatchObject({ revision: 4, service: { state: "healthy" } })
  expect(await ask("/")).toContain('"word":"two"')

  // Told apart from a job that runs and ends.
  await expect(act("run_job", { job: "notes" })).rejects.toThrow()
  await expect(
    act("add_trigger", { job: "notes", kind: "schedule", config: { every_seconds: 5 } }),
  ).rejects.toThrow("nothing fires it")
  await expect(act("cancel_run", { run: (await view("notes")).run })).rejects.toThrow("turn it off")
  await expect(act("create_job", { name: "other", code: web, service: { port } })).rejects.toThrow(
    "is notes's",
  )

  const pid = Number(await ask("/pid"))
  await expect(act("delete_job", { job: "notes" })).rejects.toThrow("turn it off first")
  await act("update_job", { job: "notes", enabled: false })
  await until("it to stop", async () => (await view("notes")).state === "stopped")
  expect(gone(pid)).toBe(true)
  expect((await store.runs({ job: "notes" }))[0]).toMatchObject({ status: "cancelled" })
  const on = await act("update_job", { job: "notes", enabled: true })
  expect(on.job.service.state).toBe("healthy")
  expect(await ask("/")).toContain("first")
  await act("update_job", { job: "notes", enabled: false })
  await until("it to stop", async () => (await view("notes")).state === "stopped")
  const data = services.dataDir((await store.must("notes")).id)
  expect(existsSync(join(data, "notes.db"))).toBe(true)
  await act("delete_job", { job: "notes" })
  expect(existsSync(data)).toBe(false)
}, 60_000)

test("a job's loop runs on as a service, its steps and pushes with it, and takes its children along", async () => {
  const out = join(h.dir, "loop.txt")
  const made = await act("create_job", {
    name: "loop",
    code: `import { job } from "throne/jobs"
export default job({
  async run({ input, step, sleep, hooks, secrets, self }) {
    const child = Bun.spawn(["sleep", "600"])
    for (let n = 0; ; n++) {
      const kept = await step("same name", () => n)
      if (kept < 3) await hooks.OUT.push("tick " + kept)
      await Bun.write((input as any).out, [kept, child.pid, process.pid, secrets.KEY.length, self.job].join(" "))
      await sleep("20ms")
    }
  },
})
`,
    service: {},
    settings: { secrets: ["KEY"], input: { out }, hooks: { OUT: "src_1" } },
  })
  expect(made.job.service).toMatchObject({ state: "healthy", port: null })
  const read = () => readFileSync(out, "utf8").split(" ")
  await until("steps past the first", () => Number(read()[0]) > 5)
  expect(read().slice(3)).toEqual([String(secretValue.length), "loop"])
  expect(pushed.map((one) => one.text)).toEqual(["tick 0", "tick 1", "tick 2"])
  expect(new Set(pushed.map((one) => one.id)).size).toBe(3)
  // Nothing of its steps is kept: it would grow for as long as it runs.
  expect(await store.steps(made.job.service.run)).toEqual([])

  const [, child, pid] = read().map(Number)
  await act("restart_service", { job: "loop" })
  expect(gone(child!) && gone(pid!)).toBe(true)

  // Killed from outside, its child goes too, and it starts again.
  await until("a new process", () => Number(read()[2]) !== pid)
  const [, orphan, second] = read().map(Number)
  process.kill(second!, "SIGKILL")
  await until("another", () => Number(read()[2]) !== second)
  expect(gone(orphan!)).toBe(true)

  // The throne that runs them loses its lease: it stops them, and one that takes it starts them once.
  const last = Number(read()[2])
  held = false
  await until("it to stop", () => gone(last))
  held = true
  await until("it to start", () => Number(read()[2]) !== last)
  const live = (await store.live()).filter((run) => run.job === "loop")
  expect(live).toHaveLength(1)

  // A throne that died left a run going: the next one ends it and starts its own.
  await services.close()
  await store.db.run(
    "UPDATE job_runs SET ended_at = NULL, status = 'running' WHERE id = ?",
    live[0]!.id,
  )
  services = make()
  await until("the next throne's start", async () => {
    const now = (await store.live()).filter((run) => run.job === "loop")
    return now.length === 1 && now[0]!.id !== live[0]!.id
  })
  await act("update_job", { job: "loop", enabled: false })
  await until("it to stop", async () => (await view("loop")).state === "stopped")
}, 60_000)

test("one that keeps failing waits longer, is told of once, and recovers when mended", async () => {
  const flag = join(h.dir, "mended")
  told.length = 0
  const made = await act("create_job", {
    name: "flaky",
    code: `import { existsSync } from "node:fs"
if (!existsSync(${JSON.stringify(flag)})) throw new Error("not yet")
setInterval(() => {}, 1000)
`,
    service: {},
  })
  expect(made.unhealthy.error).toContain("not yet")
  await until("failing", async () => (await view("flaky")).state === "failing")
  await until("more starts", async () => (await view("flaky")).restarts >= 7)
  expect(told.filter((run) => run.job === "flaky")).toHaveLength(1)
  writeFileSync(flag, "")
  await until("health", async () => (await view("flaky")).state === "healthy")
  await act("update_job", { job: "flaky", enabled: false })

  const lost = await act("create_job", {
    name: "keyless",
    code: "setInterval(() => {}, 1000)",
    service: {},
    settings: { secrets: ["NOPE"] },
  })
  expect(lost.unhealthy.error).toContain("secret NOPE: no such secret")
  await act("update_job", { job: "keyless", enabled: false })
}, 60_000)

test("a lease lost during a start, a child that leaves its group, and a start that throws", async () => {
  const mark = join(h.dir, "started")
  await act("create_job", {
    name: "slow",
    code: `import { appendFileSync } from "node:fs"
appendFileSync(${JSON.stringify(mark)}, process.pid + "\\n")
// It keeps this one's output open, in a session of its own.
Bun.spawn(["setsid", "sleep", "15"], { stdout: "inherit", stderr: "inherit" }).unref()
setInterval(() => {}, 1000)
`,
    service: {},
  })
  const pids = () => readFileSync(mark, "utf8").trim().split("\n").map(Number)
  const live = () => pids().filter((pid) => !gone(pid))
  // Stopped in good time, whatever still holds its output.
  const asked = Date.now()
  await act("restart_service", { job: "slow" })
  expect(Date.now() - asked).toBeLessThan(8000)
  expect(live()).toHaveLength(1)

  // The lease goes while a start is held up, and comes back: one runs, not two.
  const serve = runner.serve.bind(runner)
  const gate = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  runner.serve = async (...args) => {
    waiting.resolve()
    await gate.promise
    return serve(...args)
  }
  process.kill(live()[0]!, "SIGKILL")
  await waiting.promise
  held = false
  await Bun.sleep(200)
  gate.resolve()
  runner.serve = serve
  await Bun.sleep(1000)
  await until("none to run", () => live().length === 0)
  held = true
  await until("one to run", () => live().length === 1)
  await Bun.sleep(500)
  expect(live()).toHaveLength(1)

  // A start that throws waits as a failure does, and leaves no run going.
  runner.serve = async () => {
    throw new Error("the database is away")
  }
  const before = (await store.runs({ job: "slow" })).length
  process.kill(live()[0]!, "SIGKILL")
  await until("the failure", async () => (await view("slow")).last_exit === "the database is away")
  await Bun.sleep(1500)
  expect((await store.runs({ job: "slow" })).length - before).toBeLessThan(9)
  runner.serve = serve
  await until("health", async () => (await view("slow")).state === "healthy")
  expect((await store.live()).filter((run) => run.job === "slow")).toHaveLength(1)
  await act("update_job", { job: "slow", enabled: false })
  await until("it to stop", async () => (await view("slow")).state === "stopped")
  expect((await store.live()).filter((run) => run.job === "slow")).toHaveLength(0)
}, 60_000)

test("one that listens beyond this machine is stopped, and restart: never is kept to", async () => {
  if (process.platform === "linux") {
    const made = await act("create_job", {
      name: "wide",
      code: `Bun.serve({ hostname: "0.0.0.0", port: Number(process.env.PORT), fetch: () => new Response("ok") })`,
      service: { port: "auto" },
    })
    expect(made.unhealthy.error).toContain("beyond this machine")
    await act("update_job", { job: "wide", enabled: false })
  }
  await act("create_job", {
    name: "once",
    code: "await Bun.sleep(700)",
    service: { restart: "never" },
  })
  await until("its end", async () => (await view("once")).state === "stopped")
  await Bun.sleep(300)
  expect(await store.runs({ job: "once" })).toMatchObject([{ status: "succeeded" }])

  for (const [service, settings, why] of [
    [{ env: { KEY: "op://a/b/c" } }, {}, "settings.secrets"],
    [{ env: { PORT: "1" } }, {}, "throne's"],
    [{ health: { http: "/x" } }, {}, "needs a port"],
    [{ port: 80 }, {}, "1024"],
    [{}, { timeout_seconds: 5 }, "takes no timeout_seconds"],
  ] as const)
    await expect(act("create_job", { name: "bad", code: "1", service, settings })).rejects.toThrow(
      why,
    )
}, 60_000)
