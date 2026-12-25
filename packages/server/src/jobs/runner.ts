// What a job's run does on throne's machine. A run is its script, run in
// parts: each part runs its starter file in the revision's folder
// (build.ts) and ends when the script ends, fails, or stops to wait (exit
// 75). A part replays the script from the top, and the SDK (sdk/jobs.ts)
// asks throne, at `/api/job-sdk/<op>` on the local listener with the part's
// token, for what each step answered before; only steps not yet done run.
//
// A secret reaches the script only as an environment variable of a part,
// and every value is cut out (••••) of what throne keeps: the log, each
// step's answer and error, the run's output.
//
// A job that fires a bot (spec.bot) runs no script: throne fires it here
// (firePart), as the same workflow and the same recorded steps as
// `ctx.botJob()`, so either picks up a run the other began.
import type { Questions } from "../decisions/model.ts"
import type { PushItem } from "../push/model.ts"
import { createHash, randomBytes } from "node:crypto"
import { rmSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { supervise } from "../commands.ts"
import type { AgentSecrets } from "../agent-secrets.ts"
import { bun, type Build, buildRevision, built, refreshSdk } from "./build.ts"
import { retryDelaySeconds, secretsOf, hooksOf, type JobSpec } from "./spec.ts"
import {
  JobError,
  type Job,
  type JobStore,
  type RunSummary,
  type StepKind,
  type StepStatus,
} from "./store.ts"
import type { JobWorkService, PartEnd, RetryPlan, RunInput } from "./workflow.ts"
import { bothVariables } from "@throne/protocol"
import { starterFile } from "./former-name.ts"

/** A script going: its process, and how it ended. */
export interface Script {
  readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">
  readonly part: Part
  readonly ended: Promise<{ readonly code: number; readonly stderr: string }>
}

/** Starts, cancels and wakes runs: DBOS's, once it is up (durable.ts). */
export interface RunControl {
  readonly start: (id: string, input: RunInput, timeoutMs?: number) => Promise<void>
  readonly cancel: (id: string) => Promise<void>
  /** Wakes a run waiting between parts, to replay and look again. */
  readonly wake: (id: string) => Promise<void>
}

export interface RunnerDeps {
  readonly store: JobStore
  readonly secrets: Pick<AgentSecrets, "values">
  /** Where revisions' folders are kept: <root>/<job>/r<revision>. */
  readonly root: string
  /** The local listener, which the SDK calls, once it listens. */
  readonly localUrl: () => Promise<string>
  readonly sendToBot: (bot: string, text: string, clientId: string) => Promise<unknown>
  /** Takes an item for a webhook, by its id (or, from a script built before bindings, its name). */
  readonly push?: (source: string, item: PushItem) => Promise<unknown>
  /** Asks a decision model (decisions/). */
  readonly decide?: (input: {
    state: unknown
    questions: Questions
    model?: string | undefined
  }) => Promise<unknown>
  readonly createAgent: (args: {
    repo: string
    prompt: string
    title: string
  }) => Promise<{ address: string }>
  readonly agentIdle: (address: string) => boolean
  /** A job that fires a bot (bot-target.ts): its run's firing, and a watch's state. */
  readonly botJobs?: {
    readonly fire: (
      run: string,
      due: number | null,
    ) => Promise<{ fired: string; watch_run?: string }>
    readonly state: (run: string) => Promise<{ running: boolean; status?: string; exit?: number }>
    readonly online: (bot: string) => Promise<boolean>
  }

  /** After a run ends: events and alerts. */
  readonly ended?: (run: RunSummary) => Promise<void>
  /**
   * True once throne is shutting down (SIGTERM, SIGINT). A part whose script
   * dies then is not failed: it is left for DBOS to run again on the next start.
   */
  readonly stopping?: () => boolean
  /** A failed run whose retry was dropped but by a person: its failure, now told. */
  readonly unretried?: (run: RunSummary) => Promise<void>
  readonly log?: (line: string) => void
}

/** A step's answer is kept whole (a replay hands it back), up to this. */
const answerCap = 1 << 20
/** The exit of a script that stopped to wait (sdk/jobs.ts). */
const suspendedExit = 75
const mask = "••••"
/**
 * How long a part whose script a signal ended waits for throne's own signal
 * before it counts as failed: a restart signals the script and throne at once
 * (systemd's control-group kill), and the script's end can be seen first.
 */
const signalGraceMs = 3000
/** What a part answers when throne is going away: nothing, so DBOS checkpoints nothing. */
const never = () => new Promise<never>(() => {})
/** Where a run's own output goes: the log of its parts, each part a try. */
export const runLog = "run"

/** Cuts every secret value out of `text`; values shorter than 4 are left (they would cut words). */
export function redact(text: string, values: ReadonlyArray<string>): string {
  let out = text
  for (const value of [...values].sort((a, b) => b.length - a.length)) {
    if (value.length >= 4) out = out.split(value).join(mask)
  }
  return out
}

/**
 * Cuts secret values out of an answer, string by string, so a value with a
 * quote or a newline in it is found as written (not as JSON escapes it), and
 * a number or a boolean that is a secret becomes the mask instead of breaking
 * the JSON around it.
 */
export function redactJson(value: unknown, values: ReadonlyArray<string>): unknown {
  if (values.length === 0) return value
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return redact(item, values)
    if (typeof item === "number" || typeof item === "boolean") {
      const text = String(item)
      return redact(text, values) === text ? item : redact(text, values)
    }
    if (Array.isArray(item)) return item.map(walk)
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item).map(([key, inner]) => [redact(key, values), walk(inner)]),
      )
    }
    return item
  }
  return walk(value)
}

