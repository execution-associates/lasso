// What a job's run does on lasso's machine, for the workflow (workflow.ts):
// each step's try, with the secrets it names and its log, and how runs are
// started, retried, cancelled and told of events.
//
// A secret reaches a step only as it runs: a shell step's environment, an
// http step's header. Every value is cut out of what the step writes (its
// log, its output, its error) before lasso keeps it, as ••••.
import { homedir } from "node:os"
import { resolve as resolvePath } from "node:path"
import { supervise } from "../commands.ts"
import type { AgentSecrets } from "../agent-secrets.ts"
import { fill, type JobSpec, type LeafStep, type Scope, secretsOf, shellWord } from "./spec.ts"
import { JobError, type JobStore, type RunSummary } from "./store.ts"
import type { Attempt, JobWorkService, RunInput } from "./workflow.ts"

/** Starts, forks, cancels and wakes runs: DBOS's, once it is up (durable.ts). */
export interface RunControl {
  readonly start: (id: string, input: RunInput, timeoutMs?: number) => Promise<void>
  readonly fork: (id: string, functionId: number, newId: string) => Promise<void>
  readonly cancel: (id: string) => Promise<void>
  readonly send: (id: string, topic: string, value: unknown) => Promise<void>
}

export interface RunnerDeps {
  readonly store: JobStore
  readonly secrets: Pick<AgentSecrets, "values">
  readonly sendToBot: (bot: string, text: string, clientId: string) => Promise<unknown>
  readonly createAgent: (args: {
    repo: string
    prompt: string
    title: string
  }) => Promise<{ address: string }>
  readonly agentIdle: (address: string) => boolean
  /** After a run ends: events and alerts. */
  readonly ended?: (run: RunSummary) => Promise<void>
  readonly log?: (line: string) => void
}

/** Output kept from a step: its last 64 KB. */
const outputCap = 64 * 1024
const mask = "••••"

/** Cuts every secret value out of `text`; values shorter than 4 are left (they would cut words). */
export function redact(text: string, values: ReadonlyArray<string>): string {
  let out = text
  for (const value of [...values].sort((a, b) => b.length - a.length)) {
    if (value.length >= 4) out = out.split(value).join(mask)
  }
  return out
}

const tail = (text: string) => (text.length > outputCap ? text.slice(-outputCap) : text)

