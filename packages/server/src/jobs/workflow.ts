// A job's run as a DBOS workflow (`job-run`), its id the run's, so a run
// begun before a crash or a restart goes on after it.
//
// Its checkpoints: `begin`, then one `part#N` for each part of the script
// (runner.ts), then `end`. A part that stops to wait answers when to look
// again; between parts the workflow sleeps durably until then, or until
// something wakes it (an event sent, a child run ending): a `wake` message.
// Then the next part replays the script, whose finished steps throne answers
// from job_run_steps without running them again. A part cut off by a crash
// runs again on recovery the same way, and so does one a restart cut off:
// the runner leaves a part unanswered once throne is stopping, so no
// `part#N` is checkpointed for it.
//
// A run that fails with retries left (settings.retries) goes on past its
// `end`: it sleeps durably for its backoff, then `retry#N` makes the retry's
// row (a one-at-a-time job's waits, looking again every ten seconds, while a
// run is going), and the workflow starts the retry's own `job-run`, a start
// DBOS checkpoints. So a restart in between neither loses the retry nor
// starts it twice.
import { Context, Effect, Schema } from "effect"
import * as Durable from "effect-dbos"

const S = Schema

export const RunInput = S.Struct({
  job: S.String,
  revision: S.Number,
  trigger_kind: S.String,
  trigger_id: S.optionalKey(S.String),
  input: S.Unknown,
})
export type RunInput = typeof RunInput.Type

export const PartEnd = S.Union([
  S.Struct({ kind: S.Literal("done"), output: S.optionalKey(S.Unknown) }),
  S.Struct({ kind: S.Literal("failed"), error: S.String }),
  /** Stopped to wait; wakeAt, when the first of its sleeps and waits ends. */
  S.Struct({ kind: S.Literal("suspended"), wakeAt: S.optionalKey(S.Number) }),
])
export type PartEnd = typeof PartEnd.Type

const Ended = S.Struct({ status: S.String, error: S.optionalKey(S.String) })

/** What a failed run's retry is to do now: start it, wait for the run going, or nothing. */
export const RetryPlan = S.Union([
  S.Struct({ kind: S.Literal("start"), id: S.String, input: RunInput }),
  S.Struct({ kind: S.Literal("wait") }),
  S.Struct({ kind: S.Literal("none") }),
])
export type RetryPlan = typeof RetryPlan.Type

const EndAnswer = S.Struct({
  parent: S.NullOr(S.String),
  /** A failed run with retries left: seconds before its retry. */
  retryIn: S.optionalKey(S.Number),
})

/** What the workflow needs of throne; the runner (runner.ts) gives it. Nothing here rejects. */
export interface JobWorkService {
  readonly begin: (run: string, input: RunInput) => Promise<{ name: string }>
  readonly part: (run: string, n: number) => Promise<PartEnd>
  /** Sets how the run ended; answers the run that started it, to wake, and when to retry it. */
  readonly end: (
    run: string,
    status: "succeeded" | "failed",
    error?: string,
  ) => Promise<typeof EndAnswer.Type>
  /** A failed run's retry, once its backoff is over: its row made, or why not. */
  readonly prepareRetry: (run: string) => Promise<RetryPlan>
  /** A retry that waited its last look: dropped, and the failure told. */
  readonly dropRetry: (run: string) => Promise<void>
}

export class JobWork extends Context.Service<JobWork, JobWorkService>()("throne/JobWork") {}

/** Parts a run may take: each sleep, wait or child run is one more. */
const mostParts = 2000
/** How long a run waits between parts with nothing set to wake it but a message. */
const longestWaitSeconds = 30 * 86400
/** How often a retry looks again while a one-at-a-time job has a run going, and for how long (a day). */
const retryLookSeconds = 10
const mostRetryLooks = 8640

/**
 * The run's end, then a wake for the run that started it. The wake is sent
 * from the workflow itself, checkpointed: DBOS takes no send from inside a step.
 */
const finish = (
  work: JobWorkService,
  run: string,
  status: "succeeded" | "failed",
  error?: string,
) =>
  Effect.gen(function* () {
    const { parent, retryIn } = yield* Durable.step(
      "end",
      Effect.promise(() => work.end(run, status, error)),
      { success: EndAnswer },
    )
    if (parent !== null) yield* Durable.send(parent, S.Unknown, null, { topic: "wake" })
    if (retryIn !== undefined) yield* retryLater(work, run, retryIn)
  })

/** After a failed run's backoff, its retry: a new run, its own workflow, started from this one. */
const retryLater = (work: JobWorkService, run: string, seconds: number) =>
  Effect.gen(function* () {
    if (seconds > 0) yield* Durable.sleep(`${seconds} seconds`)
    for (let n = 1; n <= mostRetryLooks; n++) {
      const plan = yield* Durable.step(
        `retry#${n}`,
        Effect.promise(() => work.prepareRetry(run)),
        { success: RetryPlan },
      )
      if (plan.kind === "none") return
      if (plan.kind === "start") {
        yield* jobRun.start(plan.input, { id: plan.id })
        return
      }
      yield* Durable.sleep(`${retryLookSeconds} seconds`)
    }
    yield* Durable.step(
      "retry-dropped",
      Effect.promise(() => work.dropRetry(run)),
      { success: S.Void },
    )
  })

// Typed by hand: the workflow starts runs of itself (retries), which inference cannot see through.
export const jobRun: Durable.Workflow<RunInput, typeof Ended.Type, never, JobWork> =
  Durable.workflow("job-run", {
    input: RunInput,
    success: Ended,
    execute: (input) =>
      Effect.gen(function* () {
        const work = yield* JobWork
        const run = yield* Durable.workflowId
        yield* Durable.step(
          "begin",
          Effect.promise(() => work.begin(run, input)),
          { success: S.Struct({ name: S.String }) },
        )
        for (let n = 1; n <= mostParts; n++) {
          const ended = yield* Durable.step(
            `part#${n}`,
            Effect.promise(() => work.part(run, n)),
            { success: PartEnd },
          )
          if (ended.kind === "done") {
            yield* finish(work, run, "succeeded")
            return { status: "succeeded" }
          }
          if (ended.kind === "failed") {
            yield* finish(work, run, "failed", ended.error)
            return { status: "failed", error: ended.error }
          }
          const now = yield* Durable.now
          const seconds =
            ended.wakeAt === undefined
              ? longestWaitSeconds
              : Math.min(Math.max(Math.ceil((ended.wakeAt - now) / 1000), 0), longestWaitSeconds)
          if (seconds > 0) {
            yield* Durable.receive(S.Unknown, { topic: "wake", timeout: `${seconds} seconds` })
          }
        }
        const error = `the script stopped to wait more than ${mostParts} times`
        yield* finish(work, run, "failed", error)
        return { status: "failed", error }
      }),
  })
