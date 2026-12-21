// Bots' jobs are Jobs. A job whose spec names a bot (`spec.bot`, a
// BotTarget) fires that bot: its script is one `ctx.botJob()`, and each run
// (a schedule's time, Run now, a webhook) hands the bot its prompt through
// chat's event queue, or for a watch runs its command in the bot's folder
// where the bot runs and hands the bot what it printed, when it printed
// something or failed. Every firing is a run, with its log, status and alerts.
//
// `BotTargets` is also chat's backend for them (chat's jobs.ts): the bot's
// job_* tools see its own jobs here, as do its owners' bot-jobs actions
// (bot-api.ts), owned by the bot (owner_kind "bot", owner its name), in chat's Job shape.
//
// `migrateBotJobs` moves each bot's chat job (chat_jobs) here once.
import {
  ApiError,
  type BotJob as ChatJob,
  type BotJobDraft,
  type BotJobsBackend,
  type BotPlace,
  type JobFiring,
  type Jobs as ChatJobs,
  type Trigger as ChatTrigger,
} from "@lasso/chat-server"
import type { Db } from "@lasso/chat-server/pg"
import { randomUUID } from "node:crypto"
import type { JobRunner } from "./runner.ts"
import { type BotTarget, botTargetCode, type JobSpec, type ScheduleConfig } from "./spec.ts"
import { JobError, type JobStore, type JobView, nextOf } from "./store.ts"

/** How long a one-off waits for its bot's channel, from its time. */
export const onceGraceMs = 60 * 60_000

/** What a bot job's run came to: its run's output, and what job_list shows of it. */
export interface BotRunState {
  readonly fired: "prompt" | "watch" | "waiting"
  /** queued, dropped_offline; a watch's silent, output, failed, timed_out. */
  readonly status?: string
  readonly event_id?: number
  readonly exit?: number
  readonly ms?: number
  /** A watch's failures in a row, this run's included. */
  readonly streak?: number
}

/** The job's name in Jobs: the bot's, a dot, the job's, in the letters a job's name takes. */
export function botJobName(bot: string, name: string): string {
  return `${bot}.${name}`
    .replace(/[^A-Za-z0-9 _.-]+/g, "-")
    .slice(0, 64)
    .trim()
}

/** The bot's job's id an earlier mirror Job's script fired (`ctx.botJob("j_…")`). */
export function botJobOf(job: { readonly spec: JobSpec }): string | undefined {
  return /ctx\.botJob\("(j_[A-Za-z0-9_-]+)"\)/.exec(job.spec.code)?.[1]
}

/** A bot job's settings: one run at a time, long enough for its command and, for a one-off, its wait for the bot. */
export function botSettings(target: BotTarget, once: boolean): NonNullable<JobSpec["settings"]> {
  return {
    one_at_a_time: true,
    timeout_seconds:
      (once ? Math.ceil(onceGraceMs / 1000) : 0) +
      (target.command === undefined ? 300 : (target.timeout_seconds ?? 120) + 300),
  }
}

const describe = (target: BotTarget) =>
  `Fires ${target.bot}'s job ${target.name}${target.command === undefined ? "" : " (a watch)"}.`

const iso = (ms: number | null | undefined): string | undefined =>
  ms === null || ms === undefined ? undefined : new Date(ms).toISOString()

const scheduleOf = (draft: Pick<BotJobDraft, "schedule" | "time_zone">): ScheduleConfig =>
  "cron" in draft.schedule
    ? { cron: draft.schedule.cron, time_zone: draft.time_zone }
    : { once_at: new Date(draft.schedule.once_at).toISOString() }

/** The same schedule: one cron in one zone, or one instant. */
function sameSchedule(a: unknown, b: ScheduleConfig): boolean {
  const x = a as Record<string, unknown>
  if ("once_at" in b)
    return typeof x.once_at === "string" && Date.parse(x.once_at) === Date.parse(b.once_at)
  return "cron" in b && x.cron === b.cron && x.time_zone === b.time_zone
}

