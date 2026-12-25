// Service jobs: jobs whose spec has `service`, each a program kept running.
//
// `enabled` is what is wanted; the supervisor makes it so, once a second, in
// the throne that holds the runner lease. Each start is a run (trigger_kind
// "service") with its own log, but never a DBOS workflow: a service does not
// end, so there is nothing to replay. Its process is throne's child, in a
// group that dies with throne, so a throne that restarts starts it again.
import { randomBytes } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs"
import { join } from "node:path"
import { type JobRunner, runLog, type Script } from "./runner.ts"
import { type Job, JobError, type JobStore, type RunSummary } from "./store.ts"

export type ServiceState =
  | "starting"
  | "healthy"
  | "unhealthy"
  | "backing_off"
  | "failing"
  | "stopped"

export interface ServiceView {
  readonly state: ServiceState
  /** Since when it stands so. */
  readonly since: number
  /** The run that is its present or last start; read_run_log has its log. */
  readonly run: string | null
  readonly port: number | null
  /** Starts after its first, since it was last turned on. */
  readonly restarts: number
  /** Why it last ended, unless it was told to. */
  readonly last_exit: string | null
  readonly next_start: number | null
}

export interface ServiceTimes {
  readonly probeMs: number
  readonly probeTimeoutMs: number
  /** How long a start has to become healthy. */
  readonly startMs: number
  /** How long one without a port must stay up to count as healthy. */
  readonly steadyMs: number
  readonly firstBackoffMs: number
  readonly mostBackoffMs: number
  /** Healthy this long, its failures are forgotten. */
  readonly forgiveMs: number
  readonly stopMs: number
}
export const serviceTimes: ServiceTimes = {
  probeMs: 10_000,
  probeTimeoutMs: 5000,
  // With a rollback after it, still inside the minute an MCP client waits.
  startMs: 30_000,
  steadyMs: 10_000,
  firstBackoffMs: 1000,
  mostBackoffMs: 60_000,
  forgiveMs: 60_000,
  stopMs: 10_000,
}
const missesAllowed = 3
const failing = { count: 5, withinMs: 10 * 60_000 }

/** One service as this process runs it. */
interface Going {
  readonly job: string
  revision: number
  run: RunSummary | undefined
  script: Script | undefined
  startedAt: number
  healthyAt: number | null
  probedAt: number
  probing: boolean
  misses: number
  /** When its last failures were. */
  failures: number[]
  backoff: number
  nextStart: number
  /** Told to stop, and why: its end is then no failure. */
  stopping: Promise<void> | undefined
  /** A change of it under way: the tick leaves it be. */
  busy: boolean
  /** It ended by itself and is not to start again (restart: never). */
  done: boolean
}

interface Row {
  job_id: string
  state: ServiceState
  since: number
  run_id: string | null
  revision: number | null
  port: number | null
  pgid: number | null
  restarts: number
  last_exit: string | null
  next_start: number | null
}

const num = (value: unknown) => (value === null || value === undefined ? null : Number(value))

function alive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

function signal(script: Script, name: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(-script.proc.pid, name)
  } catch {}
}

/** The ports a process group listens on beyond loopback; Linux only, elsewhere none are seen. */
export function openPorts(pgid: number): ReadonlyArray<number> {
  try {
    const wide = new Map<string, number>()
    for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      for (const line of readFileSync(file, "utf8").split("\n").slice(1)) {
        const [, local, , state, , , , , , inode] = line.trim().split(/\s+/)
        if (state !== "0A" || local === undefined || inode === undefined) continue
        const [address, port] = local.split(":") as [string, string]
        // 127.x.x.x, ::1, and 127.x.x.x written as IPv6, as the kernel prints them.
        const loopback =
          /^[0-9A-F]{6}7F$/.test(address) ||
          address === "00000000000000000000000001000000" ||
          /^0{16}FFFF0000[0-9A-F]{6}7F$/.test(address)
        if (!loopback) wide.set(inode, Number.parseInt(port, 16))
      }
    }
    if (wide.size === 0) return []
    const found = new Set<number>()
    for (const pid of readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
        if (Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]) !== pgid) continue
        for (const fd of readdirSync(`/proc/${pid}/fd`)) {
          const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]
          const port = inode === undefined ? undefined : wide.get(inode)
          if (port !== undefined) found.add(port)
        }
      } catch {}
    }
    return [...found]
  } catch {
    return []
  }
}

