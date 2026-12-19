// A job's run as a DBOS workflow (`job-run`), so a run begun before a crash
// or a restart goes on after it from the step it was at.
//
// The run's id is its workflow's. Its steps are checkpointed in order:
//   begin           makes the run's row and answers the spec of its revision
//   NAME#1, NAME#2  each try of a step that does something (shell, http,
//                   bot, agent), a durable sleep between tries
//   NAME~start/~end around a wait or a wait for an event
//   end / fail      sets how the run ended
// A step's body never throws: it answers what happened, so a failure is the
// run's to record, not DBOS's to retry. A parallel step's branches are child
// workflows (`job-branch`), as DBOS keeps one workflow's checkpoints in order.
// A for_each runs a job per item, `concurrency` at a time, each a child run.
//
// Retry from a step is a DBOS fork of the run at that step's first try
// (`function_id` in job_run_steps): the steps before it are not run again.
import { Context, Effect, Option, Schema } from "effect"
import * as Durable from "effect-dbos"
import { fill, type JobSpec, type LeafStep, type Scope, type Step } from "./spec.ts"

const S = Schema

export const RunInput = S.Struct({
  job: S.String,
  revision: S.Number,
  trigger_kind: S.String,
  trigger_id: S.optionalKey(S.String),
  input: S.Unknown,
})
export type RunInput = typeof RunInput.Type

const Begun = S.Struct({ name: S.String, spec: S.Unknown })

export const Attempt = S.Struct({
  ok: S.Boolean,
  output: S.optionalKey(S.Unknown),
  error: S.optionalKey(S.String),
  /** An agent step's agent, which the run then waits on. */
  address: S.optionalKey(S.String),
})
export type Attempt = typeof Attempt.Type

const Ended = S.Struct({ status: S.String, error: S.optionalKey(S.String) })
type Ended = typeof Ended.Type

const Resolved = S.Union([
  S.Struct({ job: S.String, revision: S.Number }),
  S.Struct({ error: S.String }),
])

const Items = S.Union([S.Struct({ items: S.Array(S.Unknown) }), S.Struct({ error: S.String })])

/** What the workflow needs of lasso; the runner (runner.ts) gives it. */
export interface JobWorkService {
  /** Makes the run's row (or finds it, for a fork) and answers its job's name and spec. */
  readonly begin: (run: string, input: RunInput) => Promise<{ name: string; spec: JobSpec }>
  /** One try of a step that does something. Never rejects. */
  readonly attempt: (args: {
    run: string
    step: LeafStep
    scope: Scope
    attempt: number
    functionId: number
  }) => Promise<Attempt>
  /** A step that waits: its row as it starts and ends. Never rejects. */
  readonly mark: (args: {
    run: string
    step: string
    functionId: number
    status: "waiting" | "succeeded" | "failed"
    output?: unknown
    error?: string
  }) => Promise<void>
  /** Sets how the run ended and tells what follows (events, alerts). Never rejects. */
  readonly end: (
    run: string,
    status: "succeeded" | "failed",
    step?: string,
    error?: string,
  ) => Promise<void>
  /** The job a `job` or `for_each` step names, at its current revision. */
  readonly resolve: (name: string) => Promise<{ job: string; revision: number } | { error: string }>
  /** Whether the agent at `address` is idle (herdr-core's word), or gone. */
  readonly agentIdle: (address: string) => Promise<boolean>
}

export class JobWork extends Context.Service<JobWork, JobWorkService>()("lasso/JobWork") {}

const fromJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

type Done = { readonly ok: boolean; readonly output?: unknown; readonly error?: string }

