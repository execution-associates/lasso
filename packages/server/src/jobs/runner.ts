// What a job's run does on lasso's machine. A run is its script, run in
// parts: each part starts `bun .lasso-start.ts` in the revision's folder
// (build.ts) and ends when the script ends, fails, or stops to wait (exit
// 75). A part replays the script from the top, and the SDK (sdk/jobs.ts)
// asks lasso, at `/api/job-sdk/<op>` on the local listener with the part's
// token, for what each step answered before; only steps not yet done run.
//
// A secret reaches the script only as an environment variable of a part,
// and every value is cut out (••••) of what lasso keeps: the log, each
// step's answer and error, the run's output.
import { createHash, randomBytes } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"
import { supervise } from "../commands.ts"
import type { AgentSecrets } from "../agent-secrets.ts"
import { bun, type Build, buildRevision, built, starterFile } from "./build.ts"
import { retryDelaySeconds, secretsOf } from "./spec.ts"
import { JobError, type Job, type JobStore, type RunSummary } from "./store.ts"
import type { JobWorkService, PartEnd, RunInput } from "./workflow.ts"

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
  readonly createAgent: (args: {
    repo: string
    prompt: string
    title: string
  }) => Promise<{ address: string }>
  readonly agentIdle: (address: string) => boolean
  /** After a run ends: events and alerts. */
  readonly ended?: (run: RunSummary) => Promise<void>
  /**
   * True once lasso is shutting down (SIGTERM, SIGINT). A part whose script
   * dies then is not failed: it is left for DBOS to run again on the next start.
   */
  readonly stopping?: () => boolean
  readonly log?: (line: string) => void
}

/** A step's answer is kept whole (a replay hands it back), up to this. */
const answerCap = 1 << 20
/** The exit of a script that stopped to wait (sdk/jobs.ts). */
const suspendedExit = 75
const mask = "••••"
/**
 * How long a part whose script a signal ended waits for lasso's own signal
 * before it counts as failed: a restart signals the script and lasso at once
 * (systemd's control-group kill), and the script's end can be seen first.
 */
const signalGraceMs = 3000
/** What a part answers when lasso is going away: nothing, so DBOS checkpoints nothing. */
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
/** The run a failed run's retry (settings.retries) is: one id however often the clock looks. */
const retryIdOf = (run: string) => `run_${sha(`retry:${run}`).slice(0, 20)}`

/** A part going now: its run, the secret values it was handed, how its script ended. */
interface Part {
  readonly run: string
  readonly values: ReadonlyArray<string>
  output?: unknown
  error?: string
}

export class JobRunner implements JobWorkService {
  control: RunControl | undefined
  /** Parts going, by their token's hash. */
  private readonly parts = new Map<string, Part>()
  /** Each run's part going now, by its process group, for cancel. */
  private readonly groups = new Map<string, number>()
  /** The last build of each revision folder, so the next waits its turn. */
  private readonly building = new Map<string, Promise<void>>()

  constructor(private readonly deps: RunnerDeps) {}