/** A JobError as chat answers its callers: its status, its words. */
const asChat = (error: unknown): never => {
  if (error instanceof JobError) {
    throw new ApiError(
      error.status,
      error.status === 409 ? "conflict" : error.status === 404 ? "not_found" : "invalid_request",
      error.message,
    )
  }
  throw error
}

export interface BotTargetDeps {
  readonly store: JobStore
  readonly runner: Pick<JobRunner, "startRun" | "build" | "cancel">
  /** Chat's queue of each bot's events (chat's jobs.ts). */
  readonly chat: Pick<ChatJobs, "queue" | "watched" | "connected">
  /** Where a bot runs now: its folder, for a watch's command (bot-place.ts). */
  readonly reach: (bot: string) => Promise<BotPlace | null | undefined>
  readonly log?: (line: string) => void
  readonly now?: () => number
}

interface Watching {
  done: boolean
  state?: BotRunState
}

export class BotTargets implements BotJobsBackend {
  /** Each watch's command running in this process, by its run. */
  private readonly watches = new Map<string, Watching>()

  constructor(private readonly deps: BotTargetDeps) {}

  private get store() {
    return this.deps.store
  }

  private now() {
    return (this.deps.now ?? Date.now)()
  }

  // ---- the definitions, as chat's backend ------------------------------------

  /** The bot's own jobs here, each with what chat shows of it. */
  private async views(bot: string): Promise<JobView[]> {
    return (await this.store.list({ owner: bot })).filter(
      (one) => one.owner_kind === "bot" && one.spec.bot?.bot === bot,
    )
  }

  /** A job here in chat's Job shape. */
  private async shown(view: JobView): Promise<ChatJob> {
    const target = view.spec.bot as BotTarget
    const schedule = view.triggers.find((one) => one.kind === "schedule")
    const config = schedule?.config as Record<string, unknown> | undefined
    const once = typeof config?.once_at === "string" ? config.once_at : undefined
    const hook = view.triggers.find((one) => one.kind === "webhook" && one.enabled)
    const legacy = (hook?.config as { legacy_path?: unknown } | undefined)?.legacy_path
    const last = view.recent[0]
    const state = last ? ((await this.store.runOutput(last.id)) as BotRunState | null) : null
    const running = last !== undefined && last.ended_at === null
    const next = view.enabled && schedule?.enabled ? iso(schedule.next_fire) : undefined
    const status = running
      ? "running"
      : (state?.status ?? (last?.status === "failed" ? "failed" : undefined))
    return {
      id: view.id,
      bot: target.bot,
      name: target.name,
      message: target.message,
      cron: typeof config?.cron === "string" ? config.cron : "",
      ...(once === undefined
        ? {}
        : { once_at: new Date(once).toISOString(), done: (schedule?.next_fire ?? null) === null }),
      time_zone: target.time_zone,
      enabled: view.enabled,
      ...(next ? { next_run: next } : {}),
      ...(last ? { last_run: new Date(last.started_at).toISOString(), last_run_id: last.id } : {}),
      ...(status ? { last_status: status } : {}),
      ...(target.command === undefined
        ? {}
        : {
            command: target.command,
            timeout_seconds: target.timeout_seconds ?? 120,
            ...(state?.exit === undefined ? {} : { last_exit: state.exit }),
            ...(state?.ms === undefined ? {} : { last_ms: state.ms }),
          }),
      running,
      webhook: hook !== undefined,
      ...(hook && typeof legacy !== "string" ? { webhook_path: `/hooks/jobs/${hook.id}` } : {}),
      ...(typeof legacy === "string" ? { legacy_path: legacy } : {}),
      created_by: target.created_by ?? "owner",
      created_at: new Date(view.created_at).toISOString(),
      updated_at: new Date(view.updated_at).toISOString(),
    }
  }

  async list(bot: string): Promise<ChatJob[]> {
    const jobs = await Promise.all((await this.views(bot)).map((one) => this.shown(one)))
    return jobs.sort((a, b) => a.name.localeCompare(b.name))
  }

