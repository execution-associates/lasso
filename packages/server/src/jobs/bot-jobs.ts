// Bots' chat jobs, fired by Jobs. Each bot's job (chat_jobs) gets a job here
// whose script is one `ctx.botJob(id)` and whose schedule is copied from it,
// so its firings have runs, logs and alerts like every other job's. The bot's
// job stays what a bot and its owner change (chat_job_* and the bot's job_*
// tools); `reconcile` copies each change here, puts back an edit made here to
// the script, settings or schedule, carries turning the job here on or off to
// the bot's job, and removes the job here once the bot's job goes. A
// scheduled run fires the very time Chat's own pass would, under the same key
// (chat's `fireForLasso`), so the two never both fire it; once the job here
// has fired one, Chat's pass leaves that job to it.
import type { Jobs as ChatJobs, LassoFired, LassoJobRow } from "@lasso/chat-server"
import type { JobRunner } from "./runner.ts"
import type { ScheduleConfig } from "./spec.ts"
import { JobError, type JobStore, type JobView } from "./store.ts"

const marker = /ctx\.botJob\("(j_[A-Za-z0-9_-]+)"\)/

/** How a firing by `ctx.botJob` came out, as its run's answer says. */
export type BotJobOutcome =
  /** A prompt queued for the bot. */
  | "prompt"
  /** A watch's command handed to the bot's channel; the run waits for it. */
  | "watch"
  /** That time was already fired (Chat's own pass, or an earlier try). */
  | "already"
  /** A watch whose last run is still going: this time is passed over, as Chat passes it. */
  | "busy"
  /** The bot's job is turned off. */
  | "off"
  /** The bot's job's next time is not this one. */
  | "not_due"
  /** A one-off whose bot's channel is away: tried again shortly, within its grace. */
  | "waiting"

/** The script of the job that fires the bot's job `row`. */
export function botJobCode(row: Pick<LassoJobRow, "id" | "bot" | "name">): string {
  return `// ${row.bot}'s chat job "${row.name.replace(/[\r\n]/g, " ")}", fired here on the schedule copied from it.
// Change it with the bot's job tools (chat_job_update): lasso copies each change here and
// puts back an edit made here. Turning this job on or off turns the bot's job on or off.
import { job } from "lasso/jobs"

export default job({ run: (ctx) => ctx.botJob(${JSON.stringify(row.id)}) })
`
}

/** The bot's job's id a job's script fires, if it is one of these. */
export function botJobOf(job: Pick<JobView, "spec">): string | undefined {
  return marker.exec(job.spec.code)?.[1]
}

/** The job's name here: the bot's, a dot, the job's, in the letters a job's name takes. */
export function botJobName(row: Pick<LassoJobRow, "bot" | "name">): string {
  return `${row.bot}.${row.name}`
    .replace(/[^A-Za-z0-9 _.-]+/g, "-")
    .slice(0, 64)
    .trim()
}

/** The schedule the bot's job has: its one time, or its cron in its zone. */
export function scheduleOf(row: LassoJobRow): ScheduleConfig {
  return row.once_at !== null
    ? { once_at: new Date(row.once_at).toISOString() }
    : { cron: row.cron, time_zone: row.time_zone }
}

/** A one-off that has fired: it has no time left. */
const spent = (row: LassoJobRow) => row.once_at !== null && row.next_run === null

/** What of the bot's job its job here was last copied from: its version, and whether its one time is spent. */
const versionOf = (row: LassoJobRow) => `${row.updated_at}${spent(row) ? " spent" : ""}`

const sameSchedule = (a: unknown, b: ScheduleConfig) => JSON.stringify(a) === JSON.stringify(b)

/** What the job here of `row` is to be. */
function wanted(row: LassoJobRow, now: number, onceGraceMs: number) {
  const done = spent(row)
  return {
    enabled: row.enabled === 1 && !done,
    // A one-off whose time went by a minute ago, unfired, has nothing left to
    // schedule (a trigger can't be set in the past): Chat fires it within its grace.
    schedule:
      done || (row.once_at !== null && row.once_at <= now - 60_000) ? undefined : scheduleOf(row),
    spec: {
      code: botJobCode(row),
      settings: {
        one_at_a_time: true,
        // A one-off may wait an hour for its bot's channel.
        timeout_seconds:
          (row.once_at !== null ? Math.ceil(onceGraceMs / 1000) : 0) +
          (row.command === null ? 300 : row.timeout_seconds + 300),
      },
    },
    description: `Fires ${row.bot}'s chat job ${row.name}${row.command === null ? "" : " (a watch)"}.`,
  }
}

export class BotJobs {
  private reconciling = false

  constructor(
    private readonly store: JobStore,
    private readonly runner: Pick<JobRunner, "build">,
    private readonly chat: Pick<
      ChatJobs,
      "forLasso" | "linkLasso" | "fireForLasso" | "lassoRunState" | "update" | "onceGraceMs"
    >,
    private readonly log: (line: string) => void = console.log,
    private readonly now: () => number = Date.now,
  ) {}

