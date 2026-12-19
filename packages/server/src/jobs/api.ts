// Jobs as actions (/api/jobs… and the tools of the same names): jobs, their
// triggers, and their runs with steps and logs. A webhook's key is answered
// once, when it is made or rotated, and never listed.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "../actions.ts"
import { AlertRule, type JobAlerts } from "./alerts.ts"
import type { JobRunner } from "./runner.ts"
import { EventConfig, JobSpec, ScheduleConfig, secretsOf } from "./spec.ts"
import { JobError, type JobStore, type OwnerKind, type RunStatus } from "./store.ts"

const S = Schema
const optional = Schema.optionalKey

// A GET's arguments come as the query's strings.
const Count = S.Union([S.Number, S.String])
const Flag = S.Union([S.Boolean, S.String])
const count = (value: number | string | undefined) =>
  value === undefined || value === "" ? undefined : Number(value)
const flag = (value: boolean | string | undefined) => value === true || value === "true"

const refused = (error: unknown): never => {
  if (error instanceof JobError) throw new ActionError(error.message, error.status)
  throw error
}

const guarded =
  <A, R>(run: (args: A) => Promise<R>) =>
  async (args: A): Promise<R> => {
    try {
      return await run(args)
    } catch (error) {
      return refused(error)
    }
  }

const specHelp =
  'The job\'s steps, run in order: {steps: [...], one_at_a_time?, timeout_seconds?}. A step is {kind, name, ...}: shell {command, cwd?, secrets?: [NAME], timeout_seconds?, retries?, backoff_seconds?} runs on this machine with each secret as an environment variable and LASSO_JOB_INPUT, LASSO_STEPS; http {url, method?, headers?, body?, secret_header?: {header, secret, template?: "Bearer {secret}"}}; bot {bot, message}; agent {repo (from list_repos, or "scratch"), prompt, title?, wait?}; wait {seconds}; wait_event {topic, timeout_seconds} (send_run_event wakes it); job {job, input?}; for_each {items (a JSON array), job, concurrency?}; parallel {steps: [...]}, side by side. Strings may hold {{input.x}}, {{steps.NAME.stdout}}, {{steps.NAME.json.x}}, {{run.id}}, {{job.name}}, each put into a shell command as one quoted word; never a secret.'

const triggerHelp =
  'schedule: {cron: "30 7 * * 1-5", time_zone: "America/Los_Angeles"} | {once_at: ISO time} | {every_seconds}; webhook: {} (answers its key once); event: {event: "agent_idle" | "run_ended" | "bot_message", match?: {repo, job, status, bot}}'

