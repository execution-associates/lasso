// throne/jobs: what a throne job's script is written with.
//
//   import { job } from "throne/jobs"
//   export default job({
//     async run({ input, step, sleep, bot }) {
//       const n = await step("count", () => countThings(input.where))
//       await sleep("1h")
//       await bot("stub", `counted ${n}`)
//     },
//   })
//
// A run is durable: throne keeps what each step answered, and a run that
// sleeps, waits or was cut off (throne restarted) is started again and
// replays its script, each finished step answering what it answered before
// without running again. So keep what touches the world inside steps: code
// outside them runs on every replay, and must take the same path each time.
// Steps may run side by side (Promise.all) and share names: a replay hands the
// script its answers in the order they first came, and knows each call by the
// branch it is made in, so each finds its own.
// A step's own retries try that step again; a job's settings.retries runs a
// whole failed run again, as a new run.
//
// This file is copied into each job's folder by throne (build.ts); it needs
// nothing but Bun.
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"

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
   * The webhooks this job's settings bind, by the names given there:
   * `hooks.ORDERS.push("2 tickets")`. No key and no address: throne knows the
   * job. The webhook says where it goes: a bot, an agent, Duet, a
   * Claude project, or the log.
   */
  readonly hooks: Readonly<Record<string, Hook>>
  /** @deprecated By a webhook's name, which breaks when it is renamed: bind it, and use `hooks`. */
  push(source: string, item: PushItem, options?: NodeOptions): Promise<void>
  /**
   * Fires the bot this job's spec names (its `bot`): its prompt to the bot, or
   * its watch's command in the bot's folder where the bot runs, waiting for
   * that to end; a watch that failed fails this, and so does a bot whose
   * channel is away (a one-off waits for it, within an hour of its time).
   * A bot job's script is this one call.
   */
  botJob(): Promise<BotJobFired>
  /** Starts a throne agent with a prompt, in a repo (list_repos) or "scratch". */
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

export interface Hook {
  /** Sent once, whatever restarts; an item with an `id` pushed before is not taken again. */
  push(item: string | PushItem, options?: NodeOptions): Promise<void>
}

/** Something pushed: `text` is what is read, the rest is what a webhook's conditions look at. */
export interface PushItem {
  /** Its own id where it came from, so it is taken once whoever sends it again. */
  readonly id?: string
  readonly at?: string | number
  readonly from?: string
  readonly title?: string
  readonly text: string
  /** What the target reads in place of the text, which the log keeps whole. In a digest, its title. */
  readonly note?: string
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

/**
 * What a service's main.ts may export as its default: `fetch`, served on its
 * port (a Hono app is one), `run`, or both. In a service `run` keeps going, and
 * nothing is replayed: step only runs its fn, sleep only waits, and waitFor,
 * run, botJob and a map over a job are not there.
 */
export interface ServiceDefinition {
  readonly fetch?: (request: Request) => Response | Promise<Response>
  readonly run?: (context: Context) => unknown
}

/** A job: what main.ts exports as its default. */
export function job<I = unknown, O = unknown>(
  definition: JobDefinition<I, O>,
): JobDefinition<I, O> {
  return definition
}

// ---- the runtime: throne starts each part of a run with the revision's starter file --

/** The exit of a script that waits: throne starts it again when it is time. */
const suspendedExit = 75

const env = (name: string): string => {
  const value = process.env[name]
  if (value === undefined)
    throw new Error(`throne/jobs: ${name} is not set; throne runs this script`)
  return value
}

const ms = (duration: Duration): number => {
  if (typeof duration === "number") return duration
  const found = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration)
  if (!found) throw new Error(`throne/jobs: ${duration} is no duration ("30s", "2h", "1d")`)
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[found[2] as "ms"]
  return Number(found[1]) * unit
}

class Suspended extends Error {}

/** Where the script is: after which call, or in which item of a map or step's fn. */
interface Place {
  readonly id: string
  /** The nearest place up to here that throne knows of from before. */
  readonly near: string
  /** Inside a step's fn. A replay skips what is made there with its step, so it has no turn. */
  readonly nested: boolean
  /** How many calls of each name were made from here. */
  readonly made: Map<string, number>
}
const place = new AsyncLocalStorage<Place>()
const start: Place = { id: "", near: "", nested: false, made: new Map() }
const idOf = (...parts: ReadonlyArray<string | number>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 16)