/** A loopback port nothing listens on now. */
function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  return port
}

export class Services {
  private readonly going = new Map<string, Going>()
  private ticking = false
  private closed = false
  /** Since when each job's process of another throne has been waited for. */
  private readonly waitedFor = new Map<string, number>()

  constructor(
    private readonly deps: {
      readonly store: JobStore
      readonly runner: JobRunner
      /** Where services keep their data: <root>/<job>. */
      readonly root: string
      /** Whether this throne runs them (the runner lease). */
      readonly held: () => boolean
      /** One has failed too often: told once, until it is healthy again. */
      readonly failing?: (run: RunSummary) => Promise<void>
      readonly log?: (line: string) => void
      readonly times?: Partial<ServiceTimes>
    },
  ) {}

  private get times(): ServiceTimes {
    return { ...serviceTimes, ...this.deps.times }
  }

  dataDir(jobId: string): string {
    return join(this.deps.root, jobId)
  }

  private async row(jobId: string): Promise<Row | undefined> {
    return this.deps.store.db.get<Row>("SELECT * FROM job_services WHERE job_id = ?", jobId)
  }

  private async put(jobId: string, patch: Partial<Omit<Row, "job_id" | "since">>): Promise<void> {
    const had = await this.row(jobId)
    const now = Date.now()
    const next = { state: "stopped" as ServiceState, ...had, ...patch }
    const since = had && had.state === next.state ? Number(had.since) : now
    // A job deleted meanwhile has no row to keep.
    await this.deps.store.db.run(
      `INSERT INTO job_services (job_id, state, since, run_id, revision, port, pgid, restarts, last_exit, next_start)
       SELECT id, ?, ?::bigint, ?, ?::int, ?::int, ?::bigint, ?::int, ?, ?::bigint FROM jobs WHERE id = ?
       ON CONFLICT (job_id) DO UPDATE SET state = excluded.state, since = excluded.since, run_id = excluded.run_id,
         revision = excluded.revision, port = excluded.port, pgid = excluded.pgid, restarts = excluded.restarts,
         last_exit = excluded.last_exit, next_start = excluded.next_start`,
      next.state,
      since,
      next.run_id ?? null,
      next.revision ?? null,
      next.port ?? null,
      next.pgid ?? null,
      next.restarts ?? 0,
      next.last_exit ?? null,
      next.next_start ?? null,
      jobId,
    )
  }

  async views(): Promise<ReadonlyMap<string, ServiceView>> {
    const rows = await this.deps.store.db.all<Row>("SELECT * FROM job_services")
    return new Map(
      rows.map((row) => [
        row.job_id,
        {
          state: row.state,
          since: Number(row.since),
          run: row.run_id,
          port: num(row.port),
          restarts: Number(row.restarts),
          last_exit: row.last_exit,
          next_start: num(row.next_start),
        },
      ]),
    )
  }

  /** Refuses a port another service has. */
  async checkPort(port: number | "auto" | undefined, jobId?: string): Promise<void> {
    if (typeof port !== "number") return
    const taken = await this.deps.store.db.get<{ name: string }>(
      `SELECT j.name FROM jobs j LEFT JOIN job_services s ON s.job_id = j.id
       WHERE j.id <> ? AND j.spec->'service' IS NOT NULL
         AND (s.port = ? OR j.spec->'service'->>'port' = ?) LIMIT 1`,
      jobId ?? "",
      port,
      String(port),
    )
    if (taken) throw new JobError(`port ${port} is ${taken.name}'s`, 409)
  }

