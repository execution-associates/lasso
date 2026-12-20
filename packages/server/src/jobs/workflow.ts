// A job's run as a DBOS workflow (`job-run`), its id the run's, so a run
// begun before a crash or a restart goes on after it.
//
// Its checkpoints: `begin`, then one `part#N` for each part of the script
// (runner.ts), then `end`. A part that stops to wait answers when to look
// again; between parts the workflow sleeps durably until then, or until
// something wakes it (an event sent, a child run ending): a `wake` message.
// Then the next part replays the script, whose finished steps lasso answers
// from job_run_steps without running them again. A part cut off by a crash
// runs again on recovery the same way, and so does one a restart cut off:
// the runner leaves a part unanswered once lasso is stopping, so no
// `part#N` is checkpointed for it. A failed run's retry (settings.retries)
// is a new run, started by the job clock (clock.ts), not by this workflow.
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

/** What the workflow needs of lasso; the runner (runner.ts) gives it. Nothing here rejects. */
export interface JobWorkService {
  readonly begin: (run: string, input: RunInput) => Promise<{ name: string }>
  readonly part: (run: string, n: number) => Promise<PartEnd>
  /** Sets how the run ended; answers the run that started it, to wake. */
  readonly end: (
    run: string,
    status: "succeeded" | "failed",
    error?: string,
  ) => Promise<{ parent: string | null }>
}

export class JobWork extends Context.Service<JobWork, JobWorkService>()("lasso/JobWork") {}

/** Parts a run may take: each sleep, wait or child run is one more. */
const mostParts = 2000
/** How long a run waits between parts with nothing set to wake it but a message. */
const longestWaitSeconds = 30 * 86400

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
    const { parent } = yield* Durable.step(
      "end",
      Effect.promise(() => work.end(run, status, error)),
      { success: S.Struct({ parent: S.NullOr(S.String) }) },
    )
    if (parent !== null) yield* Durable.send(parent, S.Unknown, null, { topic: "wake" })
  })

export const jobRun = Durable.workflow("job-run", {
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
