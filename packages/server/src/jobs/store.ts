// Jobs in throne's database (schema.ts): each job with its script at every
// revision, its triggers, and every run with its steps, its log and the
// events sent to it. The runner (runner.ts) writes a run's rows as its
// script goes; the actions (api.ts) and the UI read them.
import type { Db } from "@throne/chat-server/pg"
import { nextFire, parseCron } from "@throne/chat-server"
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import type { Seal } from "../agent-secrets.ts"
import { readSecret, writeSecret } from "../secrets.ts"
import type { Build } from "./build.ts"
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

/**
 * How a webhook's caller proves it may start the job: `bearer`, its key in
 * `authorization: Bearer`; `standard`, a Standard Webhooks signature
 * (webhook-id, webhook-timestamp, webhook-signature) made with its `whsec_`
 * secret; `github`, GitHub's X-Hub-Signature-256 made with its secret.
 */
export type HookAuth = "bearer" | "standard" | "github"

export interface Trigger {
  readonly id: string
  readonly job_id: string
  readonly kind: TriggerKind
  readonly config: ScheduleConfig | EventConfig | Record<string, never>
  /** A webhook's: how its callers are checked. Every other trigger's is bearer, and means nothing. */
  readonly auth: HookAuth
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
  /** The trigger that started it, if one did. */
  readonly trigger_id: string | null
  readonly trigger_kind: string
  readonly status: RunStatus
  readonly step: string | null
  readonly started_at: number
  readonly ended_at: number | null
  readonly error: string | null
  readonly forked_from: string | null
  /** The run that started this one (run, map). */
  readonly parent_id: string | null
  /** Which try this is: 1, then one more for each retry settings.retries made. */
  readonly attempt: number
  /** A failed run that is to run again by itself (settings.retries): when. */
  readonly retry_at: number | null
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

/** What a step of a run is: a step's try, a sleep, a wait for an event, a child run. */
export type StepKind = "step" | "sleep" | "wait" | "child"

export interface StepRow {
  /** Its key: its name, numbered (#2) when the script uses the name again. */
  readonly step: string
  readonly attempt: number
  readonly kind: StepKind
  /** A sleep's or a wait's end. */
  readonly wake_at: number | null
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

const stepOf = (row: Record<string, unknown>): StepRow => ({
  step: String(row.step),
  attempt: Number(row.attempt),
  kind: (row.kind as StepKind | undefined) ?? "step",
  wake_at: num(row.wake_at),
  status: row.status as StepStatus,
  started_at: Number(row.started_at),
  ended_at: num(row.ended_at),
  output: row.output ?? null,
  exit_code: num(row.exit_code),
  error: (row.error as string | null) ?? null,
})

/**
 * A run's calls that have their answer, or their failure for good: the last
 * try of each. No join with itself, which is slow for a run of thousands.
 */
const answered = `(SELECT * FROM (
    SELECT DISTINCT ON (step) * FROM job_run_steps WHERE run_id = ? ORDER BY step, attempt DESC
  ) last WHERE status = 'succeeded' OR (status = 'failed' AND output->>'final' = 'true')) s`

const hash = (key: string) => createHash("sha256").update(key).digest("hex")

/** Where an HMAC webhook's secret is kept, sealed, in the `secrets` table. */
const hookSecretName = (triggerId: string) => `job-webhook:${triggerId}`
const sealedPrefix = "sealed:"

/** A webhook's new key or secret, in the form its kind's callers expect. */
const newHookKey = (auth: HookAuth): string =>
  auth === "bearer"
    ? `jwh_${randomBytes(24).toString("base64url")}`
    : auth === "standard"
      ? `whsec_${randomBytes(32).toString("base64")}`
      : randomBytes(32).toString("hex")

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
  auth: ((row.auth as HookAuth | null) ?? "bearer") as HookAuth,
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
  trigger_id: (row.trigger_id as string | null) ?? null,
  trigger_kind: String(row.trigger_kind),
  status: row.status as RunStatus,
  step: (row.step as string | null) ?? null,
  started_at: Number(row.started_at),
  ended_at: num(row.ended_at),
  error: (row.error as string | null) ?? null,
  forked_from: (row.forked_from as string | null) ?? null,
  parent_id: (row.parent_id as string | null) ?? null,
  attempt: Number(row.attempt ?? 1),
  retry_at: num(row.retry_at),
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
    /** Seals an HMAC webhook's secret, which must be read back to check a signature. */
    private readonly sealer?: Seal,
  ) {}