  private async view(bot: string, ref: string): Promise<JobView | undefined> {
    const views = await this.views(bot)
    return views.find((one) => one.id === ref) ?? views.find((one) => one.spec.bot?.name === ref)
  }

  private async mustView(bot: string, ref: string): Promise<JobView> {
    const view = await this.view(bot, ref)
    if (!view) throw new ApiError(404, "not_found", "Not found.")
    return view
  }

  async get(bot: string, ref: string): Promise<ChatJob | undefined> {
    const view = await this.view(bot, ref)
    return view ? await this.shown(view) : undefined
  }

  private specOf(bot: string, draft: BotJobDraft, by: "owner" | "bot"): JobSpec {
    const bot_: BotTarget = {
      bot,
      name: draft.name,
      message: draft.message,
      time_zone: draft.time_zone,
      ...(draft.command === null
        ? {}
        : { command: draft.command, timeout_seconds: draft.timeout_seconds }),
      created_by: by,
    }
    return {
      code: botTargetCode,
      bot: bot_,
      settings: botSettings(bot_, "once_at" in draft.schedule),
    }
  }

  /** A name no other job has: the bot's and the job's, or that with a tail. */
  private async freeName(bot: string, name: string, self?: string): Promise<string> {
    const wanted = botJobName(bot, name)
    const taken = await this.store.get(wanted)
    if (!taken || taken.id === self) return wanted
    return `${wanted.slice(0, 58)}-${randomUUID().slice(0, 5)}`
  }

  async create(bot: string, draft: BotJobDraft, by: "owner" | "bot"): Promise<ChatJob> {
    const spec = this.specOf(bot, draft, by)
    const job = await this.store
      .create({
        name: await this.freeName(bot, draft.name),
        description: describe(spec.bot as BotTarget),
        spec,
        enabled: draft.enabled,
        owner_kind: "bot",
        owner: bot,
      })
      .catch(asChat)
    try {
      await this.store.addTrigger(job.id, "schedule", scheduleOf(draft))
    } catch (error) {
      await this.store.remove(job.id).catch(() => undefined)
      asChat(error)
    }
    void this.deps.runner.build(job.id, job.revision).catch(() => undefined)
    return await this.shown(await this.mustView(bot, job.id))
  }

  async update(bot: string, id: string, draft: BotJobDraft): Promise<ChatJob> {
    const view = await this.mustView(bot, id)
    const created = view.spec.bot?.created_by ?? "owner"
    const spec = {
      ...this.specOf(bot, draft, created),
      ...(view.spec.ui ? { ui: view.spec.ui } : {}),
    }
    const changed = JSON.stringify(spec) !== JSON.stringify(view.spec)
    const job = await this.store
      .update(view.id, {
        name: await this.freeName(bot, draft.name, view.id),
        description: describe(spec.bot as BotTarget),
        enabled: draft.enabled,
        ...(changed ? { spec } : {}),
      })
      .catch(asChat)
    const want = scheduleOf(draft)
    const own = view.triggers.filter((one) => one.kind === "schedule")
    const kept = own.find((one) => sameSchedule(one.config, want))
    try {
      for (const one of own) if (one !== kept) await this.store.removeTrigger(one.id)
      if (!kept) await this.store.addTrigger(view.id, "schedule", want)
      else if (draft.enabled && !view.enabled && "cron" in want) {
        // Turned on again: its next time is from now, not from when it was turned off.
        await this.store.updateTrigger(kept.id, { enabled: true })
      }
    } catch (error) {
      asChat(error)
    }
    if (changed) void this.deps.runner.build(job.id, job.revision).catch(() => undefined)
    return await this.shown(await this.mustView(bot, view.id))
  }

  async remove(bot: string, id: string): Promise<void> {
    const view = await this.mustView(bot, id)
    for (const run of await this.store.live()) {
      if (run.job_id === view.id)
        await this.deps.runner.cancel(run.id, "its job was deleted").catch(() => undefined)
    }
    await this.store.remove(view.id).catch(asChat)
  }

  async runNow(bot: string, id: string): Promise<{ run_id: string }> {
    const view = await this.mustView(bot, id)
    const run = await this.deps.runner.startRun(view.id, { trigger_kind: "manual" }).catch(asChat)
    return { run_id: run.id }
  }