  // ---- starting runs -------------------------------------------------------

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
    if (!this.control) throw new JobError("jobs are not running on this lasso (DBOS is down)", 503)
    const job = await this.deps.store.must(ref)
    if (!job.enabled && how.trigger_kind !== "manual") {
      throw new JobError(`${job.name} is turned off`, 409)
    }
    const settings = job.spec.settings ?? {}
    // A start with its own id (a schedule's firing, an event's, a child) is
    // the same run however often it is asked for.
    if (how.id !== undefined) {
      const already = await this.deps.store.run(how.id)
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
    // A run's timeout is lasso's to keep (expire), not DBOS's: DBOS's would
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
      await this.deps.store.markRun(id, "failed", { error: `it did not start: ${why}` })
      throw failure
    }
  }

  /**
   * A new run of an ended one, with its input and revision. from_step: the
   * steps that ended before that one began keep what they answered, and the
   * replay goes on from there; without it, the whole script again.
   */
  async retry(runId: string, fromStep?: string, auto = false): Promise<RunSummary> {
    if (!this.control) throw new JobError("jobs are not running on this lasso (DBOS is down)", 503)
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at === null) throw new JobError("that run is still going; cancel it first", 409)
    const job = await this.deps.store.must(run.job_id)
    const input = await this.deps.store.runInput(runId)
    // A retry settings.retries makes is the next try, under one id: should
    // lasso stop between starting it and noting so, the clock's next look
    // starts the same run (DBOS takes a workflow's id once). One by hand is a
    // new run, its tries counted from 1.
    const id = auto ? retryIdOf(runId) : `run_${randomBytes(10).toString("hex")}`
    await this.deps.store.beginRun({
      id,
      job,
      revision: run.revision,
      trigger_kind: "retry",
      input,
      forked_from: runId,
      attempt: auto ? run.attempt + 1 : 1,
      oneAtATime: job.spec.settings?.one_at_a_time === true,
    })
    if (fromStep !== undefined) await this.deps.store.copyBefore(runId, id, fromStep)
    try {
      await this.launch(id, job, run.revision, "retry", input)
    } catch (failure) {
      // A retry that did not start is no try: the clock's next look makes it anew.
      if (auto) await this.deps.store.forgetRun(id).catch(() => undefined)
      throw failure
    }
    // Retried, by hand or by itself: a retry still due is no longer.
    await this.deps.store.setRetry(runId, null)
    return (await this.deps.store.run(id))!
  }

  /**
   * After a run failed: when its job's settings.retries has tries left, the
   * time it is to run again, kept on the run (retry_at), where the clock
   * (retryDue) finds it, a restart in between or not. Not for a run another
   * run started: that run's parent reads how it ended, and has retries of its own.
   */
  private async planRetry(runId: string): Promise<void> {
    const run = await this.deps.store.run(runId)
    if (!run || run.status !== "failed" || run.parent_id !== null) return
    const job = await this.deps.store.get(run.job_id)
    const settings = job?.spec.settings ?? {}
    if (!job?.enabled || run.attempt > (settings.retries ?? 0)) return
    const at = Date.now() + retryDelaySeconds(settings, run.attempt) * 1000
    await this.deps.store.setRetry(runId, at)
  }

  /**
   * Starts each retry that is due (the clock, once a second). One refused
   * because its job runs one at a time and a run is going waits for the next
   * look; one whose job is gone or turned off is dropped. Never rejects.
   */
  async retryDue(now = Date.now()): Promise<void> {
    try {
      for (const run of await this.deps.store.dueRetries(now)) {
        const job = await this.deps.store.get(run.job_id)
        const made = await this.deps.store.run(retryIdOf(run.id))
        if (!job?.enabled || made?.ended_at != null) {
          // Turned off, or its retry was started and has ended already (lasso
          // stopped before it noted so): nothing more to start.
          await this.deps.store.setRetry(run.id, null)
          continue
        }
        await this.retry(run.id, undefined, true).catch((failure: unknown) => {
          if (failure instanceof JobError && failure.status === 409) return
          this.deps.log?.(`jobs: run ${run.id} was not retried: ${failure}`)
        })
      }
    } catch (failure) {
      this.deps.log?.(`jobs: retries stumbled: ${failure}`)
    }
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
      if (run.retry_at === null) return run
      await this.deps.store.setRetry(runId, null)
      return (await this.deps.store.run(runId))!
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
    const dir = join(this.deps.root, jobId, `r${revision}`)
    return this.once(dir, async () => {
      const done = await buildRevision(dir, spec)
      await this.deps.store.setBuild(jobId, revision, done)
      return done
    })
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
    // A run lasso started has its row already; this makes it for a recovered one.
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
      if (status === "failed") await this.planRetry(run)
      const ended = await this.deps.store.run(run)
      if (!ended) return { parent: null }
      await this.deps.ended?.(ended)
      return { parent: ended.parent_id }
    } catch (failure) {
      this.deps.log?.(`jobs: run ${run} did not end cleanly: ${failure}`)
      return { parent: (await this.deps.store.run(run).catch(() => undefined))?.parent_id ?? null }
    }
  }

  /** One part of a run: its script from the top, until it ends or stops to wait. Never rejects. */
  part: JobWorkService["part"] = async (run, n) => {
    try {
      // No new script while lasso shuts down: the part runs on the next start.
      if (this.stopping()) return await never()
      return await this.runPart(run, n)
    } catch (failure) {
      // What failed may be lasso going away (its database closing): not the run's doing.
      if (this.stopping()) return await never()
      return { kind: "failed", error: failure instanceof Error ? failure.message : String(failure) }
    }
  }

  private stopping(): boolean {
    return this.deps.stopping?.() === true
  }

  /**
   * Whether a part's script that did not end well was ended by lasso going
   * away. A signal's end (systemd signals the script and lasso together)
   * waits a little for lasso's own signal, which can come second.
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
    const dir = join(this.deps.root, job.id, `r${run.revision}`)
    const build = await this.once(dir, async () => {
      // Looked at again under the folder's turn: a build that just finished counts.
      const kept = await store.buildOf(job.id, run.revision)
      if (kept?.ok && built(dir, kept.lock)) return kept
      const done = await buildRevision(dir, spec, kept?.ok ? kept.lock : undefined)
      await store.setBuild(job.id, run.revision, done)
      return done
    })
    if (!build.ok) return { kind: "failed", error: build.error ?? "its packages did not install" }
    const names = secretsOf(spec)
    let env: Record<string, string> = {}
    if (names.length > 0) {
      const got = await this.deps.secrets.values(names, false, `job ${job.name}`)
      const missing = Object.entries(got.missing)
      if (missing.length > 0) {
        return {
          kind: "failed",
          error: missing.map(([name, why]) => `secret ${name}: ${why}`).join("; "),
        }
      }
      env = got.values
    }
    const values = Object.values(env)
    const token = `ljt_${randomBytes(24).toString("base64url")}`
    const part: Part = { run: runId, values }
    this.parts.set(sha(token), part)
    await store.markRun(runId, "running")
    const runner = bun()
    const line = [...runner.command, starterFile].map(shellQuote).join(" ")
    const proc = Bun.spawn(["/bin/sh", "-c", supervise, "lasso", line], {
      cwd: dir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      env: {
        HOME: homedir(),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        ...runner.env,
        LASSO_URL: await this.deps.localUrl(),
        LASSO_JOB_TOKEN: token,
        LASSO_RUN_ID: runId,
        LASSO_RUN_N: String(run.n),
        LASSO_JOB: job.name,
        LASSO_JOB_INPUT: JSON.stringify((await store.runInput(runId)) ?? null),
        LASSO_JOB_SECRETS: names.join(","),
        ...env,
      },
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
    await Promise.all([read(proc.stdout, false), read(proc.stderr, true)])
    const code = await proc.exited
    clearInterval(timer)
    flush(true)
    await flushing
    try {
      proc.stdin.end()
    } catch {}
    this.parts.delete(sha(token))
    this.groups.delete(runId)
    if (code === 0) {
      return { kind: "done", ...(part.output === undefined ? {} : { output: part.output }) }
    }
    // Lasso is shutting down: whatever ended the script (a signal to its
    // group, an SDK call lasso no longer answers), the part is left unanswered,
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
      error:
        part.error ??
        (redact((stderrCut ? stderrTail.slice(longest) : stderrTail).trim(), values).slice(-4000) ||
          `the script exited ${code}`),
    }
  }

  // ---- the SDK's calls -------------------------------------------------------

  /**
   * `POST /api/job-sdk/<op>`: what a part's script asks of lasso. Only on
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
    switch (op) {
      case "step/begin": {
        if (key === "") throw new JobError("a step needs its name")
        if (typeof body.again === "number") {
          await store.stepStarted(run, key, body.again)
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
        await store.stepStarted(run, key, attempt)
        return { done: false, attempt }
      }
      case "step/end": {
        const attempt = Number(body.attempt)
        if (body.ok === true) {
          const output = redactJson(body.output ?? null, part.values)
          if (JSON.stringify(output).length > answerCap) {
            await store.stepEnded(run, key, attempt, {
              status: "failed",
              output: { final: true },
              error: "its answer is over 1 MB; keep big things in files and answer their paths",
            })
            throw new JobError(`step ${key}: its answer is over 1 MB`, 413)
          }
          await store.stepEnded(run, key, attempt, { status: "succeeded", output })
        } else {
          await store.stepEnded(run, key, attempt, {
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
          await store.stepEnded(run, key, last.attempt, { status: "succeeded" })
          return {}
        }
        if (!last) {
          const wake = now + Math.max(Number(body.ms) || 0, 0)
          await store.stepStarted(run, key, 1, "sleep", "waiting", wake)
        }
        return { suspend: true }
      }
      case "wait": {
        const topic = String(body.topic ?? "")
        let last = await store.lastTry(run, key)
        if (last?.status === "succeeded") return { value: last.output ?? undefined }
        if (!last) {
          await store.stepStarted(run, key, 1, "wait", "waiting", now + (Number(body.ms) || 0))
          last = await store.lastTry(run, key)
        }
        const mail = await store.takeMail(run, topic, key)
        if (mail) {
          await store.stepEnded(run, key, 1, { status: "succeeded", output: mail.value })
          return { value: mail.value }
        }
        if (last?.wake_at !== null && last?.wake_at !== undefined && now >= last.wake_at) {
          await store.stepEnded(run, key, 1, { status: "succeeded", output: null })
          return { value: undefined }
        }
        return { suspend: true }
      }
      case "child": {
        // A hash, not the key made safe: "X 2" and the second "X" would meet.
        const child = `${run}.c${sha(key).slice(0, 20)}`
        const found = await store.run(child)
        if (found && found.ended_at !== null) {
          const result = {
            run: child,
            status: found.status,
            output: await store.runOutput(child),
            ...(found.error === null ? {} : { error: found.error }),
          }
          const last = await store.lastTry(run, key)
          if (last?.status !== "succeeded") {
            if (!last) await store.stepStarted(run, key, 1, "child", "waiting")
            await store.stepEnded(run, key, 1, { status: "succeeded", output: result })
          }
          return result
        }
        if (!found) {
          // Started first: a job that is not there fails the call, not a wait forever.
          await this.startRun(String(body.job), {
            trigger_kind: "job",
            input: body.input ?? null,
            id: child,
            parent_id: run,
          })
          await store.stepStarted(run, key, 1, "child", "waiting")
        }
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
