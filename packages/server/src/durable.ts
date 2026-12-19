// Durable work on DBOS (effect-dbos), in the lasso that owns the database:
// each job firing is a workflow named for it, so one begun before a crash is
// finished after it, once; each watch run is a workflow that sees it to its
// end; and Claude Code updates are a daily schedule. When to fire stays in
// SQL (chat's `fireDue`). DBOS keeps its tables in lasso's database, in the
// schema `dbos`, and wakes on Postgres's notifications.
import type { Dispatch, Fired, Firing, Jobs, RunWatcher } from "@lasso/chat-server"
import { withPassword } from "@lasso/chat-server/pg"
import { DBOS } from "@dbos-inc/dbos-sdk"
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect"
import * as Durable from "effect-dbos"
import { type ClaudeUpdates, windowMs } from "./claude-updates.ts"
import type { RunControl } from "./jobs/runner.ts"
import { jobBranch, jobRun, JobWork, type JobWorkService } from "./jobs/workflow.ts"

/**
 * DBOS recovers only the workflows of its own application version, so this
 * is not lasso's release: a deploy must pick up the runs the last one left.
 * Raise it only with a change old runs cannot replay, and keep the old
 * definitions until those runs are done (effect-dbos's README, "Version changes").
 */
const APPLICATION_VERSION = "1"

class Work extends Context.Service<
  Work,
  {
    readonly share: ShareStep
    readonly jobs: Jobs
    readonly brief: BriefStep
    readonly updates: ClaudeUpdates
  }
>()("lasso/Work") {}

const FiringSchema = Schema.Struct({
  job: Schema.String,
  trigger: Schema.Literals(["schedule", "manual", "webhook"]),
  payload: Schema.optionalKey(Schema.String),
  due: Schema.optionalKey(Schema.Number),
})

const FiredSchema = Schema.Union([
  Schema.Struct({ event_id: Schema.Number }),
  Schema.Struct({ run_id: Schema.String }),
  Schema.Struct({ refused: Schema.Literals(["bot_offline", "run_in_progress"]) }),
  Schema.Struct({ skipped: Schema.Literal(true) }),
])

const RunSchema = Schema.Struct({ job: Schema.String, run: Schema.String })

const DeadlineSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("gone") }),
  Schema.Struct({ state: Schema.Literals(["queued", "running"]), until: Schema.Number }),
])

/** A step's database work is tried again, a few times, before the workflow fails. */
const retry = { maxAttempts: 4, intervalSeconds: 1, backoffRate: 2 }

/** What a watch run's workflow hears when the run ends before its deadline (Jobs' `runEnded`). */
const ENDED = "ended"

/** Sees a watch run to its end: gives it up at its deadline unless it ended before. */
const watchRun = Durable.workflow("watch-run", {
  input: RunSchema,
  success: Schema.Void,
  execute: ({ job, run }) =>
    Effect.gen(function* () {
      const { jobs } = yield* Work
      for (;;) {
        const seen = yield* Durable.step(
          "look",
          Effect.promise(() => jobs.runDeadline(job, run)),
          { success: DeadlineSchema, retry },
        )
        if (seen.state === "gone") return
        const now = yield* Durable.now
        if (now < seen.until) {
          // Woken early when the run ends (or its deadline may have moved);
          // either way it looks again.
          yield* Durable.receive(Schema.Null, { topic: ENDED, timeout: seen.until - now })
          continue
        }
        yield* Durable.step(
          "end",
          Effect.promise(() => jobs.endRun(job, run)),
          { success: Schema.Boolean, retry },
        )
      }
    }),
})

/** One firing of a job; a watch's run it queued is handed to `watch-run`. */
const jobFire = Durable.workflow("job-fire", {
  input: FiringSchema,
  success: FiredSchema,
  execute: (firing) =>
    Effect.gen(function* () {
      const { jobs } = yield* Work
      const fired = yield* Durable.step(
        "carry-out",
        Effect.promise(() => jobs.carryOut(firing)),
        { success: FiredSchema, retry },
      )
      if ("run_id" in fired) {
        yield* watchRun.start(
          { job: firing.job, run: fired.run_id },
          { id: `watch-${fired.run_id}` },
        )
      }
      return fired
    }),
})