  /** `ctx.botJob`'s firing, as the SDK's op answers it; `at` is a scheduled run's time. */
  async fire(
    id: string,
    at: number | null,
    key: string,
  ): Promise<{ fired: BotJobOutcome; watch_run?: string; next?: string | null }> {
    const out: LassoFired = await this.chat.fireForLasso(id, at, key)
    if ("event_id" in out) return { fired: "prompt" }
    if ("run_id" in out) return { fired: "watch", watch_run: out.run_id }
    if ("skipped" in out) return { fired: "already" }
    if ("disabled" in out) return { fired: "off" }
    if ("waiting" in out) return { fired: "waiting" }
    if ("not_due" in out) {
      return {
        fired: "not_due",
        next: out.not_due === null ? null : new Date(out.not_due).toISOString(),
      }
    }
    if ("gone" in out) throw new JobError(`the bot's job ${id} is gone`, 404)
    if (out.refused === "run_in_progress") return { fired: "busy" }
    throw new JobError("the bot's channel is not connected, so the bot's job was dropped", 409)
  }

  async state(id: string, run: string) {
    return await this.chat.lassoRunState(id, run)
  }

  /** Brings the jobs here in step with the bots' jobs. Never rejects; a second call while one runs is skipped. */
  async reconcile(): Promise<void> {
    if (this.reconciling) return
    this.reconciling = true
    try {
      const rows = await this.chat.forLasso()
      const jobs = await this.store.list()
      const byId = new Map(jobs.map((job) => [job.id, job]))
      const kept = new Set<string>()
      const now = this.now()
      for (const row of rows) {
        try {
          let job = row.lasso_job === null ? undefined : byId.get(row.lasso_job)
          if (row.lasso_job !== null && !job) {
            // Its job here was deleted: the bot's job is Chat's own until a new one is made.
            await this.chat.linkLasso(row.id, null, null)
          }
          const want = wanted(row, now, this.chat.onceGraceMs)
          if (job) {
            kept.add(job.id)
            const same = row.lasso_synced === versionOf(row)
            const fits =
              job.spec.code === want.spec.code &&
              JSON.stringify(job.spec.settings) === JSON.stringify(want.spec.settings) &&
              job.description === want.description &&
              this.schedulesFit(job, want.schedule)
            if (same && fits && job.enabled === want.enabled) continue
            if (same && fits && !spent(row)) {
              // Turned on or off here: the bot's job follows, and its change comes back here.
              // One the bot's job won't take is put back to the bot's job's.
              const took = await this.chat
                .update(row.bot_id, row.id, { enabled: job.enabled })
                .then(
                  () => true,
                  () => false,
                )
              if (took) continue
            }
          }
          kept.add(await this.copy(row, job, want))
        } catch (error) {
          this.log(
            `jobs: ${row.bot}'s job ${row.name} not copied: ${error instanceof Error ? error.message : error}`,
          )
        }
      }
      // A job here whose bot's job is gone goes with it.
      const ids = new Set(rows.map((row) => row.id))
      for (const job of jobs) {
        const of = botJobOf(job)
        if (of === undefined || ids.has(of) || kept.has(job.id) || job.owner_kind !== "bot") {
          continue
        }
        await this.store.remove(job.id).catch(() => undefined)
      }
    } catch (error) {
      this.log(`jobs: bots' jobs not copied: ${error instanceof Error ? error.message : error}`)
    } finally {
      this.reconciling = false
    }
  }

  /** Its schedule triggers are the one it is to have, or none. */
  private schedulesFit(job: JobView, schedule: ScheduleConfig | undefined): boolean {
    const own = job.triggers.filter((one) => one.kind === "schedule")
    if (schedule === undefined) return own.length === 0
    const [only] = own
    return (
      own.length === 1 && only !== undefined && only.enabled && sameSchedule(only.config, schedule)
    )
  }

  /** Makes or brings up to date the job of `row`; answers its id. */
  private async copy(
    row: LassoJobRow,
    job: JobView | undefined,
    want: ReturnType<typeof wanted>,
  ): Promise<string> {
    const { spec, enabled, description } = want
    let id: string
    if (!job) {
      const name = botJobName(row)
      const taken = await this.store.get(name)
      id = (
        await this.store.create({
          name: taken ? `${name.slice(0, 58)}-${row.id.slice(-5)}` : name,
          description,
          spec,
          enabled,
          owner_kind: "bot",
          owner: row.bot,
        })
      ).id
      // Linked at once, so a schedule that fails to copy is tried again on this job, not on a new one.
      await this.chat.linkLasso(row.id, id, null)
    } else {
      id = job.id
      if (
        job.spec.code !== spec.code ||
        JSON.stringify(job.spec.settings) !== JSON.stringify(spec.settings) ||
        job.enabled !== enabled ||
        job.description !== description
      ) {
        // A UI given to the bot's job here stays: the chat job has none to copy.
        await this.store.update(id, {
          spec: job.spec.ui === undefined ? spec : { ...spec, ui: job.spec.ui },
          enabled,
          description,
        })
      }
    }
    const own = (job?.triggers ?? []).filter((one) => one.kind === "schedule")
    const schedule = want.schedule
    const match =
      schedule === undefined
        ? undefined
        : own.find((one) => one.enabled && sameSchedule(one.config, schedule))
    for (const one of own) if (one !== match) await this.store.removeTrigger(one.id)
    if (!match && schedule !== undefined) await this.store.addTrigger(id, "schedule", schedule)
    await this.chat.linkLasso(row.id, id, versionOf(row))
    const revision = (await this.store.must(id)).revision
    void this.runner.build(id, revision).catch(() => undefined)
    return id
  }
}