  /** One look: what is wanted started, what is not stopped, the rest asked how it is. Never rejects. */
  async tick(): Promise<void> {
    if (this.ticking || this.closed) return
    this.ticking = true
    try {
      if (!this.deps.held()) {
        // One being started sees for itself that it may not, and is stopped after.
        for (const one of this.going.values()) if (!one.busy) this.letGo(one)
        return
      }
      const rows = await this.deps.store.db.all<{ id: string; enabled: boolean; revision: number }>(
        "SELECT id, enabled, revision FROM jobs WHERE spec->'service' IS NOT NULL",
      )
      const wanted = new Map(rows.filter((row) => row.enabled).map((row) => [row.id, row]))
      for (const one of this.going.values()) {
        if (one.busy || wanted.has(one.job)) continue
        this.letGo(one, () => this.off(one.job))
      }
      // Turned off while no throne was there to stop it.
      const left = await this.deps.store.db.all<{ job_id: string }>(
        "SELECT DISTINCT job_id FROM job_runs WHERE trigger_kind = 'service' AND ended_at IS NULL",
      )
      for (const { job_id: id } of left) {
        if (wanted.has(id) || this.going.has(id) || !(await this.orphanGone(id))) continue
        await this.off(id)
      }
      for (const row of wanted.values()) {
        let one = this.going.get(row.id)
        if (!one) {
          if (!(await this.orphanGone(row.id))) continue
          one = {
            job: row.id,
            revision: Number(row.revision),
            run: undefined,
            script: undefined,
            startedAt: 0,
            healthyAt: null,
            probedAt: 0,
            probing: false,
            misses: 0,
            failures: [],
            backoff: this.times.firstBackoffMs,
            nextStart: 0,
            stopping: undefined,
            busy: false,
            done: false,
          }
          const { service } = (await this.deps.store.get(row.id))?.spec ?? {}
          const had = await this.row(row.id)
          // It ended before this throne started, and is not to be started again.
          one.done =
            (service?.restart ?? "always") !== "always" &&
            had?.state === "stopped" &&
            had.last_exit !== null &&
            num(had.revision) === one.revision
          this.going.set(row.id, one)
          if (!one.done) await this.put(row.id, { restarts: 0, last_exit: null })
        }
        if (!one.busy) this.look(one, Number(row.revision))
      }
    } catch (error) {
      this.deps.log?.(`services: ${error instanceof Error ? error.message : error}`)
    } finally {
      this.ticking = false
    }
  }