  // ---- firing, as the SDK's `ctx.botJob()` asks ------------------------------

  /** The run's job, at the revision it runs, and what fires it. */
  private async target(runId: string) {
    const run = await this.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    const spec = await this.store.specAt(run.job_id, run.revision)
    const target = spec.bot
    if (!target) throw new JobError(`${run.job} fires no bot: its spec has no bot`, 422)
    const trigger: ChatTrigger =
      run.trigger_kind === "webhook"
        ? "webhook"
        : run.trigger_kind === "schedule" || run.trigger_kind === "retry"
          ? "schedule"
          : "manual"
    let payload: string | undefined
    if (trigger === "webhook") {
      const input = await this.store.runInput(runId)
      payload =
        typeof input === "string"
          ? input
          : input === null || input === undefined
            ? ""
            : JSON.stringify(input)
    }
    const firing: JobFiring = {
      job_id: run.job_id,
      bot: target.bot,
      job: {
        name: target.name,
        message: target.message,
        time_zone: target.time_zone,
        timeout_seconds: target.timeout_seconds ?? 120,
      },
      trigger,
      run_id: runId,
      ...(payload === undefined ? {} : { payload }),
    }
    return { run, target, firing }
  }

  /** Whether a run of a one-off may still wait for its bot: its schedule's firing, within the grace. */
  private async mayWait(
    run: { trigger_id: string | null; trigger_kind: string },
    due: number | null,
  ) {
    if (run.trigger_kind !== "schedule" || due === null || run.trigger_id === null) return false
    const trigger = await this.store.trigger(run.trigger_id)
    return (
      trigger !== undefined &&
      "once_at" in (trigger.config as object) &&
      this.now() - due < onceGraceMs
    )
  }

  private async settled(runId: string, state: BotRunState): Promise<BotRunState> {
    await this.store.markRun(runId, "running", { output: state })
    return state
  }

  /** `ctx.botJob()`: the run's firing, once. A watch's command is then under way. */
  async fire(runId: string, due: number | null): Promise<BotRunState & { watch_run?: string }> {
    const { run, target, firing } = await this.target(runId)
    if ((await this.deps.chat.connected(target.bot)) === undefined) {
      // A one-off's bot away at its time: it waits for it, within its grace.
      if (await this.mayWait(run, due)) return { fired: "waiting" }
      await this.settled(runId, {
        fired: target.command === undefined ? "prompt" : "watch",
        status: "dropped_offline",
      })
      throw new JobError(`${target.bot}'s channel is not connected, so the job was dropped`, 409)
    }
    if (target.command === undefined) {
      const event = await this.deps.chat.queue(firing)
      if (event === undefined) {
        await this.settled(runId, { fired: "prompt", status: "dropped_offline" })
        throw new JobError(`${target.bot}'s channel is not connected, so the job was dropped`, 409)
      }
      return await this.settled(runId, { fired: "prompt", status: "queued", event_id: event })
    }
    this.startWatch(runId, target, firing)
    return { fired: "watch", watch_run: runId }
  }

  /** How a watch's run stands: running, or its end. */
  async state(runId: string): Promise<BotRunState & { running: boolean }> {
    let watching = this.watches.get(runId)
    if (!watching) {
      // Not in this process: ended before a restart (its output says), else run again.
      const kept = (await this.store.runOutput(runId)) as BotRunState | null
      if (kept?.status !== undefined) return { ...kept, running: false }
      const { target, firing } = await this.target(runId)
      if (target.command === undefined) throw new JobError("a prompt job has no command", 422)
      this.startWatch(runId, target, firing)
      watching = this.watches.get(runId) as Watching
    }
    return watching.done && watching.state
      ? { ...watching.state, running: false }
      : { fired: "watch", running: true }
  }