  /**
   * One write to job_runs at a time. A run's row is written by every step of
   * it, and a change of status moves the one row that numbers MCP events
   * (schema.ts, mcp_emit): a burst of webhooks, or of a map's steps, writing
   * side by side would use up its transactions' retries and refuse or fail runs.
   */
  private writing: Promise<unknown> = Promise.resolve()
  private inTurn<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.writing.then(write, write)
    this.writing = turn.catch(() => undefined)
    return turn
  }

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
      const revision = spec ? await this.nextRevision(job.id) : job.revision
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

  /** Past every revision there is, one being built included. */
  private async nextRevision(jobId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      "SELECT coalesce(max(revision), 0) + 1 AS n FROM job_versions WHERE job_id = ?",
      jobId,
    )
    return Number(row!.n)
  }

  private unchanged(job: Job, base: number): void {
    if (job.revision !== base) {
      throw new JobError(
        `${job.name} is at revision ${job.revision}, not ${base}: someone changed it. Read it again.`,
        409,
      )
    }
  }

  /**
   * Forgets a revision that did not go live. The live one is so always the
   * newest: a release from before drafts numbers its next save by it.
   */
  async discard(jobId: string, revision: number): Promise<void> {
    await this.db.run(
      `DELETE FROM job_versions WHERE job_id = ? AND revision = ?
         AND NOT EXISTS (SELECT 1 FROM jobs WHERE id = ? AND revision = ?)`,
      jobId,
      revision,
      jobId,
      revision,
    )
  }

  /** Refuses a name `update` would refuse, before anything else of a change is made. */
  async checkName(job: Job, name: string): Promise<void> {
    if (!jobName.test(name.trim())) {
      throw new JobError("a job's name is 1 to 64 letters, digits, spaces, _, . and -")
    }
    const other = await this.get(name.trim())
    if (other && other.id !== job.id) throw new JobError(`a job is already named ${name}`, 409)
  }

  /** Keeps a new revision that is not live yet, to be built first (`promote`). */
  async draft(ref: string, spec: JobSpec, base: number): Promise<number> {
    const checked = this.checked(spec)
    return this.db.tx(async () => {
      const job = await this.must(ref)
      this.unchanged(job, base)
      const revision = await this.nextRevision(job.id)
      await this.db.run(
        "INSERT INTO job_versions (job_id, revision, spec, at) VALUES (?, ?, ?::jsonb, ?)",
        job.id,
        revision,
        JSON.stringify(checked),
        this.now(),
      )
      return revision
    })
  }

  /** Makes a revision that built the live one, unless the job changed since `base`. */
  async promote(ref: string, revision: number, base: number): Promise<Job> {
    return this.db.tx(async () => {
      const job = await this.must(ref)
      this.unchanged(job, base)
      const spec = await this.specAt(job.id, revision)
      await this.db.run(
        "UPDATE jobs SET revision = ?, spec = ?::jsonb, updated_at = ? WHERE id = ?",
        revision,
        JSON.stringify(spec),
        this.now(),
        job.id,
      )
      return (await this.get(job.id))!
    })
  }

  /** A job's revisions, newest first, with how each built. */
  async revisions(
    jobId: string,
    limit = 50,
  ): Promise<ReadonlyArray<{ revision: number; at: number; build: Build | null }>> {
    const rows = await this.db.all<{ revision: number; at: number; build: Build | null }>(
      "SELECT revision, at, build FROM job_versions WHERE job_id = ? ORDER BY revision DESC LIMIT ?",
      jobId,
      limit,
    )
    return rows.map((row) => ({
      revision: Number(row.revision),
      at: Number(row.at),
      build: row.build,
    }))
  }

  async remove(ref: string): Promise<void> {
    const job = await this.must(ref)
    if ((await this.live()).some((run) => run.job_id === job.id)) {
      throw new JobError(
        job.spec.service
          ? `${job.name} is running; turn it off first`
          : `${job.name} has a run going; cancel it first`,
        409,
      )
    }
    await this.db.tx(async () => {
      await this.db.run(
        `DELETE FROM secrets WHERE name IN (SELECT 'job-webhook:' || id FROM job_triggers WHERE job_id = ?)`,
        job.id,
      )
      // A bot job moved from chat takes its chat row along, or a release from
      // before the move would bring it back.
      const chat = await this.db.get<{ t: string | null }>(
        "SELECT to_regclass('chat_jobs')::text AS t",
      )
      if (chat?.t) {
        await this.db.run(
          "DELETE FROM chat_jobs WHERE id IN (SELECT chat_job FROM job_bot_moves WHERE job_id = ?)",
          job.id,
        )
      }
      await this.db.run("DELETE FROM jobs WHERE id = ?", job.id)
    })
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
   * Adds a trigger to a job. A webhook's key or secret is answered here once:
   * a bearer key is kept only as its hash, an HMAC kind's secret sealed (it
   * is read back to check each signature).
   */
  async addTrigger(
    ref: string,
    kind: TriggerKind,
    config: ScheduleConfig | EventConfig | Record<string, never>,
    auth: HookAuth = "bearer",
  ): Promise<{ trigger: Trigger; key?: string }> {
    const job = await this.must(ref)
    if (job.spec.service) throw new JobError(`${job.name} is a service: nothing fires it`, 409)
    const id = `trg_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    const at = this.now()
    const next = kind === "schedule" ? nextOf(config as ScheduleConfig, at) : null
    if (kind === "schedule" && next === null) throw new JobError("that time has gone by")
    const webhook = kind === "webhook"
    const key = webhook ? newHookKey(auth) : undefined
    const sealed = webhook && auth !== "bearer" ? this.sealHook(key!) : undefined
    await this.db.tx(async () => {
      await this.db.run(
        `INSERT INTO job_triggers (id, job_id, kind, config, enabled, next_fire, key_hash, auth, created_at)
         VALUES (?, ?, ?, ?::jsonb, true, ?, ?, ?, ?)`,
        id,
        job.id,
        kind,
        JSON.stringify(webhook ? {} : config),
        next,
        webhook && auth === "bearer" ? hash(key!) : null,
        webhook ? auth : "bearer",
        at,
      )
      if (sealed !== undefined) await writeSecret(this.db, hookSecretName(id), sealed)
    })
    return { trigger: (await this.trigger(id))!, ...(key === undefined ? {} : { key }) }
  }

  async trigger(id: string): Promise<Trigger | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM job_triggers WHERE id = ?",
      id,
    )
    return row ? triggerOf(row) : undefined
  }

  /**
   * Changes a trigger. A webhook given another auth kind gets a new key or
   * secret for it, answered here once; the old one stops working at once.
   */
  async updateTrigger(
    id: string,
    patch: { enabled?: boolean; config?: ScheduleConfig | EventConfig; auth?: HookAuth },
  ): Promise<{ trigger: Trigger; key?: string }> {
    const trigger = await this.trigger(id)
    if (!trigger) throw new JobError(`no trigger ${id}`, 404)
    if (patch.auth !== undefined && trigger.kind !== "webhook") {
      throw new JobError("only a webhook has an auth kind")
    }
    const config = patch.config ?? trigger.config
    const enabled = patch.enabled ?? trigger.enabled
    const next =
      trigger.kind === "schedule" && enabled ? nextOf(config as ScheduleConfig, this.now()) : null
    const key =
      patch.auth !== undefined && patch.auth !== trigger.auth
        ? await this.rekey(trigger, patch.auth)
        : undefined
    await this.db.run(
      "UPDATE job_triggers SET config = ?::jsonb, enabled = ?, next_fire = ? WHERE id = ?",
      JSON.stringify(config),
      enabled,
      next,
      id,
    )
    return { trigger: (await this.trigger(id))!, ...(key === undefined ? {} : { key }) }
  }

  async removeTrigger(id: string): Promise<void> {
    const removed = await this.db.tx(async () => {
      await writeSecret(this.db, hookSecretName(id), "")
      return this.db.run("DELETE FROM job_triggers WHERE id = ?", id)
    })
    if (removed.changes === 0) throw new JobError(`no trigger ${id}`, 404)
  }

  /** A webhook's new key or secret, of the kind it has; the old one stops working at once. */
  async rotateWebhook(id: string): Promise<{ key: string; auth: HookAuth }> {
    const trigger = await this.trigger(id)
    if (!trigger || trigger.kind !== "webhook") throw new JobError(`no webhook ${id}`, 404)
    return { key: await this.rekey(trigger, trigger.auth), auth: trigger.auth }
  }

  /** Gives a webhook a new key of `auth`'s kind: a bearer key hashed, an HMAC secret sealed. */
  private async rekey(trigger: Trigger, auth: HookAuth): Promise<string> {
    if (auth !== "bearer" && "legacy_path" in trigger.config) {
      throw new JobError("a bot job's old address keeps the bearer key its callers send")
    }
    const key = newHookKey(auth)
    const sealed = auth === "bearer" ? undefined : this.sealHook(key)
    await this.db.tx(async () => {
      await this.db.run(
        "UPDATE job_triggers SET key_hash = ?, auth = ? WHERE id = ?",
        auth === "bearer" ? hash(key) : null,
        auth,
        trigger.id,
      )
      await writeSecret(this.db, hookSecretName(trigger.id), sealed ?? "")
    })
    return key
  }

  private sealHook(secret: string): string {
    if (!this.sealer) {
      throw new JobError("this throne has no key to seal a signed webhook's secret with", 503)
    }
    return `${sealedPrefix}${this.sealer.seal(secret)}`
  }

  /**
   * A bearer webhook that answers an earlier address of a bot's job,
   * `/hooks/bots/<bot>/<job>` or `/hooks/jobs/<j_id>`, with the key its
   * callers already send: only its hash is given (hashed as here), so the
   * key itself is never needed and they change nothing.
   */
  async legacyWebhook(ref: string, path: string, keyHash: string): Promise<Trigger> {
    const job = await this.must(ref)
    const id = `trg_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    await this.db.run(
      `INSERT INTO job_triggers (id, job_id, kind, config, enabled, next_fire, key_hash, created_at)
       VALUES (?, ?, 'webhook', ?::jsonb, true, NULL, ?, ?)`,
      id,
      job.id,
      JSON.stringify({ legacy_path: path }),
      keyHash,
      this.now(),
    )
    return (await this.trigger(id))!
  }

  /** The webhook trigger that answers a bot job's old address with this key, if one does and is on. */
  async botWebhook(path: string, key: string): Promise<Trigger | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      `SELECT * FROM job_triggers WHERE kind = 'webhook' AND enabled
         AND config->>'legacy_path' = ? AND key_hash = ?`,
      path,
      hash(key),
    )
    return row ? triggerOf(row) : undefined
  }

  /** A webhook trigger that is turned on, with its bearer key's hash (none for an HMAC kind). */
  async hook(id: string): Promise<{ trigger: Trigger; keyHash: string | null } | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM job_triggers WHERE id = ? AND kind = 'webhook' AND enabled",
      id,
    )
    return row
      ? { trigger: triggerOf(row), keyHash: (row.key_hash as string | null) ?? null }
      : undefined
  }

  /** Whether `key` is a bearer webhook's key. */
  opens(found: { trigger: Trigger; keyHash: string | null }, key: string): boolean {
    if (found.trigger.auth !== "bearer" || found.keyHash === null || key === "") return false
    const given = Buffer.from(hash(key))
    const kept = Buffer.from(found.keyHash)
    return given.length === kept.length && timingSafeEqual(given, kept)
  }

  /** An HMAC webhook's secret, opened, to check a signature with; never answered by an API. */
  async hookSecret(id: string): Promise<string | undefined> {
    const stored = await readSecret(this.db, hookSecretName(id))
    if (stored === undefined || !this.sealer || !stored.startsWith(sealedPrefix)) return undefined
    try {
      return this.sealer.open(stored.slice(sealedPrefix.length))
    } catch {
      return undefined
    }
  }

  /**
   * Notes a delivery's id (Standard Webhooks' webhook-id, GitHub's
   * X-GitHub-Delivery) for a while; false when that trigger has it already:
   * a replay.
   */
  async claimDelivery(triggerId: string, delivery: string, keepMs: number): Promise<boolean> {
    const now = this.now()
    const claimed = await this.db.run(
      `INSERT INTO job_hook_deliveries (trigger_id, delivery, expires_at) VALUES (?, ?, ?)
       ON CONFLICT (trigger_id, delivery) DO UPDATE SET expires_at = excluded.expires_at
       WHERE job_hook_deliveries.expires_at < ?`,
      triggerId,
      delivery,
      now + keepMs,
      now,
    )
    return claimed.changes === 1
  }

  /** Lets a delivery's id go again: its run did not start, so its sender's retry is no replay. */
  async releaseDelivery(triggerId: string, delivery: string): Promise<void> {
    await this.db.run(
      "DELETE FROM job_hook_deliveries WHERE trigger_id = ? AND delivery = ?",
      triggerId,
      delivery,
    )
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
   * moved it, so a firing is started once however many thrones look.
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
    parent_id?: string
    /** Which try of its run it is (a retry settings.retries made); 1 by default. */
    attempt?: number
    /** Refuse while another run of this job is going. */
    oneAtATime?: boolean
  }): Promise<RunSummary> {
    // One start of a job at a time: its run number, and one_at_a_time's check,
    // would otherwise race between two starts in the same moment.
    const begin = () =>
      this.db.tx(async () => {
        await this.db.get(
          "SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
          `job:${input.job.id}`,
        )
        if (input.oneAtATime) {
          const going = await this.db.get<{ n: number }>(
            "SELECT n FROM job_runs WHERE job_id = ? AND ended_at IS NULL AND id <> ? LIMIT 1",
            input.job.id,
            input.id,
          )
          if (going) {
            throw new JobError(`${input.job.name} runs one at a time: run ${going.n} is going`, 409)
          }
        }
        await this.db.run(
          `INSERT INTO job_runs (id, job_id, revision, n, trigger_id, trigger_kind, input, status, started_at, forked_from, parent_id, attempt)
         VALUES (?, ?, ?, (SELECT coalesce(max(n), 0) + 1 FROM job_runs WHERE job_id = ?), ?, ?, ?::jsonb, 'queued', ?, ?, ?, ?)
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
          input.parent_id ?? null,
          input.attempt ?? 1,
        )
      })
    await this.inTurn(begin)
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

  /** What a run's script answered as it ended. */
  async runOutput(id: string): Promise<unknown> {
    return (await this.db.get<{ output: unknown }>("SELECT output FROM job_runs WHERE id = ?", id))
      ?.output
  }

  /** Sets a run's state; a run that ended stays as it ended (a retry is a new run). */
  async markRun(
    id: string,
    status: RunStatus,
    detail: { step?: string | null; error?: string | null; output?: unknown } = {},
  ): Promise<void> {
    const ends = status === "succeeded" || status === "failed" || status === "cancelled"
    const mark = () =>
      this.db.run(
        `UPDATE job_runs SET status = ?, step = coalesce(?, step), error = ?,
         output = coalesce(?::jsonb, output),
         ended_at = CASE WHEN ? THEN coalesce(ended_at, ?) ELSE NULL END
       WHERE id = ? AND ended_at IS NULL`,
        status,
        detail.step ?? null,
        detail.error ?? null,
        detail.output === undefined ? null : JSON.stringify(detail.output),
        ends,
        this.now(),
        id,
      )
    await this.inTurn(mark)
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

  /** When an ended run is to run again by itself (settings.retries); null for never. */
  async setRetry(id: string, at: number | null): Promise<void> {
    await this.db.run("UPDATE job_runs SET retry_at = ? WHERE id = ?", at, id)
  }

  /** Clears a run's due retry; false when there was none (another clear came first). */
  async takeRetry(id: string): Promise<boolean> {
    const done = await this.db.run(
      "UPDATE job_runs SET retry_at = NULL WHERE id = ? AND retry_at IS NOT NULL",
      id,
    )
    return done.changes > 0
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
    ).map(stepOf)
  }

  /** A step's row as its try starts, or a sleep's or a wait's as it begins. */
  async stepStarted(
    runId: string,
    step: string,
    attempt: number,
    kind: StepKind = "step",
    status: StepStatus = "running",
    wakeAt: number | null = null,
    call: { readonly id: string; readonly from: string } | null = null,
  ): Promise<void> {
    // In turn: every step writes its run's row, and a step's own row reads it
    // (the foreign key). Steps side by side would refuse each other until one
    // has used up its transaction's retries and fails its run.
    await this.inTurn(async () => {
      await this.db.run(
        `INSERT INTO job_run_steps (run_id, step, attempt, kind, status, started_at, wake_at, call_id, call_from, began_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, nextval('job_step_seq'))
         ON CONFLICT (run_id, step, attempt) DO UPDATE SET status = excluded.status, started_at = excluded.started_at,
           ended_at = NULL, error = NULL, wake_at = excluded.wake_at,
           began_seq = excluded.began_seq, ended_seq = NULL`,
        runId,
        step,
        attempt,
        kind,
        status,
        this.now(),
        wakeAt,
        call?.id ?? null,
        call?.from ?? null,
      )
      await this.db.run("UPDATE job_runs SET step = ? WHERE id = ?", step, runId)
    })
  }

  /**
   * A try's end. The end the script is told of (not a try with more to come)
   * takes the next number, in the order replays keep (endedOrder); 0 for a
   * call made inside a step, which has no place in it.
   */
  async stepEnded(
    runId: string,
    step: string,
    attempt: number,
    end: { status: StepStatus; output?: unknown; exit_code?: number | null; error?: string | null },
    ordered = true,
  ): Promise<void> {
    const told =
      end.status === "succeeded" || (end.output as { final?: boolean } | null)?.final === true
    const output = end.output === undefined ? null : JSON.stringify(end.output)
    await this.db.run(
      `UPDATE job_run_steps SET status = ?, ended_at = ?, output = ?::jsonb, exit_code = ?, error = ?,
         ended_seq = ${!told ? "NULL" : ordered ? "nextval('job_step_seq')" : "0"}
       WHERE run_id = ? AND step = ? AND attempt = ?`,
      end.status,
      this.now(),
      output,
      end.exit_code ?? null,
      end.error ?? null,
      runId,
      step,
      attempt,
    )
  }

  /**
   * The calls of a run whose answers its script has had, in the order it had
   * them. A replay answers them in that order, so the script goes on as it
   * went. Rows from before the numbers go by their time.
   */
  async endedOrder(runId: string): Promise<ReadonlyArray<string>> {
    const rows = await this.db.all<{ step: string }>(
      `SELECT step FROM ${answered}
       WHERE ended_seq IS DISTINCT FROM 0 ORDER BY ended_seq NULLS FIRST, ended_at, started_at`,
      runId,
    )
    return rows.map((row) => row.step)
  }

  /**
   * Each call of a run as it was first made, in order: what the SDK knows it
   * by on a replay, and its key. With those of the run it picks up (retry):
   * a call that one had begun and not finished is still that call.
   */
  async calls(
    runId: string,
  ): Promise<ReadonlyArray<{ id: string; key: string; from: string; here: boolean }>> {
    const rows = await this.db.all<{
      call_id: string
      step: string
      call_from: string | null
      back: number
    }>(
      `WITH RECURSIVE line(id, back) AS (
         SELECT ?::text, 0
         UNION ALL
         SELECT r.forked_from, line.back + 1 FROM line JOIN job_runs r ON r.id = line.id
         WHERE r.forked_from IS NOT NULL
       )
       SELECT call_id, step, call_from, back FROM (
         SELECT DISTINCT ON (call_id) line.back, s.call_id, s.step, s.call_from, s.began_seq
         FROM job_run_steps s JOIN line ON line.id = s.run_id
         WHERE s.call_id IS NOT NULL ORDER BY call_id, line.back, s.attempt
       ) first ORDER BY back, began_seq`,
      runId,
    )
    return rows.map((row) => ({
      id: row.call_id,
      key: row.step,
      from: row.call_from ?? "",
      here: Number(row.back) === 0,
    }))
  }

  /** A step's latest try. */
  async lastTry(runId: string, step: string): Promise<StepRow | undefined> {
    const row = await this.db.get<Record<string, unknown>>(
      "SELECT * FROM job_run_steps WHERE run_id = ? AND step = ? ORDER BY attempt DESC LIMIT 1",
      runId,
      step,
    )
    return row && stepOf(row)
  }

  /** The sleeps and waits a run's script stopped on, and when the first of them ends. */
  async waits(runId: string): Promise<{ count: number; wakeAt: number | null }> {
    const row = await this.db.get<{ count: number; wake: number | null }>(
      `SELECT count(*)::int AS count, min(wake_at) AS wake FROM job_run_steps
       WHERE run_id = ? AND status = 'waiting'`,
      runId,
    )
    return { count: Number(row?.count ?? 0), wakeAt: num(row?.wake) }
  }

  /**
   * A new run picking up an ended one at `from`: every step that ended before
   * that step began is copied over as it answered, a failure the script
   * went on from too, so the replay skips it. The failure that ended the run
   * is not one of those: it is tried again.
   */
  async copyBefore(fromRun: string, toRun: string, from: string): Promise<number> {
    const first = await this.db.get<{ started_at: number; began_seq: number | null }>(
      `SELECT started_at, began_seq FROM job_run_steps WHERE run_id = ? AND step = ?
       ORDER BY attempt LIMIT 1`,
      fromRun,
      from,
    )
    if (!first) throw new JobError(`that run never reached ${from}`, 404)
    // The failure that ended the run: the last whose words are the run's.
    const ended = await this.db.get<{ step: string }>(
      `SELECT s.step FROM job_run_steps s JOIN job_runs r ON r.id = s.run_id
       WHERE r.id = ? AND r.status = 'failed' AND s.status = 'failed' AND s.output->>'final' = 'true'
         AND r.error <> '' AND strpos(s.error, r.error) > 0
       ORDER BY s.ended_seq DESC NULLS LAST, s.ended_at DESC LIMIT 1`,
      fromRun,
    )
    const copied = await this.db.run(
      `INSERT INTO job_run_steps (run_id, step, attempt, kind, status, started_at, ended_at, output, exit_code, error, wake_at, call_id, call_from, began_seq, ended_seq)
       SELECT ?, step, attempt, kind, status, started_at, ended_at, output, exit_code, error, wake_at, call_id, call_from, began_seq, ended_seq
       FROM ${answered} WHERE ended_at IS NOT NULL
         AND step IS DISTINCT FROM ?
         AND CASE WHEN ended_seq > 0 AND ?::bigint IS NOT NULL THEN ended_seq < ?::bigint ELSE ended_at <= ? END`,
      toRun,
      fromRun,
      ended?.step ?? null,
      first.began_seq,
      first.began_seq,
      first.started_at,
    )
    return copied.changes
  }

  /** An event for a run's waitFor; kept until a waitFor on its topic takes it. */
  async sendMail(runId: string, topic: string, value: unknown): Promise<void> {
    await this.db.run(
      "INSERT INTO job_run_mail (run_id, topic, value, at) VALUES (?, ?, ?::jsonb, ?)",
      runId,
      topic,
      JSON.stringify(value ?? null),
      this.now(),
    )
  }

  /** The oldest event on `topic` no waitFor has taken, now taken by `key`; or the one `key` took. */
  async takeMail(
    runId: string,
    topic: string,
    key: string,
  ): Promise<{ value: unknown } | undefined> {
    return this.db.tx(async () => {
      const mine = await this.db.get<{ value: unknown }>(
        "SELECT value FROM job_run_mail WHERE run_id = ? AND taken_by = ?",
        runId,
        key,
      )
      if (mine) return { value: mine.value }
      const next = await this.db.get<{ seq: number; value: unknown }>(
        `SELECT seq, value FROM job_run_mail WHERE run_id = ? AND topic = ? AND taken_by IS NULL
         ORDER BY seq LIMIT 1 FOR UPDATE`,
        runId,
        topic,
      )
      if (!next) return undefined
      await this.db.run("UPDATE job_run_mail SET taken_by = ? WHERE seq = ?", key, next.seq)
      return { value: next.value }
    })
  }

  /** How a revision was built: its packages' lock, or what went wrong. */
  async buildOf(jobId: string, revision: number): Promise<Build | undefined> {
    const row = await this.db.get<{ build: Build | null }>(
      "SELECT build FROM job_versions WHERE job_id = ? AND revision = ?",
      jobId,
      revision,
    )
    return row?.build ?? undefined
  }

  async setBuild(jobId: string, revision: number, build: Build): Promise<void> {
    await this.db.run(
      "UPDATE job_versions SET build = ?::jsonb WHERE job_id = ? AND revision = ?",
      JSON.stringify(build),
      jobId,
      revision,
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

  /** A log, one try's (a run's part) or all of them in order. */
  async readLog(runId: string, step: string, attempt?: number): Promise<string> {
    const rows = await this.db.all<{ chunk: string }>(
      `SELECT chunk FROM job_run_logs WHERE run_id = ? AND step = ? AND (?::int IS NULL OR attempt = ?)
       ORDER BY attempt, seq`,
      runId,
      step,
      attempt ?? null,
      attempt ?? null,
    )
    return rows.map((row) => row.chunk).join("")
  }

  /** The runs a run started (run, map), oldest first. */
  async children(runId: string): Promise<ReadonlyArray<RunSummary>> {
    return (
      await this.db.all<Record<string, unknown>>(
        `SELECT r.*, j.name AS job FROM job_runs r JOIN jobs j ON j.id = r.job_id
         WHERE r.parent_id = ? ORDER BY r.started_at, r.id`,
        runId,
      )
    ).map(runOf)
  }

  /** Runs and logs older than `days`, gone. */
  async prune(days: number): Promise<void> {
    await this.db.run(
      "DELETE FROM job_runs WHERE ended_at IS NOT NULL AND ended_at < ?",
      this.now() - days * 86400_000,
    )
    await this.db.run("DELETE FROM job_events WHERE handled AND at < ?", this.now() - 7 * 86400_000)
    await this.db.run("DELETE FROM job_hook_deliveries WHERE expires_at < ?", this.now())
    // A job still late after this long is told of again: a reminder.
    await this.db.run("DELETE FROM job_alert_fired WHERE at < ?", this.now() - days * 86400_000)
  }

  // ---- events --------------------------------------------------------------

  /** An event that may fire jobs, kept until the clock has looked at it. */
  async emit(event: string, fields: Record<string, unknown>): Promise<void> {
    await this.db.run(
      "INSERT INTO job_events (event, fields, at) VALUES (?, ?::jsonb, ?)",
      event,
      JSON.stringify(fields),
      this.now(),
    )
  }

  async pendingEvents(): Promise<
    ReadonlyArray<{ seq: number; event: string; fields: Record<string, unknown>; at: number }>
  > {
    return (
      await this.db.all<{
        seq: number
        event: string
        fields: Record<string, unknown>
        at: number
      }>("SELECT seq, event, fields, at FROM job_events WHERE NOT handled ORDER BY seq LIMIT 200")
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