  /** Does one thing to a service, the tick leaving it be meanwhile. */
  private during(one: Going, work: () => Promise<void>): void {
    one.busy = true
    void work()
      .catch((error: unknown) =>
        this.deps.log?.(
          `services: ${one.job}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        one.busy = false
      })
  }

  private letGo(one: Going, then?: () => Promise<void>): void {
    this.during(one, async () => {
      await this.end(one)
      this.going.delete(one.job)
      await then?.()
    })
  }

  private async off(jobId: string): Promise<void> {
    await this.endRuns(jobId, "stopped")
    await this.put(jobId, { state: "stopped", pgid: null, next_start: null, last_exit: null })
  }

  /** Ends the rows of starts that are over, whatever kept them from being ended then. */
  private async endRuns(jobId: string, why: string): Promise<void> {
    for (const run of await this.deps.store.live()) {
      if (run.job_id !== jobId || run.trigger_kind !== "service") continue
      await this.deps.store.markRun(run.id, "cancelled", { error: why })
    }
  }

  /**
   * Whether the process a throne before this one started is gone: it dies with
   * that throne, and only then may another start. A pid can be another's after
   * a reboot, so it is waited for only so long.
   */
  private async orphanGone(jobId: string): Promise<boolean> {
    const row = await this.row(jobId)
    const pgid = num(row?.pgid)
    if (pgid !== null && alive(pgid)) {
      const since = this.waitedFor.get(jobId) ?? Date.now()
      this.waitedFor.set(jobId, since)
      if (Date.now() - since < 30_000) return false
    }
    this.waitedFor.delete(jobId)
    await this.endRuns(jobId, "throne stopped")
    return true
  }

  private look(one: Going, revision: number): void {
    const now = Date.now()
    if (one.revision !== revision) {
      this.during(one, async () => {
        await this.end(one)
        this.renew(one, revision)
        await this.start(one)
      })
      return
    }
    if (!one.script) {
      if (!one.done && now >= one.nextStart) this.during(one, () => this.start(one))
      return
    }
    // Its failures still count for the ten minutes: one that ends every other minute is failing.
    if (one.healthyAt !== null && now - one.healthyAt > this.times.forgiveMs && one.misses === 0) {
      one.backoff = this.times.firstBackoffMs
    }
    // Asked often until it first answers, then at its own pace.
    const pace = one.healthyAt === null ? Math.min(500, this.times.probeMs) : this.times.probeMs
    if (!one.probing && now - one.probedAt >= pace) void this.probe(one, one.script)
  }

  private renew(one: Going, revision: number): void {
    one.revision = revision
    one.failures = []
    one.backoff = this.times.firstBackoffMs
    one.nextStart = 0
    one.done = false
  }

  private async start(one: Going): Promise<void> {
    // Whatever goes wrong here, it is not tried again every second.
    one.nextStart = Date.now() + one.backoff
    try {
      await this.launch(one)
    } catch (error) {
      if (one.script) await this.halt(one)
      const job = await this.deps.store.get(one.job)
      if (job) await this.failed(one, job, error instanceof Error ? error.message : String(error))
    }
  }

  private async launch(one: Going): Promise<void> {
    const { store, runner } = this.deps
    if (this.closed || !this.deps.held()) return
    const job = await store.get(one.job)
    if (!job?.enabled || !job.spec.service || job.revision !== one.revision) return
    const service = job.spec.service
    const had = await this.row(job.id)
    await this.endRuns(job.id, "it did not end cleanly")
    const port =
      service.port === undefined
        ? null
        : service.port === "auto"
          ? (num(had?.port) ?? freePort())
          : service.port
    const run = await store.beginRun({
      id: `run_${randomBytes(10).toString("hex")}`,
      job,
      revision: one.revision,
      trigger_kind: "service",
      input: job.spec.settings?.input ?? null,
    })
    const again = had?.run_id !== null && had?.run_id !== undefined && one.startedAt > 0
    one.run = run
    one.startedAt = Date.now()
    one.healthyAt = null
    one.probedAt = 0
    one.misses = 0
    one.stopping = undefined
    await this.put(job.id, {
      state: "starting",
      run_id: run.id,
      revision: one.revision,
      port,
      next_start: null,
      restarts: Number(had?.restarts ?? 0) + (again ? 1 : 0),
    })
    const data = this.dataDir(job.id)
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const script = await runner.serve(run, job, {
      ...service.env,
      THRONE_SERVICE: "1",
      STATE_DIR: data,
      HOST: "127.0.0.1",
      ...(port === null ? {} : { PORT: String(port) }),
    })
    if ("error" in script) {
      await this.failed(one, job, script.error)
      return
    }
    one.script = script
    // The lease went, or throne began to stop, while it was made ready.
    if (this.closed || !this.deps.held()) return this.end(one)
    await this.put(job.id, { pgid: script.proc.pid })
    // What it started goes with it, or would hold its output open.
    void script.proc.exited.then(() => signal(script, "SIGKILL"))
    void script.ended.then(async ({ code, stderr }) => {
      if (one.script !== script) return
      one.script = undefined
      if (one.stopping || this.closed) return
      // Not to be started again before what follows says when.
      one.nextStart = Number.POSITIVE_INFINITY
      this.during(one, async () => {
        const why =
          script.part.error ?? (stderr.split("\n").slice(-20).join("\n") || `exit ${code}`)
        const now = await store.get(one.job)
        if (code === 0 && (now?.spec.service?.restart ?? "always") !== "always") {
          one.done = true
          await store.markRun(run.id, "succeeded")
          await this.put(one.job, { state: "stopped", pgid: null, last_exit: "it ended" })
          return
        }
        await this.failed(one, now ?? job, code === 0 ? "it ended by itself" : why)
      })
    })
  }

  /** It ended, or would not start: waited for longer each time, and told of when it keeps on. */
  private async failed(one: Going, job: Job, why: string): Promise<void> {
    const { store } = this.deps
    const now = Date.now()
    const run = one.run
    if (run) await store.markRun(run.id, "failed", { error: why })
    const service = job.spec.service
    if (service?.restart === "never") {
      one.done = true
      await this.put(job.id, { state: "stopped", pgid: null, last_exit: why.slice(-2000) })
      return
    }
    const before = one.failures.filter((at) => now - at < failing.withinMs).length >= failing.count
    one.failures = [...one.failures.filter((at) => now - at < failing.withinMs), now]
    const keeps = one.failures.length >= failing.count
    const wait = keeps ? this.times.mostBackoffMs : one.backoff
    one.backoff = Math.min(one.backoff * 2, this.times.mostBackoffMs)
    one.nextStart = now + wait
    await this.put(job.id, {
      state: keeps ? "failing" : "backing_off",
      pgid: null,
      last_exit: why.slice(-2000),
      next_start: one.nextStart,
      // Something else took the port it was given: another is picked.
      ...(service?.port === "auto" && /EADDRINUSE|port \d+ in use/i.test(why)
        ? { port: null }
        : {}),
    })
    if (!keeps || before || !run) return
    const ended = await store.run(run.id)
    if (ended) await this.deps.failing?.(ended)
  }

  /** Asks it how it is; three bad answers in a row, or none in time from the start, end it. */
  private async probe(one: Going, script: Script): Promise<void> {
    one.probing = true
    try {
      const job = await this.deps.store.get(one.job)
      const service = job?.spec.service
      if (!job || !service) return
      const port = service.port === undefined ? null : num((await this.row(one.job))?.port)
      const now = Date.now()
      let bad: string | undefined
      if (port === null) {
        if (now - one.startedAt < this.times.steadyMs) return
      } else {
        const path = service.health?.http ?? "/healthz"
        try {
          const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
            redirect: "manual",
            signal: AbortSignal.timeout(this.times.probeTimeoutMs),
          })
          await answer.body?.cancel()
          if (!answer.ok) bad = `${path} answered ${answer.status}`
        } catch (error) {
          bad = `${path} did not answer: ${error instanceof Error ? error.message : error}`
        }
      }
      if (one.script !== script || one.stopping) return
      const wide = openPorts(script.proc.pid)
      if (wide.length > 0) {
        await this.giveUp(
          one,
          job,
          `it listens on port ${wide.join(", ")} beyond this machine; listen on 127.0.0.1`,
        )
        return
      }
      if (bad === undefined) {
        one.misses = 0
        one.healthyAt ??= Date.now()
        await this.put(one.job, { state: "healthy" })
      } else if (one.healthyAt === null) {
        if (Date.now() - one.startedAt >= this.times.startMs) {
          await this.giveUp(one, job, `not healthy in ${this.times.startMs / 1000} seconds: ${bad}`)
        }
      } else if (++one.misses >= missesAllowed) {
        await this.giveUp(one, job, bad)
      } else {
        await this.put(one.job, { state: "unhealthy" })
      }
    } catch (error) {
      this.deps.log?.(`services: ${one.job}: ${error instanceof Error ? error.message : error}`)
    } finally {
      one.probedAt = Date.now()
      one.probing = false
    }
  }

  private async giveUp(one: Going, job: Job, why: string): Promise<void> {
    if (one.busy) return
    one.busy = true
    try {
      if (one.run) await this.deps.store.log(one.run.id, runLog, 1, `\n[throne] ${why}\n`)
      await this.halt(one)
      await this.failed(one, job, why)
    } finally {
      one.busy = false
    }
  }

  /** Its process gone: asked, then killed. */
  private halt(one: Going): Promise<void> {
    const { script } = one
    if (!script) return Promise.resolve()
    one.stopping ??= (async () => {
      signal(script, "SIGTERM")
      const late = setTimeout(() => signal(script, "SIGKILL"), this.times.stopMs)
      await script.ended
      clearTimeout(late)
      one.script = undefined
    })()
    return one.stopping
  }

  /** Stopped because it was told to: no failure. */
  private async end(one: Going): Promise<void> {
    if (!one.script) return
    await this.halt(one)
    if (one.run) await this.deps.store.markRun(one.run.id, "cancelled", { error: "stopped" })
  }

  /** Stops it and starts it again now, its failures forgotten. */
  async restart(ref: string): Promise<Job> {
    const job = await this.deps.store.must(ref)
    if (!job.spec.service) throw new JobError(`${job.name} is no service: run_job runs it`, 409)
    if (!job.enabled) throw new JobError(`${job.name} is turned off`, 409)
    if (!this.deps.held()) throw new JobError("this throne does not run services", 503)
    const one = this.going.get(job.id)
    if (!one) return job
    for (let waited = 0; one.busy && waited < 200; waited++) await Bun.sleep(100)
    if (one.busy) throw new JobError(`${job.name} is still being stopped or started`, 409)
    one.busy = true
    try {
      await this.end(one)
      this.renew(one, job.revision)
      await this.start(one)
    } finally {
      one.busy = false
    }
    return job
  }

  /**
   * How `revision` came up: "healthy", or why not and in which run. Undefined
   * when this throne does not run it.
   */
  async settled(
    jobId: string,
    revision: number,
    // The one before stopped, this one given its time, its last probe, and it stopped.
    waitMs = this.times.startMs + this.times.stopMs * 2 + this.times.probeTimeoutMs + 5000,
  ): Promise<{ ok: true } | { ok: false; error: string; run?: string } | undefined> {
    const asked = Date.now()
    const until = asked + waitMs
    while (Date.now() < until && this.deps.held() && !this.closed) {
      const row = await this.row(jobId)
      // Stopped from before: it was just turned on, and has not been started yet.
      const old = row?.state === "stopped" && Number(row.since) < asked
      if (row && !old && Number(row.revision) === revision) {
        if (row.state === "healthy") return { ok: true }
        if (row.state === "backing_off" || row.state === "failing" || row.state === "stopped") {
          const failed = row.run_id === null ? {} : { run: row.run_id }
          return { ok: false, error: row.last_exit ?? "it stopped", ...failed }
        }
      }
      await Bun.sleep(100)
    }
    if (!this.deps.held() || this.closed) return undefined
    return { ok: false, error: "it was still not healthy when throne stopped waiting" }
  }

  /** Stops one and forgets its data: its job is going away. */
  async forget(jobId: string): Promise<void> {
    const one = this.going.get(jobId)
    for (let waited = 0; one?.busy && waited < 200; waited++) await Bun.sleep(100)
    if (one) {
      await this.end(one)
      this.going.delete(jobId)
    }
    rmSync(this.dataDir(jobId), { recursive: true, force: true })
  }

  /** Throne is stopping: they all are, and it waits for them. */
  async close(): Promise<void> {
    this.closed = true
    const stopped = [...this.going.values()].map((one) => this.end(one).catch(() => undefined))
    // Any left dies with throne: its stop never waits on one longer than this.
    const late = Promise.withResolvers<void>()
    const timer = setTimeout(late.resolve, this.times.stopMs + 5000)
    await Promise.race([Promise.all(stopped), late.promise])
    clearTimeout(timer)
  }
}
