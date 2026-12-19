// Jobs in lasso's database (schema.ts): each job with its spec at every
// revision, its triggers, and every run with its steps and their logs. The
// workflow (workflow.ts) writes a run's rows as it goes; the actions
// (api.ts) and the UI read them.
import type { Db } from "@lasso/chat-server/pg"
import { nextFire, parseCron } from "@lasso/chat-server"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import {
  checkSpec,
  type EventConfig,
  type JobSpec,
  type ScheduleConfig,
  SpecError,
  type TriggerKind,
} from "./spec.ts"

export type OwnerKind = "person" | "bot" | "agent"
export type RunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled"
export type StepStatus = "running" | "waiting" | "succeeded" | "failed" | "skipped"

export interface Trigger {
  readonly id: string
  readonly job_id: string
  readonly kind: TriggerKind
  readonly config: ScheduleConfig | EventConfig | Record<string, never>
  readonly enabled: boolean
  readonly next_fire: number | null
  readonly last_fired: number | null
}

export interface RunSummary {
  readonly id: string
  readonly job_id: string
  readonly job: string
  readonly n: number
  readonly revision: number
  readonly trigger_kind: string
  readonly status: RunStatus
  readonly step: string | null
  readonly started_at: number
  readonly ended_at: number | null
  readonly error: string | null
  readonly forked_from: string | null
}

export interface Job {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly enabled: boolean
  readonly revision: number
  readonly spec: JobSpec
  readonly owner_kind: OwnerKind
  readonly owner: string
  readonly created_at: number
  readonly updated_at: number
}

export interface JobView extends Job {
  readonly triggers: ReadonlyArray<Trigger>
  /** The last five runs, newest first. */
  readonly recent: ReadonlyArray<RunSummary>
  readonly next_fire: number | null
}

export interface StepRow {
  readonly step: string
  readonly attempt: number
  readonly function_id: number | null
  readonly status: StepStatus
  readonly started_at: number
  readonly ended_at: number | null
  readonly output: unknown
  readonly exit_code: number | null
  readonly error: string | null
}

export class JobError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const jobName = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/
/** A step's log is kept up to this much; past it, its tail is. */
export const logCap = 1 << 20
const chunkCap = 16 * 1024

const hash = (key: string) => createHash("sha256").update(key).digest("hex")

const num = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value)

const jobOf = (row: Record<string, unknown>): Job => ({
  id: String(row.id),
  name: String(row.name),
  description: String(row.description ?? ""),
  enabled: Boolean(row.enabled),
  revision: Number(row.revision),
  spec: row.spec as JobSpec,
  owner_kind: row.owner_kind as OwnerKind,
  owner: String(row.owner),
  created_at: Number(row.created_at),
  updated_at: Number(row.updated_at),
})

const triggerOf = (row: Record<string, unknown>): Trigger => ({
  id: String(row.id),
  job_id: String(row.job_id),
  kind: row.kind as TriggerKind,
  config: row.config as Trigger["config"],
  enabled: Boolean(row.enabled),
  next_fire: num(row.next_fire),
  last_fired: num(row.last_fired),
})

const runOf = (row: Record<string, unknown>): RunSummary => ({
  id: String(row.id),
  job_id: String(row.job_id),
  job: String(row.job ?? ""),
  n: Number(row.n),
  revision: Number(row.revision),
  trigger_kind: String(row.trigger_kind),
  status: row.status as RunStatus,
  step: (row.step as string | null) ?? null,
  started_at: Number(row.started_at),
  ended_at: num(row.ended_at),
  error: (row.error as string | null) ?? null,
  forked_from: (row.forked_from as string | null) ?? null,
})