  private startWatch(runId: string, target: BotTarget, firing: JobFiring): void {
    if (this.watches.has(runId)) return
    const watching: Watching = { done: false }
    this.watches.set(runId, watching)
    void this.watch(runId, target, firing)
      .catch((error: unknown): BotRunState => {
        ;(this.deps.log ?? console.log)(`jobs: ${firing.job.name}'s watch ${runId}: ${error}`)
        return { fired: "watch", status: "failed", exit: -1 }
      })
      .then((state) => {
        watching.state = state
        watching.done = true
        setTimeout(() => this.watches.delete(runId), 10 * 60_000).unref?.()
      })
  }

  /** Runs the command in the bot's folder, then tells the bot what is worth its while. */
  private async watch(runId: string, target: BotTarget, firing: JobFiring): Promise<BotRunState> {
    const started = this.now()
    const place = await this.deps.reach(target.bot).catch(() => undefined)
    const result = place
      ? await place.runWatch({
          run_id: runId,
          job_id: firing.job_id,
          job: target.name,
          bot: target.bot,
          command: target.command as string,
          timeout_seconds: target.timeout_seconds ?? 120,
        })
      : {
          exit_code: 127,
          timed_out: false,
          output: `lasso cannot reach ${target.bot}'s folder: it runs nowhere now\n`,
          ms: this.now() - started,
        }
    const watched = await this.deps.chat.watched(firing, {
      exit: result.exit_code,
      kind: result.timed_out ? "timeout" : result.exit_code === 0 ? "ok" : "failure",
      text: result.output,
      streak_before: await this.streakBefore(firing.job_id, runId),
    })
    return await this.settled(runId, {
      fired: "watch",
      status: watched.status,
      exit: result.exit_code,
      ms: result.ms,
      streak: watched.streak,
    })
  }

  /** How many of the job's runs before this one failed in a row, as the last watch's run counted. */
  private async streakBefore(jobId: string, runId: string): Promise<number> {
    for (const run of await this.store.runs({ job: jobId, limit: 20 })) {
      if (run.id === runId || run.ended_at === null) continue
      const kept = (await this.store.runOutput(run.id)) as BotRunState | null
      if (typeof kept?.streak === "number") return kept.streak
    }
    return 0
  }
}

// ---- moving bots' chat jobs here -------------------------------------------

interface ChatJobRow {
  id: string
  bot: string
  name: string
  message: string
  cron: string
  once_at: number | null
  time_zone: string
  enabled: number
  next_run: number | null
  webhook_key_hash: string | null
  legacy_hook: string | null
  command: string | null
  timeout_seconds: number
  created_by: "owner" | "bot"
  lasso_job: string | null
}

/**
 * Makes each bot's chat job (chat_jobs) a bot job here, once, in one
 * transaction: the Job that mirrored it (`<bot>.<job>`, its runs and history
 * kept) becomes it, else a new one does. Its schedule keeps its next time, so
 * no due firing is lost or fired twice; a spent one-off stays, done. Its
 * webhook answers its old address, `/hooks/jobs/<j_id>` or
 * `/hooks/bots/<bot>/<job>`, with the key its callers send (its hash moves).
 * What it had queued for its bot is the new job's. chat_jobs is left as it was.
 */