/** One try after another of a step that does something, `retries` + 1 at most. */
const tries = (run: string, step: LeafStep, scope: Scope) =>
  Effect.gen(function* () {
    const work = yield* JobWork
    const most = ("retries" in step ? (step.retries ?? 0) : 0) + 1
    const backoff = "backoff_seconds" in step ? (step.backoff_seconds ?? 10) : 10
    let last: Attempt = { ok: false, error: "not tried" }
    for (let attempt = 1; attempt <= most; attempt++) {
      last = yield* Durable.step(
        `${step.name}#${attempt}`,
        Effect.gen(function* () {
          const context = yield* Durable.StepContext
          return yield* Effect.promise(() =>
            work.attempt({ run, step, scope, attempt, functionId: context.stepId }),
          )
        }),
        { success: Attempt },
      )
      if (last.ok) break
      if (attempt < most) yield* Durable.sleep(`${backoff * 2 ** (attempt - 1)} seconds`)
    }
    if (last.ok && step.kind === "agent" && step.wait && last.address) {
      // Waits on the agent, looking every 15 seconds, until it is idle or its time is up.
      const limit = (step.timeout_seconds ?? 3600) * 1000
      const started = yield* Durable.now
      for (let look = 1; ; look++) {
        const idle = yield* Durable.step(
          `${step.name}~idle#${look}`,
          Effect.promise(() => work.agentIdle(last.address as string)),
          { success: S.Boolean },
        )
        if (idle) break
        if ((yield* Durable.now) - started >= limit) {
          return { ok: false, error: `the agent was not done in ${limit / 1000} seconds` } as Done
        }
        yield* Durable.sleep("15 seconds")
      }
    }
    return last as Done
  })

/** A step that waits on time or an event: marked waiting, then done. */
const waits = (run: string, step: Extract<LeafStep, { kind: "wait" | "wait_event" }>) =>
  Effect.gen(function* () {
    const work = yield* JobWork
    const mark = (
      suffix: string,
      status: "waiting" | "succeeded" | "failed",
      extra: { output?: unknown; error?: string } = {},
    ) =>
      Durable.step(
        `${step.name}~${suffix}`,
        Effect.gen(function* () {
          const context = yield* Durable.StepContext
          yield* Effect.promise(() =>
            work.mark({ run, step: step.name, functionId: context.stepId, status, ...extra }),
          )
        }),
        { success: S.Void },
      )
    yield* mark("start", "waiting")
    if (step.kind === "wait") {
      yield* Durable.sleep(`${step.seconds} seconds`)
      yield* mark("end", "succeeded")
      return { ok: true, output: null } as Done
    }
    const got = yield* Durable.receive(S.Unknown, {
      topic: step.topic,
      timeout: `${step.timeout_seconds} seconds`,
    })
    if (Option.isNone(got)) {
      const error = `no ${step.topic} event in ${step.timeout_seconds} seconds`
      yield* mark("end", "failed", { error })
      return { ok: false, error } as Done
    }
    yield* mark("end", "succeeded", { output: got.value })
    return { ok: true, output: got.value } as Done
  })

/** A leaf step, in the run `run` (a branch's is its parent's). */
const leaf = (
  run: string,
  step: LeafStep,
  scope: Scope,
): Effect.Effect<Done, Durable.DurableError, JobWork | Durable.Client> =>
  Effect.gen(function* () {
    const work = yield* JobWork
    switch (step.kind) {
      case "wait":
      case "wait_event":
        return yield* waits(run, step)
      case "job": {
        const target = yield* Durable.step(
          `${step.name}~job`,
          Effect.promise(() => work.resolve(fill(step.job, scope))),
          { success: Resolved },
        )
        if ("error" in target) return { ok: false, error: target.error }
        const input = step.input === undefined ? scope.input : fromJson(fill(step.input, scope))
        const ended = yield* Durable.child(
          jobRun,
          { job: target.job, revision: target.revision, trigger_kind: "job", input },
          { id: `${run}.${step.name}` },
        )
        return ended.status === "succeeded"
          ? { ok: true, output: { run: `${run}.${step.name}` } }
          : { ok: false, error: `its run ${run}.${step.name} ${ended.status}` }
      }
      case "for_each": {
        const target = yield* Durable.step(
          `${step.name}~job`,
          Effect.promise(() => work.resolve(fill(step.job, scope))),
          { success: Resolved },
        )
        if ("error" in target) return { ok: false, error: target.error }
        const list = yield* Durable.step(
          `${step.name}~items`,
          Effect.sync(() => {
            const items = fromJson(fill(step.items, scope))
            return Array.isArray(items) ? { items } : { error: "items is no JSON array" }
          }),
          { success: Items },
        )
        if ("error" in list) return { ok: false, error: list.error }
        const width = step.concurrency ?? 4
        const runs: Array<{ id: string; status: string }> = []
        for (let from = 0; from < list.items.length; from += width) {
          const handles = []
          for (let at = from; at < Math.min(from + width, list.items.length); at++) {
            const id = `${run}.${step.name}.${at}`
            handles.push({
              id,
              handle: yield* jobRun.start(
                {
                  job: target.job,
                  revision: target.revision,
                  trigger_kind: "for_each",
                  input: list.items[at],
                },
                { id },
              ),
            })
          }
          for (const { id, handle } of handles)
            runs.push({ id, status: (yield* handle.result).status })
        }
        const failed = runs.filter((one) => one.status !== "succeeded")
        return failed.length === 0
          ? { ok: true, output: { runs } }
          : {
              ok: false,
              output: { runs },
              error: `${failed.length} of ${runs.length} runs did not succeed`,
            }
      }
      default:
        return yield* tries(run, step, scope)
    }
  })