/** When a schedule next fires after `after`, or null for none (a one-off gone by). */
export function nextOf(config: ScheduleConfig, after: number): number | null {
  if ("cron" in config) {
    try {
      return nextFire(parseCron(config.cron), after, config.time_zone) ?? null
    } catch (error) {
      throw new JobError(`cron: ${error instanceof Error ? error.message : error}`)
    }
  }
  if ("once_at" in config) {
    const at = Date.parse(config.once_at)
    if (Number.isNaN(at)) throw new JobError("once_at is a time with its offset (ISO 8601)")
    return at > after ? at : null
  }
  if (!(config.every_seconds >= 10 && config.every_seconds <= 366 * 86400)) {
    throw new JobError("every_seconds is 10 seconds to a year")
  }
  return after + config.every_seconds * 1000
}

export class JobStore {
  constructor(
    readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- jobs ----------------------------------------------------------------

  async create(input: {
    name: string
    description?: string
    spec: JobSpec
    enabled?: boolean
    owner_kind: OwnerKind
    owner: string
  }): Promise<Job> {
    const name = input.name.trim()
    if (!jobName.test(name)) {
      throw new JobError("a job's name is 1 to 64 letters, digits, spaces, _, . and -")
    }
    const spec = this.checked(input.spec)
    const id = `job_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    const at = this.now()
    return this.db.tx(async () => {
      if (await this.db.get("SELECT 1 FROM jobs WHERE name = ?", name)) {
        throw new JobError(`a job is already named ${name}`, 409)
      }
      await this.db.run(
        `INSERT INTO jobs (id, name, description, enabled, revision, spec, owner_kind, owner, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?::jsonb, ?, ?, ?, ?)`,
        id,
        name,
        input.description?.trim() ?? "",
        input.enabled ?? true,
        JSON.stringify(spec),
        input.owner_kind,
        input.owner,
        at,
        at,
      )
      await this.db.run(
        "INSERT INTO job_versions (job_id, revision, spec, at) VALUES (?, 1, ?::jsonb, ?)",
        id,
        JSON.stringify(spec),
        at,
      )
      return (await this.get(id))!
    })
  }

  private checked(spec: JobSpec): JobSpec {
    try {
      return checkSpec(spec)
    } catch (error) {
      if (error instanceof SpecError) throw new JobError(error.message)
      throw error
    }
  }

  /** A job by its id or its name. */
  async get(ref: string): Promise<Job | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM jobs WHERE id = ? OR name = ? LIMIT 1",
      ref,
      ref,
    )
    return row ? jobOf(row) : undefined
  }

  async must(ref: string): Promise<Job> {
    const job = await this.get(ref)
    if (!job) throw new JobError(`no job ${ref}`, 404)
    return job
  }

  /** Changes a job; a new spec is a new revision, and runs going keep theirs. */
  async update(
    ref: string,
    patch: { name?: string; description?: string; spec?: JobSpec; enabled?: boolean },
  ): Promise<Job> {
    return this.db.tx(async () => {
      const job = await this.must(ref)
      const name = patch.name?.trim() ?? job.name
      if (!jobName.test(name)) {
        throw new JobError("a job's name is 1 to 64 letters, digits, spaces, _, . and -")
      }
      if (name !== job.name && (await this.db.get("SELECT 1 FROM jobs WHERE name = ?", name))) {
        throw new JobError(`a job is already named ${name}`, 409)
      }
      const spec = patch.spec ? this.checked(patch.spec) : undefined
      const revision = spec ? job.revision + 1 : job.revision
      const at = this.now()
      await this.db.run(
        `UPDATE jobs SET name = ?, description = ?, enabled = ?, revision = ?, spec = ?::jsonb, updated_at = ?
         WHERE id = ?`,
        name,
        patch.description?.trim() ?? job.description,
        patch.enabled ?? job.enabled,
        revision,
        JSON.stringify(spec ?? job.spec),
        at,
        job.id,
      )
      if (spec) {
        await this.db.run(
          "INSERT INTO job_versions (job_id, revision, spec, at) VALUES (?, ?, ?::jsonb, ?)",
          job.id,
          revision,
          JSON.stringify(spec),
          at,
        )
      }
      return (await this.get(job.id))!
    })
  }

  async remove(ref: string): Promise<void> {
    const job = await this.must(ref)
    if ((await this.live()).some((run) => run.job_id === job.id)) {
      throw new JobError(`${job.name} has a run going; cancel it first`, 409)
    }
    await this.db.run("DELETE FROM jobs WHERE id = ?", job.id)
  }

  /** The spec a run of `revision` runs. */
  async specAt(jobId: string, revision: number): Promise<JobSpec> {
    const row = await this.db.get<{ spec: JobSpec }>(
      "SELECT spec FROM job_versions WHERE job_id = ? AND revision = ?",
      jobId,
      revision,
    )
    if (!row) throw new JobError(`no revision ${revision} of ${jobId}`, 404)
    return row.spec
  }

  /** Every job with its triggers and its last five runs, by name. */
  async list(filter: { owner?: string } = {}): Promise<ReadonlyArray<JobView>> {
    const jobs = (
      await this.db.all<Record<string, unknown>>(
        filter.owner === undefined
          ? "SELECT * FROM jobs ORDER BY name"
          : "SELECT * FROM jobs WHERE owner = ? ORDER BY name",
        ...(filter.owner === undefined ? [] : [filter.owner]),
      )
    ).map(jobOf)
    if (jobs.length === 0) return []
    const triggers = (
      await this.db.all<Record<string, unknown>>("SELECT * FROM job_triggers ORDER BY created_at")
    ).map(triggerOf)
    const recent = (
      await this.db.all<Record<string, unknown>>(
        `SELECT r.*, j.name AS job FROM (
           SELECT *, row_number() OVER (PARTITION BY job_id ORDER BY started_at DESC, n DESC) AS k FROM job_runs
         ) r JOIN jobs j ON j.id = r.job_id WHERE r.k <= 5 ORDER BY r.started_at DESC`,
      )
    ).map(runOf)
    return jobs.map((job) => {
      const own = triggers.filter((one) => one.job_id === job.id)
      const fires = own
        .filter((one) => one.enabled && one.next_fire !== null)
        .map((one) => one.next_fire as number)
      return {
        ...job,
        triggers: own,
        recent: recent.filter((one) => one.job_id === job.id),
        next_fire: job.enabled && fires.length > 0 ? Math.min(...fires) : null,
      }
    })
  }

  // ---- triggers ------------------------------------------------------------

  /**
   * Adds a trigger to a job. A webhook's key is answered here once and kept
   * only as its hash.
   */
  async addTrigger(
    ref: string,
    kind: TriggerKind,
    config: ScheduleConfig | EventConfig | Record<string, never>,
  ): Promise<{ trigger: Trigger; key?: string }> {
    const job = await this.must(ref)
    const id = `trg_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    const at = this.now()
    const next = kind === "schedule" ? nextOf(config as ScheduleConfig, at) : null
    if (kind === "schedule" && next === null) throw new JobError("that time has gone by")
    const key = kind === "webhook" ? `jwh_${randomBytes(24).toString("base64url")}` : undefined
    await this.db.run(
      `INSERT INTO job_triggers (id, job_id, kind, config, enabled, next_fire, key_hash, created_at)
       VALUES (?, ?, ?, ?::jsonb, true, ?, ?, ?)`,
      id,
      job.id,
      kind,
      JSON.stringify(kind === "webhook" ? {} : config),
      next,
      key === undefined ? null : hash(key),
      at,
    )
    return { trigger: (await this.trigger(id))!, ...(key === undefined ? {} : { key }) }
  }

  async trigger(id: string): Promise<Trigger | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM job_triggers WHERE id = ?",
      id,
    )
    return row ? triggerOf(row) : undefined
  }

  async updateTrigger(
    id: string,
    patch: { enabled?: boolean; config?: ScheduleConfig | EventConfig },
  ): Promise<Trigger> {
    const trigger = await this.trigger(id)
    if (!trigger) throw new JobError(`no trigger ${id}`, 404)
    const config = patch.config ?? trigger.config
    const enabled = patch.enabled ?? trigger.enabled
    const next =
      trigger.kind === "schedule" && enabled ? nextOf(config as ScheduleConfig, this.now()) : null
    await this.db.run(
      "UPDATE job_triggers SET config = ?::jsonb, enabled = ?, next_fire = ? WHERE id = ?",
      JSON.stringify(config),
      enabled,
      next,
      id,
    )
    return (await this.trigger(id))!
  }

  async removeTrigger(id: string): Promise<void> {
    const removed = await this.db.run("DELETE FROM job_triggers WHERE id = ?", id)
    if (removed.changes === 0) throw new JobError(`no trigger ${id}`, 404)
  }

  /** A webhook's new key; the old one stops working at once. */
  async rotateWebhook(id: string): Promise<string> {
    const trigger = await this.trigger(id)
    if (!trigger || trigger.kind !== "webhook") throw new JobError(`no webhook ${id}`, 404)
    const key = `jwh_${randomBytes(24).toString("base64url")}`
    await this.db.run("UPDATE job_triggers SET key_hash = ? WHERE id = ?", hash(key), id)
    return key
  }

  /** The webhook trigger `key` opens, if it is the one asked for and turned on. */
  async webhook(id: string, key: string): Promise<Trigger | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM job_triggers WHERE id = ? AND kind = 'webhook' AND enabled AND key_hash = ?",
      id,
      hash(key),
    )
    return row ? triggerOf(row) : undefined
  }

  /** The schedule triggers due by `now`, on enabled jobs. */
  async due(now: number): Promise<ReadonlyArray<Trigger>> {
    return (
      await this.db.all<Record<string, unknown>>(
        `SELECT t.* FROM job_triggers t JOIN jobs j ON j.id = t.job_id
         WHERE t.enabled AND j.enabled AND t.kind = 'schedule' AND t.next_fire <= ?
         ORDER BY t.next_fire LIMIT 100`,
        now,
      )
    ).map(triggerOf)
  }

  /**
   * Moves a schedule past its firing at `due`; true for the one process that
   * moved it, so a firing is started once however many lassos look.
   */
  async advance(trigger: Trigger, due: number): Promise<boolean> {
    const config = trigger.config as ScheduleConfig
    let next: number | null
    try {
      next = nextOf(config, Math.max(due, this.now()))
    } catch {
      next = null
    }
    const moved = await this.db.run(
      "UPDATE job_triggers SET next_fire = ?, last_fired = ? WHERE id = ? AND next_fire = ?",
      next,
      due,
      trigger.id,
      due,
    )
    return moved.changes === 1
  }

  async eventTriggers(event: string): Promise<ReadonlyArray<Trigger>> {
    return (
      await this.db.all<Record<string, unknown>>(
        `SELECT t.* FROM job_triggers t JOIN jobs j ON j.id = t.job_id
         WHERE t.enabled AND j.enabled AND t.kind = 'event' AND t.config->>'event' = ?`,
        event,
      )
    ).map(triggerOf)
  }

  async fired(triggerId: string, at: number): Promise<void> {
    await this.db.run("UPDATE job_triggers SET last_fired = ? WHERE id = ?", at, triggerId)
  }

  // ---- runs ----------------------------------------------------------------

  /** A run's row, made as it starts: the next number of its job. */
  async beginRun(input: {
    id: string
    job: Job
    revision: number
    trigger_id?: string
    trigger_kind: string
    input: unknown
    forked_from?: string
  }): Promise<RunSummary> {
    await this.db.run(
      `INSERT INTO job_runs (id, job_id, revision, n, trigger_id, trigger_kind, input, status, started_at, forked_from)
       VALUES (?, ?, ?, (SELECT coalesce(max(n), 0) + 1 FROM job_runs WHERE job_id = ?), ?, ?, ?::jsonb, 'queued', ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      input.id,
      input.job.id,
      input.revision,
      input.job.id,
      input.trigger_id ?? null,
      input.trigger_kind,
      JSON.stringify(input.input ?? null),
      this.now(),
      input.forked_from ?? null,
    )
    return (await this.run(input.id))!
  }

  async run(id: string): Promise<RunSummary | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT r.*, j.name AS job FROM job_runs r JOIN jobs j ON j.id = r.job_id WHERE r.id = ?",
      id,
    )
    return row ? runOf(row) : undefined
  }

  async runInput(id: string): Promise<unknown> {
    return (await this.db.get<{ input: unknown }>("SELECT input FROM job_runs WHERE id = ?", id))
      ?.input
  }

  /** Sets a run's state; a run that ended stays as it ended (a retry is a new run). */
  async markRun(
    id: string,
    status: RunStatus,
    detail: { step?: string | null; error?: string | null } = {},
  ): Promise<void> {
    const ends = status === "succeeded" || status === "failed" || status === "cancelled"
    await this.db.run(
      `UPDATE job_runs SET status = ?, step = coalesce(?, step), error = ?,
         ended_at = CASE WHEN ? THEN coalesce(ended_at, ?) ELSE NULL END
       WHERE id = ? AND ended_at IS NULL`,
      status,
      detail.step ?? null,
      detail.error ?? null,
      ends,
      this.now(),
      id,
    )
  }

  async runs(
    filter: { job?: string; status?: RunStatus; since?: number; limit?: number } = {},
  ): Promise<ReadonlyArray<RunSummary>> {
    const where: string[] = []
    const params: Array<string | number> = []
    if (filter.job !== undefined) {
      where.push("(j.id = ? OR j.name = ?)")
      params.push(filter.job, filter.job)
    }
    if (filter.status !== undefined) {
      where.push("r.status = ?")
      params.push(filter.status)
    }
    if (filter.since !== undefined) {
      where.push("r.started_at >= ?")
      params.push(filter.since)
    }
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500)
    return (
      await this.db.all<Record<string, unknown>>(
        `SELECT r.*, j.name AS job FROM job_runs r JOIN jobs j ON j.id = r.job_id
         ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY r.started_at DESC, r.n DESC LIMIT ${limit}`,
        ...params,
      )
    ).map(runOf)
  }

  /** Runs going, or stopped waiting on someone: the rail's RUNNING. */
  live(): Promise<ReadonlyArray<RunSummary>> {
    return this.db
      .all<Record<string, unknown>>(
        `SELECT r.*, j.name AS job FROM job_runs r JOIN jobs j ON j.id = r.job_id
         WHERE r.status IN ('queued','running','waiting') ORDER BY r.started_at`,
      )
      .then((rows) => rows.map(runOf))
  }

  async steps(runId: string): Promise<ReadonlyArray<StepRow>> {
    return (
      await this.db.all<Record<string, unknown>>(
        "SELECT * FROM job_run_steps WHERE run_id = ? ORDER BY started_at, step, attempt",
        runId,
      )
    ).map((row) => ({
      step: String(row.step),
      attempt: Number(row.attempt),
      function_id: num(row.function_id),
      status: row.status as StepStatus,
      started_at: Number(row.started_at),
      ended_at: num(row.ended_at),
      output: row.output ?? null,
      exit_code: num(row.exit_code),
      error: (row.error as string | null) ?? null,
    }))
  }

  async stepStarted(
    runId: string,
    step: string,
    attempt: number,
    functionId: number | null,
    status: StepStatus = "running",
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO job_run_steps (run_id, step, attempt, function_id, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (run_id, step, attempt) DO UPDATE SET status = excluded.status, started_at = excluded.started_at,
         ended_at = NULL, error = NULL`,
      runId,
      step,
      attempt,
      functionId,
      status,
      this.now(),
    )
    await this.db.run("UPDATE job_runs SET step = ? WHERE id = ?", step, runId)
  }

  async stepEnded(
    runId: string,
    step: string,
    attempt: number,
    end: { status: StepStatus; output?: unknown; exit_code?: number | null; error?: string | null },
  ): Promise<void> {
    const output = end.output === undefined ? null : JSON.stringify(end.output)
    await this.db.run(
      `UPDATE job_run_steps SET status = ?, ended_at = ?, output = ?::jsonb, exit_code = ?, error = ?
       WHERE run_id = ? AND step = ? AND attempt = ?`,
      end.status,
      this.now(),
      output !== null && output.length > 64 * 1024 ? JSON.stringify({ truncated: true }) : output,
      end.exit_code ?? null,
      end.error ?? null,
      runId,
      step,
      attempt,
    )
  }

  /** Adds to a step's log, in order; past `logCap` the oldest chunks go. */
  async log(runId: string, step: string, attempt: number, text: string): Promise<void> {
    for (let at = 0; at < text.length; at += chunkCap) {
      await this.db.run(
        `INSERT INTO job_run_logs (run_id, step, attempt, seq, chunk)
         VALUES (?, ?, ?, (SELECT coalesce(max(seq), 0) + 1 FROM job_run_logs WHERE run_id = ? AND step = ? AND attempt = ?), ?)`,
        runId,
        step,
        attempt,
        runId,
        step,
        attempt,
        text.slice(at, at + chunkCap),
      )
    }
    await this.db.run(
      `DELETE FROM job_run_logs WHERE run_id = ? AND step = ? AND attempt = ? AND seq <= (
         SELECT max(seq) - ? FROM job_run_logs WHERE run_id = ? AND step = ? AND attempt = ?)`,
      runId,
      step,
      attempt,
      Math.floor(logCap / chunkCap),
      runId,
      step,
      attempt,
    )
  }

  async readLog(runId: string, step: string, attempt?: number): Promise<string> {
    const rows = await this.db.all<{ chunk: string }>(
      `SELECT chunk FROM job_run_logs WHERE run_id = ? AND step = ?
         AND attempt = coalesce(?, (SELECT max(attempt) FROM job_run_logs WHERE run_id = ? AND step = ?))
       ORDER BY seq`,
      runId,
      step,
      attempt ?? null,
      runId,
      step,
    )
    return rows.map((row) => row.chunk).join("")
  }

  /** Runs and logs older than `days`, gone. */
  async prune(days: number): Promise<void> {
    await this.db.run(
      "DELETE FROM job_runs WHERE ended_at IS NOT NULL AND ended_at < ?",
      this.now() - days * 86400_000,
    )
    await this.db.run("DELETE FROM job_events WHERE handled AND at < ?", this.now() - 7 * 86400_000)
    // A job still late after this long is told of again: a reminder.
    await this.db.run("DELETE FROM job_alert_fired WHERE at < ?", this.now() - days * 86400_000)
  }

  // ---- events --------------------------------------------------------------

  /** An event that may fire jobs, kept until the clock has looked at it. */
  async emit(event: string, fields: Record<string, string>): Promise<void> {
    await this.db.run(
      "INSERT INTO job_events (event, fields, at) VALUES (?, ?::jsonb, ?)",
      event,
      JSON.stringify(fields),
      this.now(),
    )
  }

  async pendingEvents(): Promise<
    ReadonlyArray<{ seq: number; event: string; fields: Record<string, string>; at: number }>
  > {
    return (
      await this.db.all<{ seq: number; event: string; fields: Record<string, string>; at: number }>(
        "SELECT seq, event, fields, at FROM job_events WHERE NOT handled ORDER BY seq LIMIT 200",
      )
    ).map((row) => ({ ...row, seq: Number(row.seq), at: Number(row.at) }))
  }

  /** True for the one process that took it. */
  async takeEvent(seq: number): Promise<boolean> {
    return (
      (await this.db.run("UPDATE job_events SET handled = true WHERE seq = ? AND NOT handled", seq))
        .changes === 1
    )
  }
}