export function jobActions(deps: {
  readonly store: JobStore
  readonly runner: JobRunner
  readonly alerts?: JobAlerts
  /** Who is making a job: an agent's terminal, else the person. */
  readonly owner?: () => { kind: OwnerKind; name: string }
}): ReadonlyArray<LassoAction> {
  const { store, runner } = deps
  const owner = deps.owner ?? (() => ({ kind: "person" as const, name: "you" }))
  const jobView = async (ref: string) => {
    const job = await store.must(ref)
    const view = (await store.list()).find((one) => one.id === job.id)!
    return { job: { ...view, secrets: secretsOf(view.spec) } }
  }
  return [
    action({
      name: "list_jobs",
      description:
        "Lasso's jobs: each one's name, whether it is on, its steps, its triggers with when each next fires, and its last five runs.",
      method: "GET",
      path: "jobs",
      run: async () => ({ jobs: await store.list() }),
    }),
    action({
      name: "get_job",
      description:
        "One job by its name or id: its steps, triggers, the secrets it reads, and its last runs.",
      method: "GET",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(({ job }) => jobView(job)),
    }),
    action({
      name: "create_job",
      description: `Make a job. name: 1 to 64 letters, digits, spaces, _, . and -. spec: ${specHelp} Add what fires it with add_trigger; run_job runs it now.`,
      method: "POST",
      path: "jobs",
      input: S.Struct({
        name: S.String,
        description: optional(S.String),
        spec: JobSpec,
        enabled: optional(S.Boolean),
      }),
      run: guarded(async (input) => {
        const who = owner()
        const job = await store.create({ ...input, owner_kind: who.kind, owner: who.name })
        return jobView(job.id)
      }),
    }),
    action({
      name: "update_job",
      description:
        "Change a job: its name, description, whether it is on (enabled), or its spec (a new revision; runs going keep the one they started on).",
      method: "PATCH",
      path: "jobs/:job",
      input: S.Struct({
        job: S.String,
        name: optional(S.String),
        description: optional(S.String),
        spec: optional(JobSpec),
        enabled: optional(S.Boolean),
      }),
      run: guarded(async ({ job, ...patch }) => {
        const changed = await store.update(job, patch)
        return jobView(changed.id)
      }),
    }),
    action({
      name: "delete_job",
      description:
        "Delete a job with its triggers and its runs' history. Refused while a run is going.",
      method: "DELETE",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(async ({ job }) => {
        await store.remove(job)
        return { deleted: job }
      }),
    }),
    action({
      name: "run_job",
      description:
        "Run a job now, by hand, even one turned off. input: what its steps read as {{input}} (any JSON). Answers the run; get_run follows it.",
      method: "POST",
      path: "jobs/:job/runs",
      input: S.Struct({ job: S.String, input: optional(S.Unknown) }),
      run: guarded(async ({ job, input }) => ({
        run: await runner.startRun(job, { trigger_kind: "manual", input }),
      })),
    }),
    action({
      name: "list_runs",
      description:
        "Runs, newest first: those going (live), or of one job, in one state (queued, running, waiting, succeeded, failed, cancelled), since a time (epoch ms). Up to limit (100).",
      method: "GET",
      path: "runs",
      input: S.Struct({
        job: optional(S.String),
        status: optional(
          S.Literals(["queued", "running", "waiting", "succeeded", "failed", "cancelled"]),
        ),
        since: optional(Count),
        limit: optional(Count),
        live: optional(Flag.annotate({ description: "Only runs going or waiting, oldest first." })),
      }),
      run: async ({ live, job, status, since, limit }) => {
        if (flag(live)) return { runs: await store.live() }
        const filter: Parameters<JobStore["runs"]>[0] = {
          ...(job === undefined ? {} : { job }),
          ...(status === undefined ? {} : { status: status as RunStatus }),
          ...(count(since) === undefined ? {} : { since: count(since)! }),
          ...(count(limit) === undefined ? {} : { limit: count(limit)! }),
        }
        return { runs: await store.runs(filter) }
      },
    }),
    action({
      name: "get_run",
      description:
        "One run: how it stands, its input, and each step's tries with their outputs (secret values cut out as ••••). read_run_log has a step's log.",
      method: "GET",
      path: "runs/:run",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => {
        const found = await store.run(run)
        if (!found) throw new JobError(`no run ${run}`, 404)
        return {
          run: found,
          input: await store.runInput(run),
          steps: await store.steps(run),
          spec: await store.specAt(found.job_id, found.revision),
        }
      }),
    }),
    action({
      name: "read_run_log",
      description:
        "A step's log (stdout and stderr, as they came), its last try's unless attempt is given. Kept up to 1 MB a try; secret values cut out as ••••.",
      method: "GET",
      path: "runs/:run/log",
      input: S.Struct({ run: S.String, step: S.String, attempt: optional(Count) }),
      run: async ({ run, step, attempt }) => ({
        log: await store.readLog(run, step, count(attempt)),
      }),
    }),
    action({
      name: "cancel_run",
      description: "Stop a run that is going; a shell step's processes are killed with it.",
      method: "POST",
      path: "runs/:run/cancel",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => ({ run: await runner.cancel(run) })),
    }),
    action({
      name: "retry_run",
      description:
        "Run an ended run again, as a new run with the same input. from_step: pick up from that step, keeping what the steps before it answered; without it, the whole job from the start.",
      method: "POST",
      path: "runs/:run/retry",
      input: S.Struct({ run: S.String, from_step: optional(S.String) }),
      run: guarded(async ({ run, from_step }) => ({ run: await runner.retry(run, from_step) })),
    }),
    action({
      name: "send_run_event",
      description: "Wake a run's wait_event step that waits on topic, handing it value.",
      method: "POST",
      path: "runs/:run/events",
      input: S.Struct({ run: S.String, topic: S.String, value: optional(S.Unknown) }),
      run: guarded(async ({ run, topic, value }) => {
        await runner.send(run, topic, value ?? null)
        return { sent: topic }
      }),
    }),
    action({
      name: "add_trigger",
      description: `Make something start a job by itself. kind and config: ${triggerHelp}. A webhook answers its url and key once: POST to it with authorization: Bearer <key>, the body as the run's input.`,
      method: "POST",
      path: "jobs/:job/triggers",
      input: S.Struct({
        job: S.String,
        kind: S.Literals(["schedule", "webhook", "event"]),
        config: optional(S.Union([ScheduleConfig, EventConfig, S.Struct({})])),
      }),
      run: guarded(async ({ job, kind, config }) => {
        const made = await store.addTrigger(job, kind, (config ?? {}) as never)
        return {
          trigger: made.trigger,
          ...(made.key === undefined
            ? {}
            : { webhook: { path: `/hooks/jobs/${made.trigger.id}`, key: made.key } }),
        }
      }),
    }),
    action({
      name: "update_trigger",
      description: "Turn a trigger on or off, or change a schedule's or an event's config.",
      method: "PATCH",
      path: "triggers/:trigger",
      input: S.Struct({
        trigger: S.String,
        enabled: optional(S.Boolean),
        config: optional(S.Union([ScheduleConfig, EventConfig])),
      }),
      run: guarded(async ({ trigger, ...patch }) => ({
        trigger: await store.updateTrigger(trigger, patch),
      })),
    }),
    action({
      name: "remove_trigger",
      description: "Remove a trigger; its job stays.",
      method: "DELETE",
      path: "triggers/:trigger",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => {
        await store.removeTrigger(trigger)
        return { removed: trigger }
      }),
    }),
    action({
      name: "rotate_webhook",
      description: "A webhook trigger's new key, answered once; the old one stops working at once.",
      method: "POST",
      path: "triggers/:trigger/rotate",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => ({
        webhook: { path: `/hooks/jobs/${trigger}`, key: await store.rotateWebhook(trigger) },
      })),
    }),
    ...(deps.alerts === undefined ? [] : alertRuleActions(deps.alerts)),
  ]
}