/**
 * A stream's text, masked as it is kept: what could still be the start of a
 * value split across two reads stays back until the next read, or the end.
 */
export class Masked {
  private held = ""
  private readonly hold: number
  constructor(private readonly values: ReadonlyArray<string>) {
    this.hold = Math.max(0, ...values.map((value) => value.length)) - 1
  }
  push(text: string): void {
    this.held += text
  }
  get size(): number {
    return this.held.length
  }
  /** What is safe to keep now, masked; with `end`, all of it. */
  take(end = false): string {
    const masked = redact(this.held, this.values)
    if (end || this.hold <= 0) {
      this.held = ""
      return masked
    }
    // Every whole value is masked already; only a value's start can be left
    // at the end, and it is shorter than the longest value.
    const cut = Math.max(0, masked.length - this.hold)
    this.held = masked.slice(cut)
    return masked.slice(0, cut)
  }
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`
/** The run a failed run's retry (settings.retries) is: one id, however often its step replays. */
const retryIdOf = (run: string) => `run_${sha(`retry:${run}`).slice(0, 20)}`

/** A part going now: its run, the secret values it was handed, how its script ended. */
export interface Part {
  readonly run: string
  readonly values: ReadonlyArray<string>
  output?: unknown
  error?: string
}

/** What a script pushed, as an item; undefined without a text. */
function pushedItem(given: unknown): PushItem | undefined {
  const one = (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>
  if (typeof one.text !== "string") return undefined
  const word = (value: unknown) =>
    typeof value === "string" && value !== "" ? value.slice(0, 500) : undefined
  const at = typeof one.at === "number" ? one.at : Date.parse(String(one.at ?? ""))
  const facts = one.facts
  return {
    id: word(one.id),
    at: Number.isFinite(at) ? at : undefined,
    from: word(one.from),
    title: word(one.title),
    text: one.text,
    ...(typeof one.note === "string" && one.note.trim() !== "" ? { note: one.note } : {}),
    ...(one.data === undefined ? {} : { data: one.data }),
    ...(typeof facts === "object" && facts !== null
      ? { facts: facts as Record<string, unknown> }
      : {}),
  }
}

/** How the error of a run that never began starts. */
export const notStarted = "it did not start: "

export class JobRunner implements JobWorkService {
  private controlled: RunControl | undefined
  /** Those waiting for DBOS to start (`ready`). */
  private readonly waiting = new Set<() => void>()
  /** DBOS's runs, once it has started: set when it starts, and runs start from then. */
  get control(): RunControl | undefined {
    return this.controlled
  }
  set control(control: RunControl | undefined) {
    this.controlled = control
    if (control === undefined) return
    for (const wake of this.waiting) wake()
    this.waiting.clear()
  }
  /** Parts going, by their token's hash. */
  private readonly parts = new Map<string, Part>()
  /** Each run's part going now, by its process group, for cancel. */
  private readonly groups = new Map<string, number>()
  /** The last build of each revision folder, so the next waits its turn. */
  private readonly building = new Map<string, Promise<void>>()

  constructor(private readonly deps: RunnerDeps) {}

  // ---- starting runs -------------------------------------------------------

  /**
   * Whether runs can start, waiting up to `ms` for DBOS to start: a throne
   * just started takes webhooks before it is up.
   */
  async ready(ms: number): Promise<boolean> {
    if (this.controlled) return true
    let wake = () => {}
    const woken = new Promise<void>((resolve) => {
      wake = resolve
      this.waiting.add(resolve)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    })
    await Promise.race([woken, late])
    clearTimeout(timer)
    this.waiting.delete(wake)
    return this.controlled !== undefined
  }

  /**
   * Starts a run of a job now: by hand, a schedule, a webhook, an event or
   * another run. Refused while DBOS is down, for a job turned off (but by
   * hand), and for a job that runs one at a time while one is going.
   */
  async startRun(
    ref: string,
    how: {
      trigger_kind: string
      trigger_id?: string
      input?: unknown
      id?: string
      parent_id?: string
    },
  ): Promise<RunSummary> {
    if (!this.control) throw new JobError("jobs are not running on this throne (DBOS is down)", 503)
    const job = await this.deps.store.must(ref)
    if (!job.enabled && how.trigger_kind !== "manual") {
      throw new JobError(`${job.name} is turned off`, 409)
    }
    // A prompt's webhook whose bot is away is refused, so its sender tries
    // again: a run would take the body and drop it.
    const bot = job.spec.bot
    if (how.trigger_kind === "webhook" && bot && bot.command === undefined) {
      if (this.deps.botJobs && !(await this.deps.botJobs.online(bot.bot))) {
        throw new JobError(`${bot.bot}'s channel is not connected, so the job was not queued`, 409)
      }
    }
    if (job.spec.service) {
      throw new JobError(`${job.name} is a service: restart_service starts it again`, 409)
    }
    const settings = job.spec.settings ?? {}
    // A start with its own id (a schedule's firing, an event's, a child) is
    // the same run however often it is asked for.
    if (how.id !== undefined) {
      const already = await this.deps.store.run(how.id)
      // Throne stopped between its row and its start: DBOS takes an id it has as the same run.
      if (already?.status === "queued") {
        const input = await this.deps.store.runInput(already.id)
        await this.launch(already.id, job, already.revision, already.trigger_kind, input)
        return (await this.deps.store.run(already.id))!
      }
      if (already) return already
    }
    const id = how.id ?? `run_${randomBytes(10).toString("hex")}`
    const input =
      how.input === undefined || how.input === null ? (settings.input ?? null) : how.input
    await this.deps.store.beginRun({
      id,
      job,
      revision: job.revision,
      trigger_kind: how.trigger_kind,
      ...(how.trigger_id === undefined ? {} : { trigger_id: how.trigger_id }),
      ...(how.parent_id === undefined ? {} : { parent_id: how.parent_id }),
      input,
      oneAtATime: settings.one_at_a_time === true,
    })
    await this.launch(id, job, job.revision, how.trigger_kind, input, how.trigger_id)
    return (await this.deps.store.run(id))!
  }

  private async launch(
    id: string,
    job: Job,
    revision: number,
    trigger_kind: string,
    input: unknown,
    trigger_id?: string,
  ) {
    // A run's timeout is throne's to keep (expire), not DBOS's: DBOS's would
    // stop the workflow without its end, and leave the run marked going.
    try {
      await this.control!.start(id, {
        job: job.id,
        revision,
        trigger_kind,
        ...(trigger_id === undefined ? {} : { trigger_id }),
        input,
      })
    } catch (failure) {
      // Never left queued: a one-at-a-time job would refuse every run after it.
      const why = failure instanceof Error ? failure.message : String(failure)
      await this.deps.store.markRun(id, "failed", { error: `${notStarted}${why}` })
      throw failure
    }
  }

  /**
   * A new run of an ended one, with its input and revision. from_step: the
   * steps that ended before that one began keep what they answered, and the
   * replay goes on from there; without it, the whole script again.
   */
  async retry(runId: string, fromStep?: string): Promise<RunSummary> {
    if (!this.control) throw new JobError("jobs are not running on this throne (DBOS is down)", 503)
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at === null) throw new JobError("that run is still going; cancel it first", 409)
    const job = await this.deps.store.must(run.job_id)
    if (run.trigger_kind === "service" || job.spec.service) {
      throw new JobError(`${job.name} is a service: restart_service starts it again`, 409)
    }
    const input = await this.deps.store.runInput(runId)
    const id = `run_${randomBytes(10).toString("hex")}`
    // Retried by hand: its tries count from 1 again, and a retry still due is
    // dropped first, so the two never both start; given back if this is refused.
    const due = (await this.deps.store.takeRetry(runId)) ? run.retry_at : null
    try {
      await this.deps.store.beginRun({
        id,
        job,
        revision: run.revision,
        trigger_kind: "retry",
        input,
        forked_from: runId,
        oneAtATime: job.spec.settings?.one_at_a_time === true,
      })
    } catch (failure) {
      if (due !== null) await this.deps.store.setRetry(runId, due)
      throw failure
    }
    if (fromStep !== undefined) await this.deps.store.copyBefore(runId, id, fromStep)
    await this.launch(id, job, run.revision, "retry", input)
    return (await this.deps.store.run(id))!
  }

  /**
   * After a run failed: when its job's settings.retries has tries left, the
   * seconds before it runs again, kept on the run as retry_at for the UI and
   * cancel_run. Not for a run another run started: that run's parent reads
   * how it ended, and has retries of its own.
   */
  private async planRetry(runId: string): Promise<number | undefined> {
    const run = await this.deps.store.run(runId)
    if (!run || run.status !== "failed" || run.parent_id !== null) return undefined
    const job = await this.deps.store.get(run.job_id)
    const settings = job?.spec.settings ?? {}
    if (!job?.enabled || run.attempt > (settings.retries ?? 0)) return undefined
    const seconds = retryDelaySeconds(settings, run.attempt)
    await this.deps.store.setRetry(runId, Date.now() + seconds * 1000)
    return seconds
  }

  /** Stops each run gone past its job's timeout, as timed out. Never rejects. */
  async expire(now = Date.now()): Promise<void> {
    try {
      for (const run of await this.deps.store.live()) {
        const spec = await this.deps.store.specAt(run.job_id, run.revision)
        const limit = spec.settings?.timeout_seconds
        if (limit !== undefined && now - run.started_at > limit * 1000) {
          await this.cancel(run.id, `timed out after ${limit} seconds`)
        }
      }
    } catch (failure) {
      this.deps.log?.(`jobs: timeouts stumbled: ${failure}`)
    }
  }

  /** Stops a run, its script and the runs it started. */
  async cancel(runId: string, why = "cancelled"): Promise<RunSummary> {
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at !== null) {
      // A failed run due to run again: cancelling it drops that retry.
      // Its retry's row may be made already (the retry step under way): cancelled too.
      if (await this.deps.store.takeRetry(runId)) {
        const made = await this.deps.store.run(retryIdOf(runId))
        if (made && made.ended_at === null) {
          // Its workflow may not be started yet; the row cancelled is enough then.
          await this.cancel(made.id, "its retry was dropped").catch(() => undefined)
        }
      }
      return (await this.deps.store.run(runId))!
    }
    if (run.trigger_kind === "service") {
      throw new JobError(`${run.job} is a service: turn it off to stop it`, 409)
    }
    // Marked before the kill: a part about to spawn looks again after it
    // records its group (runPart), so one of the two always sees the other.
    await this.deps.store.markRun(runId, "cancelled", { error: why })
    await this.control?.cancel(runId)
    this.kill(runId)
    for (const [hash, part] of this.parts) if (part.run === runId) this.parts.delete(hash)
    for (const child of await this.deps.store.live()) {
      if (child.parent_id === runId) await this.cancel(child.id, why)
    }
    const ended = (await this.deps.store.run(runId))!
    await this.deps.ended?.(ended).catch(() => undefined)
    // A cancelled workflow never reaches its own end, which wakes the parent.
    if (ended.parent_id !== null) {
      const parent = await this.deps.store.run(ended.parent_id)
      if (parent && parent.ended_at === null) {
        await this.control?.wake(ended.parent_id).catch(() => undefined)
      }
    }
    return ended
  }

  private kill(runId: string) {
    const pid = this.groups.get(runId)
    if (pid === undefined) return
    try {
      process.kill(-pid, "SIGKILL")
    } catch {}
  }

  /** An event for a run's waitFor(topic); kept until one takes it. */
  async send(runId: string, topic: string, value: unknown): Promise<void> {
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at !== null) throw new JobError(`run ${run.n} has ended`, 409)
    await this.deps.store.sendMail(runId, topic, value)
    await this.control?.wake(runId)
  }

  /** Builds a revision's folder now (as it is saved), and keeps how that went. */
  async build(jobId: string, revision: number): Promise<Build> {
    const spec = await this.deps.store.specAt(jobId, revision)
    // Throne fires a bot's job itself: there is no script to make ready.
    if (spec.bot) return { ok: true, at: Date.now() }
    const dir = join(this.deps.root, jobId, `r${revision}`)
    return this.once(dir, async () => {
      const done = await buildRevision(dir, spec)
      await this.deps.store.setBuild(jobId, revision, done)
      return done
    })
  }

  /** Builds a spec to see whether it would, keeping nothing. */
  async check(spec: JobSpec): Promise<Build> {
    if (spec.bot) return { ok: true, at: Date.now() }
    const dir = join(this.deps.root, `.check-${randomBytes(8).toString("hex")}`)
    try {
      return await buildRevision(dir, spec)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** One build of a folder at a time: a build starts by emptying it. */
  private once<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.building.get(dir) ?? Promise.resolve()).then(work, work)
    const settled = turn.then(
      () => undefined,
      () => undefined,
    )
    this.building.set(dir, settled)
    void settled.then(() => {
      if (this.building.get(dir) === settled) this.building.delete(dir)
    })
    return turn
  }

  // ---- the workflow's service ----------------------------------------------

  begin: JobWorkService["begin"] = async (run, input) => {
    const job = await this.deps.store.must(input.job)
    // A run throne started has its row already; this makes it for a recovered one.
    await this.deps.store.beginRun({
      id: run,
      job,
      revision: input.revision,
      trigger_kind: input.trigger_kind,
      ...(input.trigger_id === undefined ? {} : { trigger_id: input.trigger_id }),
      input: input.input,
    })
    await this.deps.store.markRun(run, "running")
    return { name: job.name }
  }

  end: JobWorkService["end"] = async (run, status, error) => {
    try {
      await this.deps.store.markRun(run, status, error === undefined ? {} : { error })
      const retryIn = status === "failed" ? await this.planRetry(run) : undefined
      const ended = await this.deps.store.run(run)
      if (!ended) return { parent: null }
      await this.deps.ended?.(ended)
      return { parent: ended.parent_id, ...(retryIn === undefined ? {} : { retryIn }) }
    } catch (failure) {
      this.deps.log?.(`jobs: run ${run} did not end cleanly: ${failure}`)
      const found = await this.deps.store.run(run).catch(() => undefined)
      // A retry planned before the stumble still happens, at its time.
      const retryIn =
        found?.retry_at == null
          ? undefined
          : Math.max(0, Math.ceil((found.retry_at - Date.now()) / 1000))
      return { parent: found?.parent_id ?? null, ...(retryIn === undefined ? {} : { retryIn }) }
    }
  }

  /**
   * A failed run's retry, its backoff over: the next try's row, under one id
   * (a replay of this step makes no second), its retry_at cleared. Nothing
   * when the retry was dropped (cancel_run, a retry by hand) or its job is
   * gone or turned off; wait while a one-at-a-time job has a run going.
   */
  prepareRetry: JobWorkService["prepareRetry"] = async (runId) => {
    try {
      const store = this.deps.store
      const run = await store.run(runId)
      if (!run) return { kind: "none" }
      const id = retryIdOf(runId)
      const startOf = (job: string, input: unknown): RetryPlan => ({
        kind: "start",
        id,
        input: { job, revision: run.revision, trigger_kind: "retry", input },
      })
      // Made already, by this step before throne stopped: start that one (once
      // started, DBOS takes its id again as the same run). Cancelled, nothing.
      const made = await store.run(id)
      if (made) {
        if (made.ended_at !== null) return { kind: "none" }
        return startOf(made.job_id, await store.runInput(id))
      }
      if (run.retry_at === null) return { kind: "none" }
      const job = await store.get(run.job_id)
      // Turned off, gone, or its retries lowered since it failed.
      if (!job?.enabled || run.attempt > (job.spec.settings?.retries ?? 0)) {
        await this.dropRetry(runId)
        return { kind: "none" }
      }
      const input = await store.runInput(runId)
      try {
        await store.beginRun({
          id,
          job,
          revision: run.revision,
          trigger_kind: "retry",
          input,
          forked_from: runId,
          attempt: run.attempt + 1,
          oneAtATime: job.spec.settings?.one_at_a_time === true,
        })
      } catch (failure) {
        if (failure instanceof JobError && failure.status === 409) return { kind: "wait" }
        throw failure
      }
      // cancel_run or a retry by hand cleared it meanwhile: theirs wins.
      if (!(await store.takeRetry(runId))) {
        await store.markRun(id, "cancelled", { error: "its retry was dropped" })
        return { kind: "none" }
      }
      return startOf(job.id, input)
    } catch (failure) {
      this.deps.log?.(`jobs: run ${runId} was not retried: ${failure}`)
      await this.dropRetry(runId)
      return { kind: "none" }
    }
  }

  /** A retry given up (its job turned off, its waits over): the failure it held back is told. */
  dropRetry: JobWorkService["dropRetry"] = async (runId) => {
    try {
      if (!(await this.deps.store.takeRetry(runId))) return
      const run = await this.deps.store.run(runId)
      if (run) await this.deps.unretried?.(run)
    } catch (failure) {
      this.deps.log?.(`jobs: run ${runId}: its dropped retry was not told: ${failure}`)
    }
  }

  /** One part of a run: its script from the top, until it ends or stops to wait. Never rejects. */
  part: JobWorkService["part"] = async (run, n) => {
    try {
      // No new script while throne shuts down: the part runs on the next start.
      if (this.stopping()) return await never()
      return await this.runPart(run, n)
    } catch (failure) {
      // What failed may be throne going away (its database closing): not the run's doing.
      if (this.stopping()) return await never()
      return { kind: "failed", error: failure instanceof Error ? failure.message : String(failure) }
    }
  }

  private stopping(): boolean {
    return this.deps.stopping?.() === true
  }

  /**
   * Whether a part's script that did not end well was ended by throne going
   * away. A signal's end (systemd signals the script and throne together)
   * waits a little for throne's own signal, which can come second.
   */
  private async cutOffByShutdown(proc: Bun.Subprocess): Promise<boolean> {
    if (this.stopping()) return true
    const code = proc.exitCode
    if (proc.signalCode === null && (code === null || code <= 128)) return false
    for (let waited = 0; waited < signalGraceMs; waited += 50) {
      await Bun.sleep(50)
      if (this.stopping()) return true
    }
    return false
  }

  private async runPart(runId: string, n: number): Promise<PartEnd> {
    const store = this.deps.store
    const run = await store.run(runId)
    if (!run) return { kind: "failed", error: `no run ${runId}` }
    if (run.ended_at !== null) return { kind: "failed", error: `run ${run.n} ${run.status}` }
    const job = await store.must(run.job_id)
    const spec = await store.specAt(job.id, run.revision)
    if (spec.bot) return await this.firePart(runId)
    const dir = join(this.deps.root, job.id, `r${run.revision}`)
    const script = await this.script(run, job, spec, dir, n)
    if ("error" in script) return { kind: "failed", error: script.error }
    const { proc, part } = script
    const { code, stderr } = await script.ended
    if (code === 0) {
      return { kind: "done", ...(part.output === undefined ? {} : { output: part.output }) }
    }
    // Throne is shutting down: whatever ended the script (a signal to its
    // group, an SDK call throne no longer answers), the part is left unanswered,
    // so DBOS checkpoints nothing and runs it again on recovery, finished
    // steps answered from job_run_steps. Failing it here would end the run.
    if (code !== 0 && code !== suspendedExit && (await this.cutOffByShutdown(proc))) {
      this.deps.log?.(`jobs: run ${runId} part ${n} cut off by shutdown; it runs again on start`)
      return never()
    }
    if (code === suspendedExit) {
      const waits = await store.waits(runId)
      if (waits.count === 0)
        return { kind: "failed", error: "the script stopped to wait on nothing" }
      await store.markRun(runId, "waiting")
      return { kind: "suspended", ...(waits.wakeAt === null ? {} : { wakeAt: waits.wakeAt }) }
    }
    return {
      kind: "failed",
      error: part.error ?? (stderr || `the script exited ${code}`),
    }
  }

  /**
   * A revision's script started for a run, in a process group of its own that
   * dies with throne, what it prints kept masked in the run's log.
   */
  async script(
    run: RunSummary,
    job: Job,
    spec: JobSpec,
    dir: string,
    n: number,
    more: Readonly<Record<string, string>> = {},
    /** Once it has exited, how long its output is waited for: a child that left its group may hold it open. */
    drainMs?: number,
  ): Promise<{ readonly error: string } | Script> {
    const store = this.deps.store
    const build = await this.once(dir, async () => {
      // Looked at again under the folder's turn: a build that just finished counts.
      const kept = await store.buildOf(job.id, run.revision)
      if (kept?.ok && built(dir, kept.lock)) {
        refreshSdk(dir)
        return kept
      }
      const done = await buildRevision(dir, spec, kept?.ok ? kept.lock : undefined)
      await store.setBuild(job.id, run.revision, done)
      return done
    })
    if (!build.ok) return { error: build.error ?? "its packages did not install" }
    const names = secretsOf(spec)
    let env: Record<string, string> = {}
    if (names.length > 0) {
      const got = await this.deps.secrets.values(names, false, `job ${job.name}`)
      const missing = Object.entries(got.missing)
      if (missing.length > 0) {
        return {
          error: missing.map(([name, why]) => `secret ${name}: ${why}`).join("; "),
        }
      }
      env = got.values
    }
    const values = Object.values(env)
    const token = `ljt_${randomBytes(24).toString("base64url")}`
    const runId = run.id
    const part: Part = { run: runId, values }
    this.parts.set(sha(token), part)
    await store.markRun(runId, "running")
    const runner = bun()
    const line = [...runner.command, starterFile].map(shellQuote).join(" ")
    const proc = Bun.spawn(["/bin/sh", "-c", supervise, "throne", line], {
      cwd: dir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      env: bothVariables({
        HOME: homedir(),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        ...runner.env,
        THRONE_URL: await this.deps.localUrl(),
        THRONE_JOB_TOKEN: token,
        THRONE_RUN_ID: runId,
        THRONE_RUN_N: String(run.n),
        THRONE_JOB: job.name,
        THRONE_JOB_INPUT: JSON.stringify((await store.runInput(runId)) ?? null),
        THRONE_JOB_SECRETS: names.join(","),
        ...more,
        ...env,
      }),
    })
    this.groups.set(runId, proc.pid)
    // Cancelled while its packages installed or its secrets were read.
    if ((await store.run(runId))?.ended_at !== null) {
      this.parts.delete(sha(token))
      this.kill(runId)
    }
    proc.stdin.write("start\n")
    proc.stdin.flush()
    // Kept raw a little past 4000, so a value its start cut is dropped whole.
    const longest = Math.max(0, ...values.map((value) => value.length))
    let stderrTail = ""
    let stderrCut = false
    // One buffer for each stream: a value written to one is never split by the other's text.
    const out = new Masked(values)
    const err = new Masked(values)
    let flushing = Promise.resolve()
    const flush = (end = false) => {
      const text = out.take(end) + err.take(end)
      if (text === "") return
      flushing = flushing.then(() => store.log(runId, runLog, n, text).catch(() => undefined))
    }
    const timer = setInterval(flush, 500)
    const read = async (stream: ReadableStream<Uint8Array>, isErr: boolean) => {
      const decoder = new TextDecoder()
      const into = isErr ? err : out
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true })
        into.push(text)
        if (isErr) {
          stderrTail += text
          if (stderrTail.length > 4000 + longest) {
            stderrTail = stderrTail.slice(-(4000 + longest))
            stderrCut = true
          }
        }
        if (into.size > 16 * 1024) flush()
      }
    }
    const ended = (async () => {
      const read_ = Promise.all([read(proc.stdout, false), read(proc.stderr, true)])
      await (drainMs === undefined
        ? read_
        : Promise.race([read_, proc.exited.then(() => Bun.sleep(drainMs))]))
      const code = await proc.exited
      clearInterval(timer)
      flush(true)
      await flushing
      try {
        proc.stdin.end()
      } catch {}
      this.parts.delete(sha(token))
      this.groups.delete(runId)
      const cut = (stderrCut ? stderrTail.slice(longest) : stderrTail).trim()
      return { code, stderr: redact(cut, values).slice(-4000) }
    })()
    return { proc, part, ended }
  }

  /** A service's start (services.ts): its revision's folder, and `more` in its environment. */
  async serve(run: RunSummary, job: Job, more: Readonly<Record<string, string>>) {
    const spec = await this.deps.store.specAt(job.id, run.revision)
    return this.script(
      run,
      job,
      spec,
      join(this.deps.root, job.id, `r${run.revision}`),
      1,
      more,
      2000,
    )
  }

  /**
   * A bot job's part: its bot fired, and a watch's command waited for. The
   * steps and their names are `ctx.botJob()`'s (sdk/jobs.ts): keep the two alike.
   */
  private async firePart(runId: string): Promise<PartEnd> {
    const { store, botJobs } = this.deps
    if (!botJobs) return { kind: "failed", error: "bots' jobs cannot be fired yet" }
    const part: Part = { run: runId, values: [] }
    const step = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
      const begun = (await this.sdkCall(part, "step/begin", { key })) as {
        done: boolean
        output?: T
        error?: string
        attempt: number
      }
      if (begun.done) {
        if (begun.error !== undefined) throw new Error(begun.error)
        return begun.output as T
      }
      const { attempt } = begun
      try {
        const output = await work()
        await this.sdkCall(part, "step/end", { key, attempt, ok: true, output })
        return output
      } catch (failure) {
        // Throne going away is not the step's failure: it runs again on the next start.
        if (this.stopping()) return await never()
        const error = failure instanceof Error ? failure.message : String(failure)
        await this.sdkCall(part, "step/end", { key, attempt, ok: false, error, final: true })
        throw failure
      }
    }
    await store.markRun(runId, "running")
    // A scheduled run's input says which time it fires; any other is Run now.
    const input = (await store.runInput(runId)) as { due?: unknown } | null | undefined
    const at = typeof input?.due === "string" ? Date.parse(input.due) : Number.NaN
    const due = Number.isFinite(at) ? at : null
    for (let n = 1; ; n++) {
      const nth = n === 1 ? "" : `#${n}`
      const fired = await step(`bot job${nth}`, () => botJobs.fire(runId, due))
      if (fired.fired !== "waiting") {
        const { watch_run: watch, ...answer } = fired
        const output =
          watch === undefined
            ? answer
            : await step("bot job ended", () => this.watchEnded(runId, botJobs.state))
        await this.sdkCall(part, "done", { output })
        return { kind: "done", output: part.output }
      }
      // A one-off whose bot's channel is away looks again in a while.
      const slept = (await this.sdkCall(part, "sleep", {
        key: `sleep 30s${nth}`,
        ms: 30_000,
      })) as { suspend?: boolean }
      if (slept.suspend) {
        const { wakeAt } = await store.waits(runId)
        await store.markRun(runId, "waiting")
        return { kind: "suspended", ...(wakeAt === null ? {} : { wakeAt }) }
      }
    }
  }

  /** A watch's end, once its command is done; throws when it failed, or its run was cancelled. */
  private async watchEnded(
    runId: string,
    look: NonNullable<RunnerDeps["botJobs"]>["state"],
  ): Promise<unknown> {
    for (;;) {
      if (this.stopping()) return await never()
      const { running, ...ended } = await look(runId)
      if (!running) {
        const why: Record<string, string> = {
          failed: `the watch's command failed (exit ${ended.exit})`,
          timed_out: "the watch's command timed out",
          dropped_offline: "the bot's channel is not connected, so the watch's output was dropped",
        }
        const failed = why[ended.status ?? ""]
        if (failed !== undefined) throw new Error(failed)
        return ended
      }
      // The database away for a moment says nothing of the run: looked at again.
      const run = await this.deps.store.run(runId).catch(() => undefined)
      if (run && run.ended_at !== null) throw new Error("cancelled")
      await Bun.sleep(500)
    }
  }

  // ---- the SDK's calls -------------------------------------------------------

  /**
   * `POST /api/job-sdk/<op>`: what a part's script asks of throne. Only on
   * the local listener (main.ts), only with a part's token, only about its run.
   */
  async serveSdk(request: Request, op: string): Promise<Response> {
    const header = request.headers.get("authorization") ?? ""
    const token = header.startsWith("Bearer ") ? header.slice(7) : ""
    const part = token === "" ? undefined : this.parts.get(sha(token))
    if (!part) return Response.json({ error: "no part of a run holds that token" }, { status: 401 })
    let body: Record<string, unknown>
    try {
      body = (await request.json()) as Record<string, unknown>
    } catch {
      return Response.json({ error: "expected JSON" }, { status: 400 })
    }
    if (body.run !== part.run)
      return Response.json({ error: "not this part's run" }, { status: 403 })
    try {
      return Response.json(await this.sdkCall(part, op, body))
    } catch (error) {
      const status = error instanceof JobError ? error.status : 500
      return Response.json(
        { error: redact(error instanceof Error ? error.message : String(error), part.values) },
        { status },
      )
    }
  }

  private async sdkCall(part: Part, op: string, body: Record<string, unknown>): Promise<unknown> {
    const store = this.deps.store
    const run = part.run
    const key = typeof body.key === "string" ? body.key.slice(0, 200) : ""
    const now = Date.now()
    /** A call's end; one made inside a step has no place in the order a replay keeps. */
    const ended = (attempt: number, end: Parameters<JobStore["stepEnded"]>[3]) =>
      store.stepEnded(run, key, attempt, end, body.nested !== true)
    const started = (
      attempt: number,
      kind: StepKind = "step",
      status: StepStatus = "running",
      wakeAt: number | null = null,
    ) =>
      store.stepStarted(
        run,
        key,
        attempt,
        kind,
        status,
        wakeAt,
        typeof body.id === "string" && typeof body.from === "string"
          ? { id: body.id.slice(0, 64), from: body.from.slice(0, 64) }
          : null,
      )
    switch (op) {
      case "history":
        return { order: await store.endedOrder(run), calls: await store.calls(run) }
      case "step/begin": {
        if (key === "") throw new JobError("a step needs its name")
        if (typeof body.again === "number") {
          await started(body.again)
          return { done: false, attempt: body.again }
        }
        const last = await store.lastTry(run, key)
        if (last?.status === "succeeded") {
          return { done: true, output: last.output, attempt: last.attempt }
        }
        if (last?.status === "failed" && (last.output as { final?: boolean } | null)?.final) {
          return { done: true, error: last.error ?? "failed", attempt: last.attempt }
        }
        const attempt = (last?.attempt ?? 0) + 1
        await started(attempt)
        return { done: false, attempt }
      }
      case "step/end": {
        const attempt = Number(body.attempt)
        if (body.ok === true) {
          const output = redactJson(body.output ?? null, part.values)
          if (JSON.stringify(output).length > answerCap) {
            await ended(attempt, {
              status: "failed",
              output: { final: true },
              error: "its answer is over 1 MB; keep big things in files and answer their paths",
            })
            throw new JobError(`step ${key}: its answer is over 1 MB`, 413)
          }
          await ended(attempt, { status: "succeeded", output })
        } else {
          await ended(attempt, {
            status: "failed",
            output: { final: body.final === true },
            error: redact(String(body.error ?? "failed"), part.values).slice(0, 16_000),
          })
        }
        return {}
      }
      case "sleep": {
        const last = await store.lastTry(run, key)
        if (last?.status === "succeeded") return {}
        if (last?.status === "waiting" && last.wake_at !== null && now >= last.wake_at) {
          await ended(last.attempt, { status: "succeeded" })
          return {}
        }
        if (!last) {
          const wake = now + Math.max(Number(body.ms) || 0, 0)
          await started(1, "sleep", "waiting", wake)
        }
        return { suspend: true }
      }
      case "wait": {
        const topic = String(body.topic ?? "")
        let last = await store.lastTry(run, key)
        if (last?.status === "succeeded") return { value: last.output ?? undefined }
        if (!last) {
          await started(1, "wait", "waiting", now + (Number(body.ms) || 0))
          last = await store.lastTry(run, key)
        }
        const mail = await store.takeMail(run, topic, key)
        if (mail) {
          await ended(1, { status: "succeeded", output: mail.value })
          return { value: mail.value }
        }
        if (last?.wake_at !== null && last?.wake_at !== undefined && now >= last.wake_at) {
          await ended(1, { status: "succeeded", output: null })
          return { value: undefined }
        }
        return { suspend: true }
      }
      case "child": {
        // A hash, not the key made safe: "X 2" and the second "X" would meet.
        const child = `${run}.c${sha(key).slice(0, 20)}`
        const kept = await store.lastTry(run, key)
        // Answered already, in this run or in the one it picks up (copyBefore).
        if (kept?.status === "succeeded") return kept.output
        if (kept?.status === "failed") throw new JobError(kept.error ?? "failed", 422)
        const found = await store.run(child)
        if (found && found.ended_at !== null) {
          const result = {
            run: child,
            status: found.status,
            output: await store.runOutput(child),
            ...(found.error === null ? {} : { error: found.error }),
          }
          if (!kept) await started(1, "child", "waiting")
          await ended(1, { status: "succeeded", output: result })
          return result
        }
        if (!found) {
          // Started first: a job that is not there fails the call, not a wait forever.
          try {
            await this.startRun(String(body.job), {
              trigger_kind: "job",
              input: body.input ?? null,
              id: child,
              parent_id: run,
            })
          } catch (failure) {
            // Kept, as a step's failure is: a script that catches it catches it on a replay too.
            if (failure instanceof JobError && failure.status < 500) {
              await started(1, "child")
              await ended(1, {
                status: "failed",
                output: { final: true },
                error: redact(failure.message, part.values),
              })
            }
            throw failure
          }
        }
        // Not only for one just started: throne may have stopped right after it was.
        if (kept?.status !== "waiting") await started(1, "child", "waiting")
        return { suspend: true }
      }
      case "bot": {
        const bot = String(body.bot)
        try {
          await this.deps.sendToBot(bot, String(body.text), `job-${run}-${key}`)
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error)
          throw new JobError(
            /not found/i.test(why)
              ? `there is no bot named ${bot}`
              : `${bot} did not take it: ${why}`,
            422,
          )
        }
        return { sent: true }
      }
      case "push": {
        if (!this.deps.push) throw new JobError("pushes cannot be taken yet", 503)
        const item = pushedItem(body.item)
        if (!item) throw new JobError("a push has a text", 400)
        let to = String(body.source ?? "")
        if (typeof body.hook === "string") {
          const going = await store.run(run)
          const spec = going && (await store.specAt(going.job_id, going.revision))
          const bound = spec && hooksOf(spec).find(([name]) => name === body.hook)
          if (!bound)
            throw new JobError(
              `this job has no webhook bound as ${body.hook.slice(0, 64)}: add it to its settings' hooks`,
              404,
            )
          to = bound[1]
        }
        try {
          await this.deps.push(to, {
            ...item,
            id: item.id ?? `job-${run}-${key}`,
          })
        } catch (error) {
          const status = (error as { status?: unknown }).status
          if (typeof status !== "number") throw error
          throw new JobError(error instanceof Error ? error.message : String(error), status)
        }
        return {}
      }
      case "decide": {
        if (!this.deps.decide) throw new JobError("decision models cannot be asked yet", 503)
        try {
          return await this.deps.decide({
            state: body.state,
            questions: (body.questions ?? {}) as Questions,
            model: typeof body.model === "string" ? body.model : undefined,
          })
        } catch (error) {
          throw new JobError(error instanceof Error ? error.message : String(error), 422)
        }
      }
      case "agent": {
        const made = await this.deps.createAgent({
          repo: String(body.repo ?? "scratch"),
          prompt: String(body.prompt ?? ""),
          title: String(body.title ?? `${(await store.run(run))?.job ?? "job"}: ${key}`),
        })
        return { address: made.address }
      }
      case "agent-idle":
        return { idle: this.deps.agentIdle(String(body.address)) }
      case "bot-job": {
        if (!this.deps.botJobs) throw new JobError("bots' jobs cannot be fired yet", 503)
        // A scheduled run (or a retry of one) fires its trigger's time; any other is Run now.
        const due = typeof body.due === "string" ? Date.parse(body.due) : Number.NaN
        return await this.deps.botJobs.fire(run, Number.isFinite(due) ? due : null)
      }
      case "bot-job-state": {
        if (!this.deps.botJobs) throw new JobError("bots' jobs cannot be fired yet", 503)
        return await this.deps.botJobs.state(run)
      }
      case "done":
        part.output = redactJson(body.output ?? null, part.values)
        await store.markRun(run, "running", { output: part.output })
        return {}
      case "fail":
        part.error = redact(String(body.error ?? "failed"), part.values).slice(0, 16_000)
        return {}
      default:
        throw new JobError(`no SDK call ${op}`, 404)
    }
  }
}