/**
 * The daily Claude Code updates: at the chosen time, a pass over the bots,
 * then another each minute while one is left, until the window closes.
 */
const claudeUpdates = Durable.schedule("claude-updates", {
  context: Schema.String,
  success: Schema.Void,
  execute: ({ scheduledDate }) =>
    Effect.gen(function* () {
      const { updates } = yield* Work
      const at = scheduledDate.getTime()
      for (;;) {
        const left = yield* Durable.step(
          "pass",
          Effect.promise(() => updates.passAt(at)),
          { success: Schema.Boolean, retry },
        )
        if (!left || (yield* Durable.now) + 60_000 >= at + windowMs) return
        yield* Durable.sleep("1 minute")
      }
    }),
})

type BriefStep = (at: number, updates: boolean) => Promise<void>
const planBriefs = Durable.schedule("plan-briefs", {
  context: Schema.Boolean,
  success: Schema.Void,
  execute: ({ scheduledDate, context }) =>
    Effect.gen(function* () {
      const { brief } = yield* Work
      yield* Durable.step(
        "notify-leads",
        Effect.promise(() => brief(scheduledDate.getTime(), context)),
        { success: Schema.Void, retry },
      )
    }),
})

export type ShareJob = "share-setup" | "share-publish" | "share-invite"
export type ShareStep = (job: ShareJob, input: string) => Promise<void>
const shareWorkflow = (name: ShareJob) =>
  Durable.workflow(name, {
    input: Schema.String,
    success: Schema.Void,
    execute: (input) =>
      Effect.gen(function* () {
        const work = yield* Work
        yield* Durable.step(
          name,
          Effect.promise(() => work.share(name, input)),
          { success: Schema.Void, retry },
        )
      }),
  })
const sharing = {
  "share-setup": shareWorkflow("share-setup"),
  "share-publish": shareWorkflow("share-publish"),
  "share-invite": shareWorkflow("share-invite"),
}
export interface DurableWork {
  readonly share?: (job: ShareJob, input: string, id: string) => Promise<void>
  /** Runs a firing as the workflow named `key`: Jobs' `dispatch`. */
  readonly dispatch: Dispatch
  /** Starts the workflow that sees a run to its end, unless it is running: Jobs' `watcher`. */
  readonly watch: RunWatcher
  /** Tells a run's workflow that the run ended: Jobs' `runEnded`. */
  readonly ended: RunWatcher
  /** Moves the daily schedule to the chosen time and zone, when they changed. */
  readonly scheduleBriefs: (weekday: string, friday: string, timezone: string) => Promise<void>
  readonly schedule: (time: string, timezone: string) => Promise<void>
  /** Starts, forks, cancels and wakes job runs (jobs/). */
  readonly runs: RunControl
  /** Lets running steps finish, within a few seconds, and closes DBOS's database. */
  readonly close: () => Promise<void>
}