/** The places the script has been to in this part. */
const been = new Set<string>([start.id])
/** A place of its own inside another: the calls made in it are after no other's. */
const placeIn = (nested: boolean, ...parts: ReadonlyArray<string | number>): Place => {
  const id = idOf(...parts)
  been.add(id)
  return { id, near: id, nested, made: new Map() }
}
/** The key of the nth call of a name: at most the 200 characters throne keeps. */
const keyFor = (name: string, n: number | "") =>
  n === 1 ? name.slice(0, 200) : `${name.slice(0, 190)}#${n}`

/** A call throne has from before. */
interface Kept {
  readonly id: string
  readonly key: string
  /** The place it was made from. */
  readonly from: string
}
interface History {
  /** The keys of what the script was told, in that order. */
  readonly order: string[]
  /** This run's, and those of the run it picks up (`here` false), which a call is only when it is made in the same place. */
  readonly calls: ReadonlyArray<Kept & { readonly here: boolean }>
}
interface Call extends Kept {
  readonly nested: boolean
}

/** `work` for each item, `width` at a time, the next started as one ends; its answers in the items' order. */
async function pool<A>(
  items: ReadonlyArray<A>,
  width: number,
  work: (item: A, index: number) => unknown,
): Promise<unknown[]> {
  const answers = Array.from<unknown>({ length: items.length })
  let at = 0
  let failed = false
  const from = place.getStore() ?? start
  const nth = (from.made.get("map") ?? 0) + 1
  from.made.set("map", nth)
  // What comes after the map is made from here, whichever item was last.
  const here = placeIn(from.nested, from.id, "map", nth, "of")
  place.enterWith(here)
  const worker = async () => {
    while (at < items.length && !failed) {
      const index = at++
      try {
        // Each item is a place of its own, whichever worker takes it, and when.
        const own = placeIn(from.nested, here.id, index)
        answers[index] = await place.run(own, async () => work(items[index] as A, index))
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return answers
}

/** Starts the run: what throne's starter file calls with main.ts's default export. */
export async function __start(definition: JobDefinition): Promise<never> {
  return begin(definition, false)
}

/** Starts a service: its `fetch` served on loopback, its `run` begun; it ends only if run throws or answers. */
export async function __serve(definition: ServiceDefinition | undefined): Promise<void> {
  if (typeof definition?.fetch === "function") {
    const serve = definition.fetch.bind(definition)
    Bun.serve({
      hostname: "127.0.0.1",
      port: Number(env("PORT")),
      fetch: (request) => serve(request),
    })
  }
  if (typeof definition?.run === "function") await begin(definition as JobDefinition, true)
}

async function begin(definition: JobDefinition, service: boolean): Promise<never> {
  const url = env("THRONE_URL")
  const token = env("THRONE_JOB_TOKEN")
  const runId = env("THRONE_RUN_ID")
  let inFlight = 0
  let suspended = 0
  let served = 0
  // Every branch has finished or stopped to wait: the script stops here. Looked
  // at once the script has gone on from what it was just told: it may call again.
  const settle = () =>
    setImmediate(() => {
      if (suspended > 0 && inFlight === 0) process.exit(suspendedExit)
    })
  /** Throne's own refusal: said as throne said it, and not tried again. */
  class Refused extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message)
    }
  }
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
        // Only throne being away (a restart) is worth another try.
        if (answer.status < 502 || answer.status > 504) throw new Refused(said, answer.status)
        throw new Error(said)
      } catch (error) {
        if (error instanceof Refused || tries >= 4) throw error
        await Bun.sleep(250 * 2 ** tries)
      }
    }
  }
  // The script is told one answer at a time, and goes on from it before the
  // next: throne numbers the answers as they are told, and a replay tells them
  // in that order again (`order`, what is left of it), anything new after them.
  // So the script goes on as it went, races and all.
  const history = await call<History>("history", {}).catch((error): History => {
    // A throne from before this (rolled back to) keeps none.
    if (error instanceof Refused && error.status === 404) return { order: [], calls: [] }
    throw error
  })
  const { order } = history
  const known = new Map(history.calls.map((one) => [one.id, one]))
  const taken = new Set(history.calls.map((one) => one.key))
  /** The calls answered before throne kept where each was made. */
  const unplaced = new Set(order.filter((key) => !taken.has(key)))
  const used = new Map<string, number>()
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
      `throne/jobs: this replay did not ask in time for ${left.join(", ")}: code outside steps must take the same path each time`,
    )
    next()
  }
  /** `work`'s answer, told to the script when it is its turn. */
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      turns.push({ key, take: () => work().then(resolve, reject) })
      next()
    })
  /** A call that may say to wait: the branch then stops, and the script ends once all have. */
  const waiting = async <T>(op: string, made: Call, body: Record<string, unknown>): Promise<T> => {
    if (service)
      throw new Error(`throne/jobs: a service has no ${op === "child" ? "run" : "waitFor"}`)
    inFlight++
    try {
      const ask = () => call<{ suspend?: boolean } & T>(op, { ...made, ...body })
      const answer = await (made.nested ? ask() : inTurn(made.key, ask))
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
  /**
   * A call of the script's. Its key is its name, numbered when the name comes
   * again. Its id is where it was made: after which call, in which branch. A
   * branch keeps its place across its awaits, so a replay's call has the id it
   * had, whatever runs beside it and however long that takes, and throne says
   * which key that id has.
   */
  const claim = (name: string): Call => {
    // A service is never replayed, and runs on: nothing is kept of its calls.
    if (service) return { key: `${name}#${++served}`, id: "", from: "", nested: false }
    const from = place.getStore() ?? start
    const nth = (from.made.get(name) ?? 0) + 1
    from.made.set(name, nth)
    const here = idOf(from.id, name, nth)
    const own = been.has(here) ? idOf(here, "again") : here
    // A call from before throne kept ids is known by its order alone.
    const byOrder = unplaced.has(keyFor(name, (used.get(name) ?? 0) + 1))
    const kept = known.get(own) ?? (byOrder ? undefined : strayed(name, from))
    const id = kept?.id ?? own
    let key = kept?.key
    let old = false
    // New, or from before throne kept ids: then the calls' order tells them apart.
    for (let n = (used.get(name) ?? 0) + 1; key === undefined; n++) {
      const free = keyFor(name, n)
      used.set(name, n)
      if (taken.has(free)) continue
      key = free
      old = unplaced.has(free)
    }
    taken.add(key)
    been.add(id)
    // What the script does next, it does after this call.
    place.enterWith({
      id,
      near: kept || old ? id : from.near,
      nested: from.nested,
      made: new Map(),
    })
    return { key, id, from: from.id, nested: from.nested }
  }
  /**
   * The call this one was, when the script came to it another way (it left out
   * a call, or made one more): one of its name that came later on this same
   * branch, nothing in between made this time. Never another branch's.
   */
  const strayed = (name: string, from: Place): Kept | undefined =>
    history.calls.find((one) => {
      if (!one.here || been.has(one.id)) return false
      if (one.key !== keyFor(name, 1) && !one.key.startsWith(keyFor(name, ""))) return false
      let at: string | undefined = one.from
      while (at !== undefined && !been.has(at)) at = known.get(at)?.from
      return at === from.near
    })
  const step = <T>(
    name: string,
    second: StepOptions | (() => T | Promise<T>),
    third?: () => T | Promise<T>,
  ): Promise<T> =>
    keyed(
      claim(name),
      typeof second === "function" ? {} : second,
      (typeof second === "function" ? second : third) as () => T | Promise<T>,
    )
  /** A service's step: its fn, with its retries and timeout, and nothing kept. */
  const direct = async <T>(options: StepOptions, fn: () => T | Promise<T>): Promise<T> => {
    const most = Math.min(Math.max(options.retries ?? 0, 0), 10) + 1
    for (let attempt = 1; ; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const work = Promise.resolve().then(fn)
        if (!options.timeout_seconds) return await work
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`timed out after ${options.timeout_seconds} seconds`)),
            options.timeout_seconds! * 1000,
          )
        })
        return await Promise.race([work, late])
      } catch (error) {
        if (attempt >= most) throw error
        await Bun.sleep((options.backoff_seconds ?? 5) * 1000 * 2 ** (attempt - 1))
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const keyed = async <T>(
    made: Call,
    options: StepOptions,
    fn: () => T | Promise<T>,
  ): Promise<T> => {
    if (service) return direct(options, fn)
    inFlight++
    const tell = <A>(work: () => Promise<A>) => (made.nested ? work() : inTurn(made.key, work))
    const inside = placeIn(true, made.id, "in")
    try {
      const begun = await call<{ done: boolean; output?: T; error?: string; attempt: number }>(
        "step/begin",
        { ...made, kind: "step" },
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
          const work = Promise.resolve().then(() => place.run(inside, fn))
          const output = await (options.timeout_seconds
            ? Promise.race([
                work,
                Bun.sleep(options.timeout_seconds * 1000).then(() => {
                  throw new Error(`timed out after ${options.timeout_seconds} seconds`)
                }),
              ])
            : work)
          await tell(() => call("step/end", { ...made, attempt, ok: true, output: output ?? null }))
          return output
        } catch (error) {
          if (error instanceof Suspended) throw error
          // A refusal of throne's needs no stack: it points into this file, not the script.
          const message =
            error instanceof Refused
              ? error.message
              : error instanceof Error
                ? (error.stack ?? error.message)
                : String(error)
          const last = attempt - begun.attempt + 1 >= most
          const end = () =>
            call("step/end", { ...made, attempt, ok: false, error: message, final: last })
          if (last) {
            await tell(end)
            throw error
          }
          await end()
          await Bun.sleep((options.backoff_seconds ?? 5) * 1000 * 2 ** (attempt - begun.attempt))
          await call("step/begin", { ...made, kind: "step", again: attempt + 1 })
        }
      }
    } finally {
      inFlight--
      settle()
    }
  }
  const input = JSON.parse(process.env.THRONE_JOB_INPUT ?? "null") as unknown
  const names = (process.env.THRONE_JOB_SECRETS ?? "").split(",").filter(Boolean)
  const secrets = Object.freeze(
    Object.fromEntries(names.map((name) => [name, process.env[name] ?? ""])),
  )
  const context: Context = {
    input,
    self: {
      id: runId,
      n: Number(process.env.THRONE_RUN_N ?? "0"),
      job: process.env.THRONE_JOB ?? "",
    },
    secrets,
    step: step as Context["step"],
    sleep: async (duration) => {
      if (service) return Bun.sleep(ms(duration))
      const made = claim(`sleep ${typeof duration === "number" ? `${duration}ms` : duration}`)
      await waiting("sleep", made, { ms: ms(duration) })
    },
    waitFor: async (topic, options) => {
      const made = claim(`waitFor ${topic}`)
      const got = await waiting<{ value?: unknown }>("wait", made, {
        topic,
        ms: ms(options.timeout),
      })
      return got.value as never
    },
    bot: async (name, text) => {
      // Chat keeps one message per key: a step tried again after a crash sends once.
      const made = claim(`bot ${name}`)
      await keyed(made, {}, () => call("bot", { bot: name, text, key: made.key }))
    },
    decide: async (ask) => keyed(claim("decide"), {}, () => call<Decided>("decide", { ...ask })),
    push: async (source, item) => {
      const made = claim(`push ${source}`)
      await keyed(made, {}, () => call("push", { source, item, key: made.key }))
    },
    hooks: new Proxy<Record<string, Hook>>(
      {},
      {
        get: (_, name) =>
          typeof name === "symbol"
            ? undefined
            : {
                push: async (item: string | PushItem) => {
                  const made = claim(`push ${name}`)
                  const given = typeof item === "string" ? { text: item } : item
                  await keyed(made, {}, () =>
                    call("push", { hook: name, item: given, key: made.key }),
                  )
                },
              },
      },
    ),
    botJob: async () => {
      if (service) throw new Error("throne/jobs: a service has no botJob")
      // A scheduled run's input says which time it fires.
      const due = (input as { due?: unknown } | null)?.due
      type Fired = Omit<BotJobFired, "fired"> & {
        fired: BotJobFired["fired"] | "waiting"
        watch_run?: string
      }
      let fired: Fired
      for (;;) {
        fired = await keyed(claim("bot job"), {}, () =>
          call<Fired>("bot-job", { due: typeof due === "string" ? due : null }),
        )
        // A one-off whose bot's channel is away waits for it.
        if (fired.fired !== "waiting") break
        await context.sleep("30s")
      }
      const { watch_run: watchRun, ...answer } = fired
      if (watchRun === undefined) return answer as BotJobFired
      return await keyed(claim("bot job ended"), {}, async () => {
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
      const asked = claim(`agent ${options.title ?? options.repo}`)
      const made = await keyed(asked, {}, () =>
        call<{ address: string }>("agent", {
          repo: options.repo,
          prompt: options.prompt,
          title: options.title,
          key: asked.key,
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
      const made = claim(`run ${jobName}`)
      return waiting<RunResult<never>>("child", made, { job: jobName, input: childInput ?? null })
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

/** `import job from "throne/jobs"` works as well as the named import. */
export default job
