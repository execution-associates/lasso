// lasso/jobs: what a lasso job's script is written with.
//
//   import { job } from "lasso/jobs"
//   export default job({
//     async run({ input, step, sleep, bot }) {
//       const n = await step("count", () => countThings(input.where))
//       await sleep("1h")
//       await bot("stub", `counted ${n}`)
//     },
//   })
//
// A run is durable: lasso keeps what each step answered, and a run that
// sleeps, waits or was cut off (lasso restarted) is started again and
// replays its script, each finished step answering what it answered before
// without running again. So keep what touches the world inside steps: code
// outside them runs on every replay, and must take the same path each time.
// Steps may run side by side (Promise.all) and share names: a replay hands the
// script its answers in the order they first came, so each finds its own.
// A step's own retries try that step again; a job's settings.retries runs a
// whole failed run again, as a new run.
//
// This file is copied into each job's folder by lasso (build.ts); it needs
// nothing but Bun.
import { AsyncLocalStorage } from "node:async_hooks"

type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`

/**
 * Optional named export in main.ts: `export const workflow = [...] satisfies Workflow`.
 * Diagram only. Order is top to bottom. Omit next to continue, use {} to stop,
 * or map short branch labels to stage IDs (including earlier IDs for loops).
 * Only step links to an existing replay key; it never creates a checkpoint.
 */
export type Workflow = ReadonlyArray<{
  readonly id: string
  readonly description: string
  readonly step?: string
  readonly next?: string | Readonly<Record<string, string>>
}>

interface NodeOptions {
  /** A short literal phrase shown in Shape. Never changes the step's replay key. */
  readonly description?: string
}

export interface StepOptions extends NodeOptions {
  /** Tries after the first when fn throws, 0 to 10. */
  readonly retries?: number
  /** Seconds before the first retry, doubled each time after; 5 by default. */
  readonly backoff_seconds?: number
  /** A try that takes longer fails. */
  readonly timeout_seconds?: number
}

export interface RunResult<T = unknown> {
  readonly run: string
  readonly status: "succeeded" | "failed" | "cancelled"
  readonly output?: T
  readonly error?: string
}

export interface Agent {
  readonly address: string
  /** Waits until herdr-core says the agent is no longer working (or it is gone). */
  readonly done: (options?: { readonly timeout?: Duration }) => Promise<void>
}

export interface Context<I = unknown> {
  readonly input: I
  /** This run: its id, its number among its job's runs, and its job's name. */
  readonly self: { readonly id: string; readonly n: number; readonly job: string }
  /** The secrets this job's settings name, and no others. */
  readonly secrets: Readonly<Record<string, string>>
  /** Runs fn once for the run; a replay answers what it answered. Its answer must be JSON. */
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>
  step<T>(name: string, options: StepOptions, fn: () => T | Promise<T>): Promise<T>
  /** Waits, the script stopped meanwhile: "30s", "2h", "1d" or milliseconds. */
  sleep(duration: Duration, options?: NodeOptions): Promise<void>
  /** Waits for send_run_event with this topic; undefined when timeout comes first. */
  waitFor<T = unknown>(
    topic: string,
    options: NodeOptions & { readonly timeout: Duration },
  ): Promise<T | undefined>
  /** A message in a bot's chat, sent once. */
  bot(name: string, text: string, options?: NodeOptions): Promise<void>
  /**
   * Asks a decision model (Settings › Models) typed questions: noul (yes or
   * no, 0 to 1), choice, score. Every question is answered or it throws.
   */
  decide(ask: DecideInput, options?: NodeOptions): Promise<Decided>
  /**
   * Hands lasso something for a push source of kind job (create_push), whose
   * routes take it to a bot, an agent or Duet. Kept in the log; the same id
   * again is taken once.
   */
  push(source: string, item: PushItem, options?: NodeOptions): Promise<void>
  /**
   * Fires the bot this job's spec names (its `bot`): its prompt to the bot, or
   * its watch's command in the bot's folder where the bot runs, waiting for
   * that to end; a watch that failed fails this, and so does a bot whose
   * channel is away (a one-off waits for it, within an hour of its time).
   * A bot job's script is this one call.
   */
  botJob(): Promise<BotJobFired>
  /** Starts a lasso agent with a prompt, in a repo (list_repos) or "scratch". */
  agent(
    options: NodeOptions & {
      readonly repo: string
      readonly prompt: string
      readonly title?: string
    },
  ): Promise<Agent>
  /** Runs another job and waits for it to end. */
  run<T = unknown>(job: string, input?: unknown, options?: NodeOptions): Promise<RunResult<T>>
  /**
   * Runs fn once per item, `concurrency` at a time (4), and waits for all:
   * however many there turn out to be, so read them in a step first. fn takes
   * steps, sleeps and the rest as the script does. Answers come in the items'
   * order; the first to throw fails it, and no more are started. More than
   * `max` items, when given, fails it before any starts.
   */
  map<A, T>(
    items: ReadonlyArray<A>,
    fn: (item: A, index: number) => T | Promise<T>,
    options?: { readonly concurrency?: number; readonly max?: number },
  ): Promise<Array<Awaited<T>>>
  /** Runs another job once per item, `concurrency` at a time (4, up to 32), and waits for all. */
  map<T = unknown>(
    job: string,
    items: ReadonlyArray<unknown>,
    options?: NodeOptions & { readonly concurrency?: number },
  ): Promise<ReadonlyArray<RunResult<T>>>
  /** A line in the run's log; console.log does the same. */
  log(...values: ReadonlyArray<unknown>): void
}

export type Question =
  | {
      readonly type: "noul"
      readonly instructions: string
      readonly criteria?: { readonly true?: string; readonly false?: string }
    }
  | {
      readonly type: "choice"
      readonly instructions: string
      readonly criteria: Readonly<Record<string, string>>
    }
  | {
      readonly type: "score"
      readonly instructions: string
      readonly criteria: ReadonlyArray<string>
    }
export interface DecideInput {
  readonly state: unknown
  readonly questions: Readonly<Record<string, Question>>
  /** By name; the default one otherwise. */
  readonly model?: string
}
export interface Decided {
  readonly model: string
  readonly answers: Readonly<
    Record<
      string,
      {
        readonly noul?: number
        readonly choice?: string
        readonly score?: number
        readonly confidence?: number
        readonly probabilities?: Readonly<Record<string, number>>
      }
    >
  >
  readonly input_tokens: number | null
  readonly ms: number
}

/** Something for a push source: `text` is what is read, the rest is what routes look at. */
export interface PushItem {
  /** Its own id where it came from, so it is taken once whoever sends it again. */
  readonly id?: string
  readonly at?: string | number
  readonly from?: string
  readonly title?: string
  readonly text: string
  readonly data?: unknown
  /** What this job knows of it, for a route's conditions: `{ vip: true }`. */
  readonly facts?: Readonly<Record<string, unknown>>
}

/** What firing a bot's job came to. */
export interface BotJobFired {
  /** prompt: queued for the bot (status queued); watch: its command ran (status, exit, ms). */
  readonly fired: "prompt" | "watch"
  /** A watch's: silent, output, failed, timed_out, dropped_offline. */
  readonly status?: string
  readonly exit?: number
  readonly ms?: number
  /** A watch's failures in a row, this run's included. */
  readonly streak?: number
}

export interface JobDefinition<I = unknown, O = unknown> {
  readonly run: (context: Context<I>) => Promise<O> | O
}

/** A job: what main.ts exports as its default. */
export function job<I = unknown, O = unknown>(
  definition: JobDefinition<I, O>,
): JobDefinition<I, O> {
  return definition
}

// ---- the runtime: lasso starts each part of a run with `bun .lasso-start.ts` --

/** The exit of a script that waits: lasso starts it again when it is time. */
const suspendedExit = 75

const env = (name: string): string => {
  const value = process.env[name]
  if (value === undefined) throw new Error(`lasso/jobs: ${name} is not set; lasso runs this script`)
  return value
}

const ms = (duration: Duration): number => {
  if (typeof duration === "number") return duration
  const found = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration)
  if (!found) throw new Error(`lasso/jobs: ${duration} is no duration ("30s", "2h", "1d")`)
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[found[2] as "ms"]
  return Number(found[1]) * unit
}

class Suspended extends Error {}

/** `work` for each item, `width` at a time, the next started as one ends; its answers in the items' order. */
async function pool<A>(
  items: ReadonlyArray<A>,
  width: number,
  work: (item: A, index: number) => unknown,
): Promise<unknown[]> {
  const answers = Array.from<unknown>({ length: items.length })
  let at = 0
  let failed = false
  const worker = async () => {
    while (at < items.length && !failed) {
      const index = at++
      try {
        answers[index] = await work(items[index] as A, index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return answers
}

/** Starts the run: what lasso's starter file calls with main.ts's default export. */
export async function __start(definition: JobDefinition): Promise<never> {
  const url = env("LASSO_URL")
  const token = env("LASSO_JOB_TOKEN")
  const runId = env("LASSO_RUN_ID")
  let inFlight = 0
  let suspended = 0
  // Every branch has finished or stopped to wait: the script stops here. Looked
  // at once the script has gone on from what it was just told: it may call again.
  const settle = () =>
    setImmediate(() => {
      if (suspended > 0 && inFlight === 0) process.exit(suspendedExit)
    })
  /** Lasso's own refusal: said as lasso said it, and not tried again. */
  class Refused extends Error {}
  const call = async <T>(op: string, body: Record<string, unknown>): Promise<T> => {
    for (let tries = 0; ; tries++) {
      try {
        const answer = await fetch(`${url}/api/job-sdk/${op}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ run: runId, ...body }),
        })
        const text = await answer.text()
        if (answer.ok) return JSON.parse(text) as T
        let said = text
        try {
          said = (JSON.parse(text) as { error?: string }).error ?? text
        } catch {}
        // Only lasso being away (a restart) is worth another try.
        if (answer.status < 502 || answer.status > 504) throw new Refused(said)
        throw new Error(said)
      } catch (error) {
        if (error instanceof Refused || tries >= 4) throw error
        await Bun.sleep(250 * 2 ** tries)
      }
    }
  }
  // The script is told one answer at a time, and goes on from it before the
  // next: lasso numbers the answers as they are told, and a replay tells them
  // in that order again (`order`, what is left of it), anything new after them.
  // So the script makes the same calls in the same order whatever ran beside
  // what, and a call's key can be its name and which one of that name it is.
  const order = await call<{ order: string[] }>("history", {}).then(
    (answer) => answer.order,
    // A lasso from before this order (rolled back to): it keeps none.
    (error) => {
      if (error instanceof Refused) return []
      throw error
    },
  )
  const turns: Array<{ key: string; take: () => Promise<void> }> = []
  let taking = false
  let stalled: ReturnType<typeof setTimeout> | undefined
  const next = () => {
    if (taking) return
    clearTimeout(stalled)
    const at = order.length === 0 ? 0 : turns.findIndex((turn) => turn.key === order[0])
    const turn = turns[at]
    if (!turn) {
      if (turns.length > 0) stalled = setTimeout(skip, 5000)
      return
    }
    turns.splice(at, 1)
    order.shift()
    taking = true
    void turn.take().then(() =>
      setImmediate(() => {
        taking = false
        next()
      }),
    )
  }
  /** The script took another path than before, and never asks for what is next: go on without it. */
  const skip = () => {
    const asked = order.findIndex((key) => turns.some((turn) => turn.key === key))
    const left = order.splice(0, asked === -1 ? order.length : asked)
    console.error(
      `lasso/jobs: this replay did not ask again for ${left.join(", ")}: code outside steps must take the same path each time`,
    )
    next()
  }
  /** `work`'s answer, told to the script when it is its turn. */
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      turns.push({ key, take: () => work().then(resolve, reject) })
      next()
    })
  /** The step whose fn is running. A call made in one is outside the order: a replay skips it with its step. */
  const within = new AsyncLocalStorage<string>()
  /** A call that may say to wait: the branch then stops, and the script ends once all have. */
  const waiting = async <T>(
    op: string,
    body: Record<string, unknown> & { key: string },
  ): Promise<T> => {
    inFlight++
    try {
      const nested = within.getStore() !== undefined
      const ask = () => call<{ suspend?: boolean } & T>(op, { ...body, nested })
      const answer = await (nested ? ask() : inTurn(body.key, ask))
      if (answer.suspend) {
        suspended++
        return new Promise<T>(() => {})
      }
      return answer
    } finally {
      inFlight--
      settle()
    }
  }
  // Each call gets a key: its name, numbered when the same name comes again,
  // after its step's when it is made inside one. Lasso keeps 200 characters.
  const seen = new Map<string, number>()
  const taken = new Set<string>()
  const keyOf = (called: string) => {
    const outer = within.getStore()
    const name = (outer === undefined ? called : `${outer} > ${called}`).slice(0, 190)
    for (;;) {
      const n = (seen.get(name) ?? 0) + 1
      seen.set(name, n)
      const key = n === 1 ? name : `${name}#${n}`
      // A step may be named "save#2" itself.
      if (taken.has(key)) continue
      taken.add(key)
      return key
    }
  }
  const step = <T>(
    name: string,
    second: StepOptions | (() => T | Promise<T>),
    third?: () => T | Promise<T>,
  ): Promise<T> =>
    keyed(
      keyOf(name),
      typeof second === "function" ? {} : second,
      (typeof second === "function" ? second : third) as () => T | Promise<T>,
    )
  const keyed = async <T>(
    key: string,
    options: StepOptions,
    fn: () => T | Promise<T>,
  ): Promise<T> => {
    inFlight++
    const nested = within.getStore() !== undefined
    const tell = <A>(work: () => Promise<A>) => (nested ? work() : inTurn(key, work))
    try {
      const begun = await call<{ done: boolean; output?: T; error?: string; attempt: number }>(
        "step/begin",
        { key, kind: "step" },
      )
      if (begun.done) {
        return await tell(async () => {
          if (begun.error !== undefined) throw new Error(begun.error)
          return begun.output as T
        })
      }
      const most = Math.min(Math.max(options.retries ?? 0, 0), 10) + 1
      for (let attempt = begun.attempt; ; attempt++) {
        try {
          const work = Promise.resolve().then(() => within.run(key, fn))
          const output = await (options.timeout_seconds
            ? Promise.race([
                work,
                Bun.sleep(options.timeout_seconds * 1000).then(() => {
                  throw new Error(`timed out after ${options.timeout_seconds} seconds`)
                }),
              ])
            : work)
          await tell(() =>
            call("step/end", { key, attempt, ok: true, output: output ?? null, nested }),
          )
          return output
        } catch (error) {
          if (error instanceof Suspended) throw error
          // A refusal of lasso's needs no stack: it points into this file, not the script.
          const message =
            error instanceof Refused
              ? error.message
              : error instanceof Error
                ? (error.stack ?? error.message)
                : String(error)
          const last = attempt - begun.attempt + 1 >= most
          const end = () =>
            call("step/end", { key, attempt, ok: false, error: message, final: last, nested })
          if (last) {
            await tell(end)
            throw error
          }
          await end()
          await Bun.sleep((options.backoff_seconds ?? 5) * 1000 * 2 ** (attempt - begun.attempt))
          await call("step/begin", { key, kind: "step", again: attempt + 1 })
        }
      }
    } finally {
      inFlight--
      settle()
    }
  }
  const input = JSON.parse(process.env.LASSO_JOB_INPUT ?? "null") as unknown
  const names = (process.env.LASSO_JOB_SECRETS ?? "").split(",").filter(Boolean)
  const secrets = Object.freeze(
    Object.fromEntries(names.map((name) => [name, process.env[name] ?? ""])),
  )
  const context: Context = {
    input,
    self: {
      id: runId,
      n: Number(process.env.LASSO_RUN_N ?? "0"),
      job: process.env.LASSO_JOB ?? "",
    },
    secrets,
    step: step as Context["step"],
    sleep: async (duration) => {
      const key = keyOf(`sleep ${typeof duration === "number" ? `${duration}ms` : duration}`)
      await waiting("sleep", { key, ms: ms(duration) })
    },
    waitFor: async (topic, options) => {
      const key = keyOf(`waitFor ${topic}`)
      const got = await waiting<{ value?: unknown }>("wait", {
        key,
        topic,
        ms: ms(options.timeout),
      })
      return got.value as never
    },
    bot: async (name, text) => {
      // Chat keeps one message per key: a step tried again after a crash sends once.
      const key = keyOf(`bot ${name}`)
      await keyed(key, {}, () => call("bot", { bot: name, text, key }))
    },
    decide: async (ask) => keyed(keyOf("decide"), {}, () => call<Decided>("decide", { ...ask })),
    push: async (source, item) => {
      const key = keyOf(`push ${source}`)
      await keyed(key, {}, () => call("push", { source, item, key }))
    },
    botJob: async () => {
      // A scheduled run's input says which time it fires.
      const due = (input as { due?: unknown } | null)?.due
      type Fired = Omit<BotJobFired, "fired"> & {
        fired: BotJobFired["fired"] | "waiting"
        watch_run?: string
      }
      let fired: Fired
      for (;;) {
        fired = await keyed(keyOf("bot job"), {}, () =>
          call<Fired>("bot-job", { due: typeof due === "string" ? due : null }),
        )
        // A one-off whose bot's channel is away waits for it.
        if (fired.fired !== "waiting") break
        await context.sleep("30s")
      }
      const { watch_run: watchRun, ...answer } = fired
      if (watchRun === undefined) return answer as BotJobFired
      return await keyed(keyOf("bot job ended"), {}, async () => {
        for (;;) {
          const state = await call<BotJobFired & { running: boolean }>("bot-job-state", {})
          if (!state.running) {
            const { running: _, ...ended } = state
            if (["failed", "timed_out", "dropped_offline"].includes(ended.status ?? "")) {
              throw new Error(
                ended.status === "failed"
                  ? `the watch's command failed (exit ${ended.exit})`
                  : ended.status === "timed_out"
                    ? "the watch's command timed out"
                    : "the bot's channel is not connected, so the watch's output was dropped",
              )
            }
            return ended
          }
          await Bun.sleep(2000)
        }
      })
    },
    agent: async (options) => {
      const key = keyOf(`agent ${options.title ?? options.repo}`)
      const made = await keyed(key, {}, () =>
        call<{ address: string }>("agent", {
          repo: options.repo,
          prompt: options.prompt,
          title: options.title,
          key,
        }),
      )
      return {
        address: made.address,
        done: async (wait) => {
          const limit = wait?.timeout === undefined ? 3_600_000 : ms(wait.timeout)
          for (let looked = 0; looked * 15_000 < limit; looked++) {
            const idle = await step(`agent ${made.address} idle?`, () =>
              call<{ idle: boolean }>("agent-idle", { address: made.address }).then((a) => a.idle),
            )
            if (idle) return
            await context.sleep("15s")
          }
          throw new Error(`agent ${made.address} was still working after ${limit / 1000} seconds`)
        },
      }
    },
    run: async (jobName, childInput) => {
      const key = keyOf(`run ${jobName}`)
      return waiting<RunResult<never>>("child", { key, job: jobName, input: childInput ?? null })
    },
    map: (async (
      first: string | ReadonlyArray<unknown>,
      second: ReadonlyArray<unknown> | ((item: unknown, index: number) => unknown),
      options?: { concurrency?: number; max?: number },
    ) => {
      const wide = Math.max(Math.floor(options?.concurrency ?? 4) || 1, 1)
      if (typeof first === "string") {
        return pool(second as ReadonlyArray<unknown>, Math.min(wide, 32), (item) =>
          context.run(first, item),
        )
      }
      if (options?.max !== undefined && first.length > options.max) {
        throw new Error(`map: ${first.length} items, more than its max of ${options.max}`)
      }
      return pool(first, wide, second as (item: unknown, index: number) => unknown)
    }) as Context["map"],
    log: (...values) => console.log(...values),
  }
  try {
    const output = await definition.run(context)
    await call("done", { output: output ?? null })
    process.exit(0)
  } catch (error) {
    // The run's error is the message; the step that threw keeps its stack.
    const message = error instanceof Error ? error.message : String(error)
    await call("fail", { error: message }).catch(() => undefined)
    process.exit(1)
  }
}

/** `import job from "lasso/jobs"` works as well as the named import. */
export default job