function alertRuleActions(alerts: JobAlerts): ReadonlyArray<LassoAction> {
  return [
    action({
      name: "list_job_alerts",
      description:
        "The rules that send jobs' alerts to alert channels (list_alert_channels): each one's job (none: every job), when it sends, its channels, and when it last sent.",
      method: "GET",
      path: "job-alerts",
      run: async () => ({ rules: await alerts.rules() }),
    }),
    action({
      name: "add_job_alert",
      description:
        'Send an alert to channels (ids from list_alert_channels) when: {when: "failed"} a run fails; {when: "no_success", hours} a job has not succeeded in that long; {when: "longer_than", minutes} a run goes on that long. job: one job; leave it out for every job. Each is sent once for what it is about.',
      method: "POST",
      path: "job-alerts",
      input: S.Struct({
        job: optional(S.String),
        rule: AlertRule,
        channel_ids: S.Array(S.Number),
      }),
      run: guarded(async (input) => ({ rule: await alerts.add(input) })),
    }),
    action({
      name: "remove_job_alert",
      description: "Remove a job alert rule.",
      method: "DELETE",
      path: "job-alerts/:rule",
      input: S.Struct({ rule: S.String }),
      run: guarded(async ({ rule }) => {
        await alerts.remove(rule)
        return { removed: rule }
      }),
    }),
  ]
}