export async function migrateBotJobs(
  db: Db,
  store: JobStore,
  log: (line: string) => void = console.log,
  now: () => number = Date.now,
): Promise<number> {
  const exists = await db.get<{ t: string | null }>("SELECT to_regclass('chat_jobs')::text AS t")
  if (!exists?.t) return 0
  return await db.tx(async () => {
    const rows = await db.all<ChatJobRow>(
      `SELECT j.id, b.name AS bot, j.name, j.message, j.cron, j.once_at, j.time_zone, j.enabled, j.next_run,
              j.webhook_key_hash, j.legacy_hook, j.command, j.timeout_seconds, j.created_by, j.lasso_job
         FROM chat_jobs j JOIN chat_bots b ON b.id = j.bot_id
         WHERE NOT EXISTS (SELECT 1 FROM job_bot_moves m WHERE m.chat_job = j.id)
         ORDER BY j.created_at`,
    )
    if (rows.length === 0) return 0
    const all = await store.list()
    for (const row of rows) {
      const mirror =
        (row.lasso_job === null ? undefined : all.find((one) => one.id === row.lasso_job)) ??
        all.find((one) => botJobOf(one) === row.id)
      const target: BotTarget = {
        bot: row.bot,
        name: row.name,
        message: row.message,
        time_zone: row.time_zone,
        ...(row.command === null
          ? {}
          : {
              command: row.command,
              timeout_seconds: Math.min(Math.max(row.timeout_seconds, 1), 900),
            }),
        created_by: row.created_by,
      }
      const spec: JobSpec = {
        code: botTargetCode,
        bot: target,
        settings: botSettings(target, row.once_at !== null),
        ...(mirror?.spec.ui === undefined ? {} : { ui: mirror.spec.ui }),
      }
      const spent = row.once_at !== null && row.next_run === null
      const enabled = row.enabled === 1 && !spent
      let id: string
      if (mirror) {
        id = mirror.id
        await store.update(id, { spec, enabled, description: describe(target) })
        await db.run("UPDATE jobs SET owner_kind = 'bot', owner = ? WHERE id = ?", row.bot, id)
        await db.run("DELETE FROM job_triggers WHERE job_id = ? AND kind = 'schedule'", id)
      } else {
        const wanted = botJobName(row.bot, row.name)
        const name = (await store.get(wanted))
          ? `${wanted.slice(0, 58)}-${row.id.slice(-5)}`
          : wanted
        id = (
          await store.create({
            name,
            description: describe(target),
            spec,
            enabled,
            owner_kind: "bot",
            owner: row.bot,
          })
        ).id
      }
      // Its schedule, at the time it was next to fire.
      const config: ScheduleConfig =
        row.once_at !== null
          ? { once_at: new Date(row.once_at).toISOString() }
          : { cron: row.cron, time_zone: row.time_zone }
      let next = row.next_run
      if (next === null && row.once_at === null) {
        try {
          next = nextOf(config, now())
        } catch {
          next = null
        }
      }
      await db.run(
        `INSERT INTO job_triggers (id, job_id, kind, config, enabled, next_fire, key_hash, auth, created_at)
         VALUES (?, ?, 'schedule', ?::jsonb, true, ?, NULL, 'bearer', ?)`,
        `trg_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        id,
        JSON.stringify(config),
        next,
        now(),
      )
      // Its webhook, at its old address with its old key.
      if (row.webhook_key_hash !== null && row.command === null) {
        const path =
          row.legacy_hook !== null ? `/hooks/bots/${row.legacy_hook}` : `/hooks/jobs/${row.id}`
        const taken = await db.get(
          "SELECT 1 FROM job_triggers WHERE kind = 'webhook' AND config->>'legacy_path' = ?",
          path,
        )
        if (!taken) await store.legacyWebhook(id, path, row.webhook_key_hash)
      }
      // What it had queued, and its open reply keys, are the new job's.
      const queued = await db.all<{ id: number; body: string }>(
        "SELECT id, body FROM chat_bot_events WHERE job_id = ? AND state IN ('queued', 'claimed')",
        row.id,
      )
      for (const one of queued) {
        let body = one.body
        try {
          const gathered = JSON.parse(one.body) as Record<string, unknown>
          gathered.job = {
            name: target.name,
            message: target.message,
            time_zone: target.time_zone,
            timeout_seconds: target.timeout_seconds ?? 120,
          }
          body = JSON.stringify(gathered)
        } catch {
          // An empty body is a dropped event's: it stays as it is.
        }
        await db.run(
          "UPDATE chat_bot_events SET job_id = ?, body = ? WHERE id = ?",
          id,
          body,
          one.id,
        )
      }
      await db.run("UPDATE chat_event_tokens SET job_id = ? WHERE job_id = ?", id, row.id)
      await db.run(
        "INSERT INTO job_bot_moves (chat_job, job_id, at) VALUES (?, ?, ?)",
        row.id,
        id,
        now(),
      )
      log(`jobs: ${row.bot}'s chat job ${row.name} is the job ${id} now`)
    }
    return rows.length
  })
}
