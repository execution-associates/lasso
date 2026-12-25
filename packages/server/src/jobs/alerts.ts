// Alerts on jobs: rules that send to throne's alert channels (alerts.ts) when
// a run fails, when a job has not succeeded in its time, or when a run goes
// on too long. A rule is for one job or, with no job, for every job.
//
// A failure is told as its run ends (a run with retries left, after its last). The other two are looked at each
// minute, and each is told once for what it is about (job_alert_fired): a
// slow run once, a late job once until it next succeeds.
import { randomUUID } from "node:crypto"
import { Schema } from "effect"
import type { AlertEvent, Alerts } from "../alerts.ts"
import { JobError, type JobStore, type RunSummary } from "./store.ts"

const S = Schema

export const AlertRule = S.Union([
  S.Struct({ when: S.Literal("failed") }),
  S.Struct({ when: S.Literal("no_success"), hours: S.Number }),
  S.Struct({ when: S.Literal("longer_than"), minutes: S.Number }),
])
export type AlertRule = typeof AlertRule.Type

export interface JobAlertRule {
  readonly id: string
  readonly job_id: string | null
  readonly job: string | null
  readonly rule: AlertRule
  readonly channel_ids: ReadonlyArray<number>
  /** When it last sent. */
  readonly fired_at: number | null
}

type Send = Pick<Alerts, "sendJob">

const runPath = (run: string) => `/runs/${encodeURIComponent(run)}`

export class JobAlerts {
  constructor(
    private readonly store: JobStore,
    private readonly alerts: Send,
    private readonly log: (line: string) => void = console.log,
    private readonly now: () => number = Date.now,
  ) {}

  async rules(): Promise<ReadonlyArray<JobAlertRule>> {
    const rows = await this.store.db.all<Record<string, unknown>>(
      `SELECT r.*, j.name AS job, (SELECT max(at) FROM job_alert_fired f WHERE f.rule_id = r.id) AS fired_at
       FROM job_alert_rules r LEFT JOIN jobs j ON j.id = r.job_id ORDER BY r.created_at`,
    )
    return rows.map((row) => ({
      id: String(row.id),
      job_id: (row.job_id as string | null) ?? null,
      job: (row.job as string | null) ?? null,
      rule: row.rule as AlertRule,
      channel_ids: ((row.channel_ids as number[] | null) ?? []).map(Number),
      fired_at: row.fired_at === null || row.fired_at === undefined ? null : Number(row.fired_at),
    }))
  }

  /** Adds a rule; `job` absent is every job. */
  async add(input: {
    job?: string
    rule: AlertRule
    channel_ids: ReadonlyArray<number>
  }): Promise<JobAlertRule> {
    const rule = input.rule
    if (rule.when === "no_success" && !(rule.hours >= 1 && rule.hours <= 24 * 90)) {
      throw new JobError("no_success hours are 1 to 2160")
    }
    if (rule.when === "longer_than" && !(rule.minutes >= 1 && rule.minutes <= 7 * 1440)) {
      throw new JobError("longer_than minutes are 1 to 10080")
    }
    if (input.channel_ids.length === 0) throw new JobError("a rule needs a channel to send to")
    const job = input.job === undefined ? undefined : await this.store.must(input.job)
    const id = `jal_${randomUUID().replace(/-/g, "").slice(0, 16)}`
    await this.store.db.run(
      `INSERT INTO job_alert_rules (id, job_id, rule, channel_ids, created_at)
       VALUES (?, ?, ?::jsonb, ?::integer[], ?)`,
      id,
      job?.id ?? null,
      JSON.stringify(rule),
      `{${input.channel_ids.map((one) => Math.trunc(one)).join(",")}}`,
      this.now(),
    )
    return (await this.rules()).find((one) => one.id === id)!
  }

  async remove(id: string): Promise<void> {
    const gone = await this.store.db.run("DELETE FROM job_alert_rules WHERE id = ?", id)
    if (gone.changes === 0) throw new JobError(`no alert rule ${id}`, 404)
  }

  /** A run has ended: its job's failure rules, told once for it. */
  async ended(run: RunSummary): Promise<void> {
    // A run that runs again by itself (settings.retries) is told only if its last try fails.
    if (run.status !== "failed" || run.retry_at !== null) return
    for (const one of await this.rules()) {
      if (one.rule.when !== "failed" || (one.job_id !== null && one.job_id !== run.job_id)) continue
      await this.fire(one, run.id, {
        type: "job_failed",
        job: run.job,
        run: run.id,
        reason: `Run ${run.n} failed${run.attempt > 1 ? ` (try ${run.attempt})` : ""}${run.step ? ` at ${run.step}` : ""}${run.error ? `: ${run.error}` : ""}`,
        path: runPath(run.id),
      })
    }
  }

  /** Each minute: runs going on too long, jobs gone too long without a success. Never rejects. */
  async tick(): Promise<void> {
    try {
      const now = this.now()
      const rules = await this.rules()
      if (rules.length === 0) return
      const live = await this.store.live()
      for (const one of rules) {
        if (one.rule.when === "longer_than") {
          const limit = one.rule.minutes * 60_000
          for (const run of live) {
            if (one.job_id !== null && one.job_id !== run.job_id) continue
            if (run.trigger_kind === "service" || now - run.started_at < limit) continue
            await this.fire(one, run.id, {
              type: "job_slow",
              job: run.job,
              run: run.id,
              reason: `Run ${run.n} has been going ${Math.round((now - run.started_at) / 60_000)} minutes${run.step ? `, at ${run.step}` : ""}.`,
              path: runPath(run.id),
            })
          }
        } else if (one.rule.when === "no_success") {
          const window = one.rule.hours * 3600_000
          const jobs =
            one.job_id === null
              ? (await this.store.list()).filter((job) => job.enabled)
              : [await this.store.must(one.job_id)].filter((job) => job.enabled)
          for (const job of jobs) {
            // A service does not end, so it never succeeds: its failing is told of (services.ts).
            if (job.spec.service) continue
            const last = await this.store.db.get<{ at: number | null }>(
              "SELECT max(ended_at) AS at FROM job_runs WHERE job_id = ? AND status = 'succeeded'",
              job.id,
            )
            const since =
              last?.at === null || last?.at === undefined ? job.created_at : Number(last.at)
            if (now - since < window) continue
            await this.fire(one, `${job.id}:${since}`, {
              type: "job_late",
              job: job.name,
              reason: `No run has succeeded in ${one.rule.hours} hours.`,
              path: `/jobs/${encodeURIComponent(job.name)}`,
            })
          }
        }
      }
    } catch (error) {
      this.log(`jobs: alerts stumbled: ${error instanceof Error ? error.message : error}`)
    }
  }

  /** Sends once for `about`: marked first, so two thrones looking at once send once. */
  private async fire(
    one: JobAlertRule,
    about: string,
    ev: Omit<AlertEvent, "id" | "at">,
  ): Promise<void> {
    const marked = await this.store.db.run(
      `INSERT INTO job_alert_fired (rule_id, about, at) VALUES (?, ?, ?)
       ON CONFLICT (rule_id, about) DO NOTHING`,
      one.id,
      about,
      this.now(),
    )
    if (marked.changes === 0) return
    await this.alerts.sendJob(
      { ...ev, id: randomUUID().replace(/-/g, ""), at: new Date(this.now()).toISOString() },
      one.channel_ids,
    )
  }
}