const BranchInput = S.Struct({ run: S.String, step: S.Unknown, scope: S.Unknown })
const Branch = S.Struct({
  ok: S.Boolean,
  output: S.optionalKey(S.Unknown),
  error: S.optionalKey(S.String),
})

/** One branch of a parallel step, its rows its parent run's. */
export const jobBranch = Durable.workflow("job-branch", {
  input: BranchInput,
  success: Branch,
  execute: ({ run, step, scope }) => leaf(run, step as LeafStep, scope as Scope),
})

/** A step of the run: a leaf, or a parallel step's branches side by side. */
const stepOf = (run: string, step: Step, scope: Scope) =>
  Effect.gen(function* () {
    if (step.kind !== "parallel") return yield* leaf(run, step, scope)
    const handles = []
    for (const branch of step.steps) {
      handles.push(
        yield* jobBranch.start({ run, step: branch, scope }, { id: `${run}.${branch.name}` }),
      )
    }
    const outputs: Record<string, unknown> = {}
    const errors: string[] = []
    for (const [at, handle] of handles.entries()) {
      const done = yield* handle.result
      const name = step.steps[at]!.name
      outputs[name] = done.output
      if (!done.ok) errors.push(`${name}: ${done.error ?? "failed"}`)
    }
    return errors.length === 0
      ? ({ ok: true, output: outputs } as Done)
      : ({ ok: false, output: outputs, error: errors.join("; ") } as Done)
  })

export const jobRun: Durable.Workflow<RunInput, Ended, never, JobWork> = Durable.workflow(
  "job-run",
  {
    input: RunInput,
    success: Ended,
    execute: (input) =>
      Effect.gen(function* () {
        const work = yield* JobWork
        const run = yield* Durable.workflowId
        const begun = yield* Durable.step(
          "begin",
          Effect.promise(() => work.begin(run, input)),
          { success: Begun },
        )
        const spec = begun.spec as JobSpec
        const outputs: Record<string, unknown> = {}
        const scope = (): Scope => ({
          input: input.input,
          steps: outputs,
          run: { id: run },
          job: { name: begun.name },
        })
        for (const step of spec.steps) {
          const done = yield* stepOf(run, step, scope())
          if (step.kind === "parallel")
            Object.assign(outputs, done.output as Record<string, unknown>)
          outputs[step.name] = done.output
          if (!done.ok) {
            yield* Durable.step(
              "fail",
              Effect.promise(() => work.end(run, "failed", step.name, done.error)),
              { success: S.Void },
            )
            return { status: "failed", ...(done.error === undefined ? {} : { error: done.error }) }
          }
        }
        yield* Durable.step(
          "end",
          Effect.promise(() => work.end(run, "succeeded")),
          {
            success: S.Void,
          },
        )
        return { status: "succeeded" }
      }),
  },
)
