// Durable work on DBOS (effect-dbos), in the throne that owns the database:
// each job's run is a workflow (jobs/workflow.ts), so one begun before a
// crash is finished after it; Claude Code updates and the Plan's briefs are
// schedules; sharing's steps are workflows. DBOS keeps its tables in throne's
// database, in the schema `dbos`, and wakes on Postgres's notifications.
import { withPassword } from "@throne/chat-server/pg"
import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect"
import * as Durable from "effect-dbos"
import { type ClaudeUpdates, windowMs } from "./claude-updates.ts"
import type { RunControl } from "./jobs/runner.ts"
import { jobRun, JobWork, type JobWorkService } from "./jobs/workflow.ts"
import { FORMER_NAME } from "@throne/protocol"

/**
 * DBOS recovers only the workflows of its own application version, so this
 * is not throne's release: a deploy must pick up the runs the last one left.
 * Raise it only with a change old runs cannot replay, and keep the old
 * definitions until those runs are done (effect-dbos's README, "Version changes").
 */
const APPLICATION_VERSION = "1"

class Work extends Context.Service<
  Work,
  {
    readonly share: ShareStep
    readonly brief: BriefStep
    readonly updates: ClaudeUpdates
  }
>()("throne/Work") {}

const FiringSchema = Schema.Struct({
  job: Schema.String,
  trigger: Schema.Literals(["schedule", "manual", "webhook"]),
  payload: Schema.optionalKey(Schema.String),
  due: Schema.optionalKey(Schema.Number),
})

/** A step's database work is tried again, a few times, before the workflow fails. */
const retry = { maxAttempts: 4, intervalSeconds: 1, backoffRate: 2 }

// A bot's job firing and its watch's run were workflows of their own. A bot's
// job is a job now (jobs/bot-target.ts), and its runs are `jobRun`'s; these
// stay registered, doing nothing, so one a throne left unfinished is recovered
// and ends.
const watchRun = Durable.workflow("watch-run", {
  input: Schema.Struct({ job: Schema.String, run: Schema.String }),
  success: Schema.Void,
  execute: () => Effect.void,
})
const jobFire = Durable.workflow("job-fire", {
  input: FiringSchema,
  success: Schema.Struct({ skipped: Schema.Literal(true) }),
  execute: () => Effect.succeed({ skipped: true as const }),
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
  /** Moves the daily schedule to the chosen time and zone, when they changed. */
  readonly scheduleBriefs: (weekday: string, friday: string, timezone: string) => Promise<void>
  readonly schedule: (time: string, timezone: string) => Promise<void>
  /** Starts, forks, cancels and wakes job runs (jobs/). */
  readonly runs: RunControl
  /** Lets running steps finish, within a few seconds, and closes DBOS's database. */
  readonly close: () => Promise<void>
}

/** Launches DBOS in throne's database, the Postgres server at `url`. */
export async function startDurable(options: {
  readonly brief: BriefStep
  readonly share?: ShareStep
  readonly url: string
  readonly updates: ClaudeUpdates
  /** What a job's run does on this machine (jobs/runner.ts). */
  readonly runner: JobWorkService
  readonly log: (line: string) => void
}): Promise<DurableWork> {
  // Each needs a part of what throne provides below; together, all of it.
  const workflows: ReadonlyArray<Durable.Definition<Work | JobWork>> = [
    jobFire,
    watchRun,
    claudeUpdates,
    planBriefs,
    ...Object.values(sharing),
    jobRun,
  ]
  const worker = Durable.layer(
    {
      name: FORMER_NAME, // DBOS finds the runs an earlier release left by it.
      applicationVersion: APPLICATION_VERSION,
      // The password from ~/.pgpass, as throne's own pools take it (pg.ts).
      systemDatabaseUrl: withPassword(options.url),
    },
    workflows,
    { shutdownTimeout: "5 seconds" },
  ).pipe(
    Layer.provide(Layer.succeed(JobWork, options.runner)),
    Layer.provide(
      Layer.succeed(Work, {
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
    cancel: async (id) => {
      await runtime.runPromise(Effect.flatMap(Durable.Client, (client) => client.cancel(id)))
    },
    wake: async (id) => {
      await runtime.runPromise(Durable.send(id, Schema.Unknown, null, { topic: "wake" }))
    },
  }
  return {
    runs,
    scheduleBriefs,
    share: async (job, input, id) => {
      const handle = await runtime.runPromise(sharing[job].start(input, { id }))
      await runtime.runPromise(handle.result)
    },
    schedule,
    close: () => runtime.dispose(),
  }
}