const asJson = (text: string): unknown => {
  const trimmed = text.trim()
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

const expandHome = (path: string) =>
  path === "~" ? homedir() : path.startsWith("~/") ? `${homedir()}/${path.slice(2)}` : path

export class JobRunner implements JobWorkService {
  control: RunControl | undefined
  /** Each run's shell steps going now, by their process groups, for cancel. */
  private readonly groups = new Map<string, Set<number>>()

  constructor(private readonly deps: RunnerDeps) {}

  // ---- starting runs -------------------------------------------------------

  /**
   * Starts a run of a job now: by hand, a schedule, a webhook or an event.
   * Refused while DBOS is down, for a job turned off, and for a job that
   * runs one at a time while one is going.
   */
  async startRun(
    ref: string,
    how: { trigger_kind: string; trigger_id?: string; input?: unknown; id?: string },
  ): Promise<RunSummary> {
    const control = this.control
    if (!control) throw new JobError("jobs are not running on this lasso (DBOS is down)", 503)
    const job = await this.deps.store.must(ref)
    if (!job.enabled && how.trigger_kind !== "manual") {
      throw new JobError(`${job.name} is turned off`, 409)
    }
    if (job.spec.one_at_a_time) {
      const going = (await this.deps.store.live()).find((run) => run.job_id === job.id)
      if (going) throw new JobError(`${job.name} runs one at a time: run ${going.n} is going`, 409)
    }
    const id = how.id ?? `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
    await this.deps.store.beginRun({
      id,
      job,
      revision: job.revision,
      trigger_kind: how.trigger_kind,
      ...(how.trigger_id === undefined ? {} : { trigger_id: how.trigger_id }),
      input: how.input ?? null,
    })
    await control.start(
      id,
      {
        job: job.id,
        revision: job.revision,
        trigger_kind: how.trigger_kind,
        ...(how.trigger_id === undefined ? {} : { trigger_id: how.trigger_id }),
        input: how.input ?? null,
      },
      job.spec.timeout_seconds === undefined ? undefined : job.spec.timeout_seconds * 1000,
    )
    return (await this.deps.store.run(id))!
  }

  /**
   * A new run that picks up `runId` from a step: that step's first try and
   * all after it run again, those before keep their outputs. With no step,
   * the whole job again, with the same input.
   */
  async retry(runId: string, fromStep?: string): Promise<RunSummary> {
    const control = this.control
    if (!control) throw new JobError("jobs are not running on this lasso (DBOS is down)", 503)
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at === null) throw new JobError("that run is still going; cancel it first", 409)
    const input = await this.deps.store.runInput(runId)
    if (fromStep === undefined) {
      return this.startRun(run.job_id, { trigger_kind: "retry", input })
    }
    const first = (await this.deps.store.steps(runId))
      .filter((one) => one.step === fromStep && one.function_id !== null)
      .sort((a, b) => a.attempt - b.attempt)[0]
    if (!first) throw new JobError(`run ${run.n} never reached ${fromStep}`, 404)
    const job = await this.deps.store.must(run.job_id)
    const id = `run_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`
    await this.deps.store.beginRun({
      id,
      job,
      revision: run.revision,
      trigger_kind: "retry",
      input,
      forked_from: runId,
    })
    await this.deps.store.markRun(id, "running", { step: fromStep })
    await control.fork(runId, first.function_id as number, id)
    return (await this.deps.store.run(id))!
  }

  async cancel(runId: string): Promise<RunSummary> {
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    if (run.ended_at !== null) return run
    await this.control?.cancel(runId)
    for (const pid of this.groups.get(runId) ?? []) {
      try {
        process.kill(-pid, "SIGKILL")
      } catch {}
    }
    await this.deps.store.markRun(runId, "cancelled", { error: "cancelled" })
    const ended = (await this.deps.store.run(runId))!
    await this.deps.ended?.(ended).catch(() => undefined)
    return ended
  }

  /** Wakes a run's wait_event step on `topic`. */
  async send(runId: string, topic: string, value: unknown): Promise<void> {
    const control = this.control
    if (!control) throw new JobError("jobs are not running on this lasso (DBOS is down)", 503)
    const run = await this.deps.store.run(runId)
    if (!run) throw new JobError(`no run ${runId}`, 404)
    await control.send(runId, topic, value)
  }

  // ---- the workflow's service ----------------------------------------------

  begin = async (run: string, input: RunInput): Promise<{ name: string; spec: JobSpec }> => {
    const job = await this.deps.store.must(input.job)
    // A run lasso started has its row; a child's (job, for_each) is made here.
    await this.deps.store.beginRun({
      id: run,
      job,
      revision: input.revision,
      trigger_kind: input.trigger_kind,
      ...(input.trigger_id === undefined ? {} : { trigger_id: input.trigger_id }),
      input: input.input,
    })
    await this.deps.store.markRun(run, "running")
    return { name: job.name, spec: await this.deps.store.specAt(job.id, input.revision) }
  }

  mark: JobWorkService["mark"] = async ({ run, step, functionId, status, output, error }) => {
    try {
      if (status === "waiting") {
        await this.deps.store.stepStarted(run, step, 1, functionId, "waiting")
        await this.deps.store.markRun(run, "waiting", { step })
      } else {
        await this.deps.store.stepEnded(run, step, 1, {
          status,
          ...(output === undefined ? {} : { output }),
          ...(error === undefined ? {} : { error }),
        })
        await this.deps.store.markRun(run, "running", { step })
      }
    } catch (failure) {
      this.deps.log?.(`jobs: run ${run}: ${failure}`)
    }
  }

  end: JobWorkService["end"] = async (run, status, step, error) => {
    try {
      await this.deps.store.markRun(run, status, {
        ...(step === undefined ? {} : { step }),
        ...(error === undefined ? {} : { error }),
      })
      const ended = await this.deps.store.run(run)
      if (ended) await this.deps.ended?.(ended)
    } catch (failure) {
      this.deps.log?.(`jobs: run ${run} did not end cleanly: ${failure}`)
    }
  }

  resolve: JobWorkService["resolve"] = async (name) => {
    const job = await this.deps.store.get(name)
    if (!job) return { error: `no job ${name}` }
    if (!job.enabled) return { error: `${job.name} is turned off` }
    return { job: job.id, revision: job.revision }
  }

  agentIdle: JobWorkService["agentIdle"] = async (address) => this.deps.agentIdle(address)

  attempt: JobWorkService["attempt"] = async ({ run, step, scope, attempt, functionId }) => {
    const store = this.deps.store
    let values: ReadonlyArray<string> = []
    try {
      await store.stepStarted(run, step.name, attempt, functionId)
      const names = secretsOf({ steps: [step] })
      let env: Record<string, string> = {}
      if (names.length > 0) {
        const got = await this.deps.secrets.values(names, false, `job ${scope.job.name}`)
        const missing = Object.entries(got.missing)
        if (missing.length > 0) {
          return await this.finish(run, step.name, attempt, [], {
            ok: false,
            error: missing.map(([name, why]) => `secret ${name}: ${why}`).join("; "),
          })
        }
        env = got.values
        values = Object.values(got.values)
      }
      const result = await this.carry(run, step, scope, attempt, env, values)
      return await this.finish(run, step.name, attempt, values, result)
    } catch (failure) {
      return this.finish(run, step.name, attempt, values, {
        ok: false,
        error: failure instanceof Error ? failure.message : String(failure),
      })
    }
  }

  /** Records how a try ended, every secret cut out, and answers it the same way. */
  private async finish(
    run: string,
    step: string,
    attempt: number,
    values: ReadonlyArray<string>,
    result: Attempt & { exit_code?: number | null },
  ): Promise<Attempt> {
    const clean: Attempt = {
      ok: result.ok,
      ...(result.output === undefined
        ? {}
        : { output: JSON.parse(redact(JSON.stringify(result.output), values)) as unknown }),
      ...(result.error === undefined ? {} : { error: redact(result.error, values) }),
      ...(result.address === undefined ? {} : { address: result.address }),
    }
    try {
      await this.deps.store.stepEnded(run, step, attempt, {
        status: clean.ok ? "succeeded" : "failed",
        ...(clean.output === undefined ? {} : { output: clean.output }),
        exit_code: result.exit_code ?? null,
        ...(clean.error === undefined ? {} : { error: clean.error }),
      })
    } catch (failure) {
      this.deps.log?.(`jobs: run ${run} step ${step}: ${failure}`)
    }
    return clean
  }

  private async carry(
    run: string,
    step: LeafStep,
    scope: Scope,
    attempt: number,
    env: Record<string, string>,
    values: ReadonlyArray<string>,
  ): Promise<Attempt & { exit_code?: number | null }> {
    switch (step.kind) {
      case "shell":
        return this.shell(run, step, scope, attempt, env, values)
      case "http":
        return this.http(step, scope, env)
      case "bot": {
        const sent = await this.deps.sendToBot(
          fill(step.bot, scope),
          fill(step.message, scope),
          // Chat keeps one message per client id: a step tried again after a crash sends once.
          `job-${run}-${step.name}-${attempt}`,
        )
        return { ok: true, output: sent ?? null }
      }
      case "agent": {
        const made = await this.deps.createAgent({
          repo: fill(step.repo, scope),
          prompt: fill(step.prompt, scope),
          title: fill(step.title ?? `${scope.job.name}: ${step.name}`, scope),
        })
        return { ok: true, output: { address: made.address }, address: made.address }
      }
      default:
        return { ok: false, error: `${step.kind} is not run as a try` }
    }
  }

  private async shell(
    run: string,
    step: Extract<LeafStep, { kind: "shell" }>,
    scope: Scope,
    attempt: number,
    secrets: Record<string, string>,
    values: ReadonlyArray<string>,
  ): Promise<Attempt & { exit_code?: number | null }> {
    const command = fill(step.command, scope, shellWord)
    const cwd = step.cwd ? resolvePath(expandHome(fill(step.cwd, scope))) : homedir()
    const proc = Bun.spawn(["/bin/sh", "-c", supervise, "lasso", command], {
      cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      env: {
        HOME: homedir(),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        LASSO_RUN_ID: run,
        LASSO_JOB: scope.job.name,
        LASSO_JOB_INPUT: JSON.stringify(scope.input ?? null),
        LASSO_STEPS: JSON.stringify(scope.steps),
        ...secrets,
      },
    })
    const group = this.groups.get(run) ?? new Set<number>()
    group.add(proc.pid)
    this.groups.set(run, group)
    proc.stdin.write("start\n")
    proc.stdin.flush()
    let stdout = ""
    let pending = ""
    let flushing = Promise.resolve()
    const flush = () => {
      if (pending === "") return
      const text = redact(pending, values)
      pending = ""
      flushing = flushing.then(() =>
        this.deps.store.log(run, step.name, attempt, text).catch(() => undefined),
      )
    }
    const timer = setInterval(flush, 1000)
    const read = async (stream: ReadableStream<Uint8Array>, keep: boolean) => {
      const decoder = new TextDecoder()
      for await (const chunk of stream) {
        const text = decoder.decode(chunk, { stream: true })
        pending += text
        if (keep) stdout = tail(stdout + text)
        if (pending.length > 16 * 1024) flush()
      }
    }
    const limit = (step.timeout_seconds ?? 3600) * 1000
    let timedOut = false
    const killer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-proc.pid, "SIGKILL")
      } catch {}
    }, limit)
    await Promise.all([read(proc.stdout, true), read(proc.stderr, false)])
    const code = await proc.exited
    group.delete(proc.pid)
    if (group.size === 0) this.groups.delete(run)
    clearTimeout(killer)
    clearInterval(timer)
    flush()
    await flushing
    // Its stdin closes with it: the supervisor's watch ends.
    try {
      proc.stdin.end()
    } catch {}
    const output = {
      stdout: redact(stdout, values),
      exit_code: code,
      json: asJson(redact(stdout, values)),
    }
    if (timedOut)
      return {
        ok: false,
        output,
        exit_code: code,
        error: `timed out after ${limit / 1000} seconds`,
      }
    return code === 0
      ? { ok: true, output, exit_code: code }
      : { ok: false, output, exit_code: code, error: `exited ${code}` }
  }

  private async http(
    step: Extract<LeafStep, { kind: "http" }>,
    scope: Scope,
    secrets: Record<string, string>,
  ): Promise<Attempt> {
    const headers = new Headers()
    for (const [key, value] of Object.entries(step.headers ?? {}))
      headers.set(key, fill(value, scope))
    if (step.secret_header) {
      const value = secrets[step.secret_header.secret] ?? ""
      headers.set(
        step.secret_header.header,
        (step.secret_header.template ?? "{secret}").split("{secret}").join(value),
      )
    }
    const answer = await fetch(fill(step.url, scope), {
      method: step.method ?? (step.body === undefined ? "GET" : "POST"),
      headers,
      ...(step.body === undefined ? {} : { body: fill(step.body, scope) }),
      signal: AbortSignal.timeout((step.timeout_seconds ?? 60) * 1000),
      redirect: "follow",
    })
    const body = tail(await answer.text())
    const output = { status: answer.status, body, json: asJson(body) }
    return answer.ok
      ? { ok: true, output }
      : { ok: false, output, error: `answered ${answer.status}` }
  }
}