/** Launches DBOS in lasso's database, the Postgres server at `url`. */
export async function startDurable(options: {
  readonly brief: BriefStep
  readonly share?: ShareStep
  readonly url: string
  readonly jobs: Jobs
  readonly updates: ClaudeUpdates
  /** What a job's run does on this machine (jobs/runner.ts). */
  readonly runner: JobWorkService
  readonly log: (line: string) => void
}): Promise<DurableWork> {
  const { jobs, log } = options
  // Each needs a part of what lasso provides below; together, all of it.
  const workflows: ReadonlyArray<Durable.Definition<Work | JobWork>> = [
    jobFire,
    watchRun,
    claudeUpdates,
    planBriefs,
    ...Object.values(sharing),
    jobRun,
    jobBranch,
  ]
  const worker = Durable.layer(
    {
      name: "lasso",
      applicationVersion: APPLICATION_VERSION,
      // The password from ~/.pgpass, as lasso's own pools take it (pg.ts).
      systemDatabaseUrl: withPassword(options.url),
    },
    workflows,
    { shutdownTimeout: "5 seconds" },
  ).pipe(
    Layer.provide(Layer.succeed(JobWork, options.runner)),
    Layer.provide(
      Layer.succeed(Work, {
        jobs,
        updates: options.updates,
        brief: options.brief,
        share:
          options.share ??
          (async () => {
            throw Error("Sharing unavailable")
          }),
      }),
    ),
  )
  const runtime = ManagedRuntime.make(worker)
  await runtime.runPromise(Effect.void)

  const dispatch: Dispatch = async (key: string, firing: Firing): Promise<Fired> => {
    let handle: Durable.Handle<Fired, never>
    try {
      handle = await runtime.runPromise(jobFire.start(firing, { id: key }))
    } catch (error) {
      // DBOS could not take it: carried out here, as Chat does by itself.
      log(`durable: ${key} not started, fired directly: ${error}`)
      return await jobs.carryOut(firing)
    }
    try {
      return await runtime.runPromise(handle.result)
    } catch (error) {
      // A scheduled firing takes its time first, so trying it here again
      // fires it at most once. One on demand may have been queued; it is
      // not tried twice.
      if (firing.due === undefined) throw error
      log(`durable: ${key} failed, fired directly: ${error}`)
      return await jobs.carryOut(firing)
    }
  }

  const watch: RunWatcher = async ({ job, run }) => {
    await runtime
      .runPromise(watchRun.start({ job, run }, { id: `watch-${run}` }))
      .catch((error: unknown) => log(`durable: watch-${run} not started: ${error}`))
  }

  const ended: RunWatcher = async ({ run }) => {
    // A run whose workflow is already done (or was never started) has no one to tell.
    await runtime
      .runPromise(Durable.send(`watch-${run}`, Schema.Null, null, { topic: ENDED }))
      .catch(() => {})
  }

  let scheduled = ""
  const schedule = async (time: string, timezone: string): Promise<void> => {
    const want = `${time} ${timezone}`
    if (want === scheduled) return
    const [hour, minute] = time.split(":").map(Number) as [number, number]
    await runtime.runPromise(
      claudeUpdates.apply("daily", {
        cron: `${minute} ${hour} * * *`,
        cronTimezone: timezone,
        context: "daily",
        automaticBackfill: false,
      }),
    )
    scheduled = want
  }

  let briefTimes = ""
  async function scheduleBriefs(weekday: string, friday: string, timezone: string) {
    const want = `${weekday} ${friday} ${timezone}`
    if (briefTimes === want) return
    for (const updates of [false, true]) {
      const [hour, minute] = (updates ? friday : weekday).split(":").map(Number)
      await runtime.runPromise(
        planBriefs.apply(updates ? "friday" : "weekdays", {
          cron: `${minute} ${hour} * * ${updates ? "5" : "1-5"}`,
          cronTimezone: timezone,
          context: updates,
          automaticBackfill: false,
        }),
      )
    }
    briefTimes = want
  }
  const runs: RunControl = {
    start: async (id, input, timeoutMs) => {
      await runtime.runPromise(
        jobRun.start(input, { id, ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) }),
      )
    },
    // effect-dbos has no fork: DBOS's own, which copies the steps before the cut.
    fork: async (id, functionId, newId) => {
      await DBOS.forkWorkflow(id, functionId, { newWorkflowID: newId })
    },
    cancel: async (id) => {
      await runtime.runPromise(Effect.flatMap(Durable.Client, (client) => client.cancel(id)))
    },
    send: async (id, topic, value) => {
      await runtime.runPromise(Durable.send(id, Schema.Unknown, value, { topic }))
    },
  }
  return {
    runs,
    scheduleBriefs,
    share: async (job, input, id) => {
      const handle = await runtime.runPromise(sharing[job].start(input, { id }))
      await runtime.runPromise(handle.result)
    },
    dispatch,
    watch,
    ended,
    schedule,
    close: () => runtime.dispose(),
  }
}
