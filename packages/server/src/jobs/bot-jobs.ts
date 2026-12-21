// Bots' chat jobs, fired by Jobs. Each bot's job (chat_jobs) gets a job here
// whose script is one `ctx.botJob(id)` and whose schedule is copied from it,
// so its firings have runs, logs and alerts like every other job's. The bot's
// job stays what a bot and its owner change (chat_job_* and the bot's job_*
// tools); `reconcile` copies each change here, and removes the job when the
// bot's job goes. A scheduled run fires the very time Chat's own pass would,
// under the same key (chat's `fireForLasso`), so the two never both fire it;
// once the job here has fired one, Chat's pass leaves that job to it.
import type { Jobs as ChatJobs, LassoFired, LassoJobRow } from "@lasso/chat-server"
import type { JobRunner } from "./runner.ts"
import type { ScheduleConfig } from "./spec.ts"
import { JobError, type JobStore, type JobView } from "./store.ts"

const marker = /ctx\.botJob\("(j_[A-Za-z0-9_-]+)"\)/

/** The script of the job that fires the bot's job `row`. */
export function botJobCode(row: Pick<LassoJobRow, "id" | "bot" | "name">): string {
  return `// ${row.bot}'s chat job "${row.name.replace(/[\r\n]/g, " ")}", fired here on the schedule copied from it.
// Change it with the bot's job tools (chat_job_update): lasso copies each change here and
// replaces an edit made here.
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

export class BotJobs {
  private reconciling = false

  constructor(
    private readonly store: JobStore,
    private readonly runner: Pick<JobRunner, "build">,
    private readonly chat: Pick<
      ChatJobs,
      "forLasso" | "linkLasso" | "fireForLasso" | "lassoRunState"
    >,
    private readonly log: (line: string) => void = console.log,
  ) {}

  /** `ctx.botJob`'s firing, as the SDK's op answers it. */
  async fire(
    id: string,
    scheduled: boolean,
    key: string,
  ): Promise<{ fired: "prompt" | "watch" | "already"; watch_run?: string }> {
    const out: LassoFired = await this.chat.fireForLasso(id, scheduled, key)
    if ("event_id" in out) return { fired: "prompt" }
    if ("run_id" in out) return { fired: "watch", watch_run: out.run_id }
    if ("skipped" in out) return { fired: "already" }
    if ("gone" in out) throw new JobError(`the bot's job ${id} is gone`, 404)
    if ("not_due" in out) {
      throw new JobError(
        `the bot's job's next time is ${out.not_due === null ? "none" : new Date(out.not_due).toISOString()}, not now: its schedule and this job's disagree`,
        409,
      )
    }
    if (out.refused === "run_in_progress") return { fired: "already" }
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
      for (const row of rows) {
        try {
          const job = row.lasso_job === null ? undefined : byId.get(row.lasso_job)
          if (job) kept.add(job.id)
          if (job && row.lasso_synced === versionOf(row) && botJobOf(job) === row.id) continue
          kept.add(await this.copy(row, job))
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
        if (of === undefined || ids.has(of) || kept.has(job.id) || job.owner_kind !== "bot")
          continue
        await this.store.remove(job.id).catch(() => undefined)
      }
    } catch (error) {
      this.log(`jobs: bots' jobs not copied: ${error instanceof Error ? error.message : error}`)
    } finally {
      this.reconciling = false
    }
  }

  /** Makes or brings up to date the job of `row`; answers its id. */
  private async copy(row: LassoJobRow, job: JobView | undefined): Promise<string> {
    // A one-off that has fired keeps its job, turned off, with its runs.
    const done = spent(row)
    const enabled = row.enabled === 1 && !done
    const spec = {
      code: botJobCode(row),
      settings: {
        one_at_a_time: true,
        timeout_seconds: row.command === null ? 300 : row.timeout_seconds + 300,
      },
    }
    const description = `Fires ${row.bot}'s chat job ${row.name}${row.command === null ? "" : " (a watch)"}.`
    let made = job
    if (!made) {
      const name = botJobName(row)
      const taken = await this.store.get(name)
      made = (await this.store.create({
        name: taken ? `${name.slice(0, 58)}-${row.id.slice(-5)}` : name,
        description,
        spec,
        enabled,
        owner_kind: "bot",
        owner: row.bot,
      })) as JobView
      // Linked at once, so a schedule that fails to copy is tried again on this job, not on a new one.
      await this.chat.linkLasso(row.id, made.id, null)
    } else if (
      made.spec.code !== spec.code ||
      JSON.stringify(made.spec.settings) !== JSON.stringify(spec.settings) ||
      made.enabled !== enabled ||
      made.description !== description
    ) {
      await this.store.update(made.id, { spec, enabled, description })
    }
    const schedules = (await this.store.list()).find((one) => one.id === made.id)?.triggers ?? []
    const want = scheduleOf(row)
    const own = schedules.filter((one) => one.kind === "schedule")
    const match = own.find((one) => sameSchedule(one.config, want))
    for (const one of own) if (one !== match) await this.store.removeTrigger(one.id)
    if (!match && !done) await this.store.addTrigger(made.id, "schedule", want)
    await this.chat.linkLasso(row.id, made.id, versionOf(row))
    void this.runner
      .build(made.id, (await this.store.must(made.id)).revision)
      .catch(() => undefined)
    return made.id
  }
}
