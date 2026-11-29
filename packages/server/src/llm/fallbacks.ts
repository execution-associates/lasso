// Fallbacks: a chain set once per model, which every place that uses the model
// (a profile, a subagent, naming) gets with it. The gateway tries a model, and
// when it fails for a reason the policy names it tries the same model again a
// few times, then the next model in its chain. A model that failed rests for a
// while (Retry-After, a limit's reset, else the policy's rest; longer each time
// a quota is spent) and is skipped until its rest ends, also across restarts.
// Nothing switches once any of an answer has gone to the caller.
//
// Modelled on omp's retry chains (per-model chains, its triggers, retries
// before the chain, return to the primary when its rest ends) and magpie's
// gateway (hold an answer until it is clearly passing; rests kept on disk,
// escalating for spent quotas; when everything rests, ask the one whose rest
// ends soonest).
import type { Database } from "bun:sqlite"
import type { Failure } from "./anthropic.ts"

export const Triggers = [
  "rateLimit",
  "usageLimit",
  "overloaded",
  "stalled",
  "authRefused",
  "refusal",
] as const
export type Trigger = (typeof Triggers)[number]

export interface FallbackPolicy {
  /** Which failures walk the chain. A context that is too long never does: Claude Code compacts. */
  readonly triggers: Readonly<Record<Trigger, boolean>>
  /** Tries of the same model before its chain, for a failure that may pass (not a spent quota). */
  readonly retries: number
  /** After a fallback answered: go back to the primary once its rest ends, or stay on the fallback. */
  readonly afterwards: "return" | "stay"
  /** How long a failed model rests when nothing says how long. */
  readonly restMinutes: number
}

export interface FallbackSettings {
  readonly policy: FallbackPolicy
  /** A model's chain, by the model's id (`<provider>/<model>`, `claude/opus` for the subscription's). */
  readonly chains: Readonly<Record<string, ReadonlyArray<string>>>
}

export const defaultPolicy: FallbackPolicy = {
  triggers: {
    rateLimit: true,
    usageLimit: true,
    overloaded: true,
    stalled: true,
    authRefused: true,
    refusal: false,
  },
  retries: 2,
  afterwards: "return",
  restMinutes: 5,
}

/** One time the gateway left a model, for the Models view's "recently". */
export interface FallbackEvent {
  readonly at: number
  /** The model the session asked for. */
  readonly requested: string
  /** The model that failed. */
  readonly failed: string
  readonly reason: Trigger
  /** The model that answered in the end; null when none did. */
  readonly answered: string | null
}

interface Rest {
  readonly until: number
  readonly reason: Trigger
  /** Spent quotas in a row: each rests longer. */
  readonly strikes: number
}

const keys = {
  settings: "fallbacks",
  rests: "fallback_rests",
  recent: "fallback_recent",
  stay: "fallback_stay",
} as const

const read = <T>(db: Database, key: string, fallback: T): T => {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?").get(key)
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return fallback
  }
}

const write = (db: Database, key: string, value: unknown): void => {
  db.query(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value))
}

export class FallbackError extends Error {}

const modelId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[^\s/][^\s]{0,199}$/

/** The settings as stored, with anything malformed read as the default. */
export function readFallbacks(db: Database): FallbackSettings {
  const raw = read<Record<string, unknown>>(db, keys.settings, {})
  const policy = { ...defaultPolicy, ...(typeof raw.policy === "object" ? raw.policy : {}) }
  const triggers = { ...defaultPolicy.triggers, ...policy.triggers }
  const chains: Record<string, Array<string>> = {}
  if (raw.chains && typeof raw.chains === "object") {
    for (const [from, to] of Object.entries(raw.chains as Record<string, unknown>)) {
      if (!modelId.test(from) || !Array.isArray(to)) continue
      const list = to.filter((one): one is string => typeof one === "string" && modelId.test(one))
      if (list.length > 0) chains[from] = list
    }
  }
  return {
    policy: {
      triggers,
      retries: Number.isInteger(policy.retries) ? Math.min(5, Math.max(0, policy.retries)) : 2,
      afterwards: policy.afterwards === "stay" ? "stay" : "return",
      restMinutes:
        typeof policy.restMinutes === "number" && policy.restMinutes > 0
          ? Math.min(1440, policy.restMinutes)
          : 5,
    },
    chains,
  }
}

/** Saves the settings whole, refusing a chain that names a model twice or itself. */
export function writeFallbacks(db: Database, settings: FallbackSettings): FallbackSettings {
  for (const [from, to] of Object.entries(settings.chains)) {
    if (!modelId.test(from))
      throw new FallbackError(`${from} is not a model id (<provider>/<model>)`)
    const seen = new Set([from])
    for (const one of to) {
      if (!modelId.test(one))
        throw new FallbackError(`${one} is not a model id (<provider>/<model>)`)
      if (seen.has(one)) throw new FallbackError(`${from}'s fallbacks name ${one} twice`)
      seen.add(one)
    }
  }
  const p = settings.policy
  if (!Number.isInteger(p.retries) || p.retries < 0 || p.retries > 5) {
    throw new FallbackError("retries is a whole number from 0 to 5")
  }
  if (!(p.restMinutes > 0 && p.restMinutes <= 1440)) {
    throw new FallbackError("the rest is between a minute and a day")
  }
  const chains = Object.fromEntries(
    Object.entries(settings.chains).filter(([, to]) => to.length > 0),
  )
  write(db, keys.settings, { policy: p, chains })
  // A new set of chains starts afresh: no model stays on a fallback from the old one.
  write(db, keys.stay, {})
  return readFallbacks(db)
}

/** Which trigger a failure is, or null for one no fallback helps (a bad request, a gone caller). */
export function triggerOf(failure: Failure): Trigger | null {
  const message = failure.message
  if (failure.status === 499) return null
  if (
    failure.type === "billing_error" ||
    failure.status === 402 ||
    /usage limit|allowance is used up|quota|insufficient (credit|balance|funds)|credits? (are )?(exhausted|used up)/i.test(
      message,
    )
  ) {
    return "usageLimit"
  }
  if (failure.type === "authentication_error" || failure.status === 401) return "authRefused"
  if (failure.type === "permission_error" || failure.status === 403) return "authRefused"
  if (failure.status === 429 || failure.type === "rate_limit_error") return "rateLimit"
  if (/did not answer in time|stopped answering|broke off|could not be reached/i.test(message)) {
    return "stalled"
  }
  if (
    failure.status >= 500 ||
    failure.type === "overloaded_error" ||
    failure.type === "api_error"
  ) {
    return "overloaded"
  }
  if (failure.status === 400 && /content[ _-]?filter|safety|refus/i.test(message)) return "refusal"
  return null
}

const quotaLadderMs = [30, 120, 480, 1440].map((minutes) => minutes * 60_000)

/** Retry-After as milliseconds: seconds, or an HTTP date. */
const afterMs = (value: string | undefined, now: number): number | undefined => {
  if (value === undefined) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

export class FallbackState {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  settings(): FallbackSettings {
    return readFallbacks(this.db)
  }

  /** When a model's rest ends, or undefined when it is not resting. */
  restingUntil(model: string): number | undefined {
    const rest = read<Record<string, Rest>>(this.db, keys.rests, {})[model]
    return rest && rest.until > this.now() ? rest.until : undefined
  }

  /** A failed model rests: as long as the failure said, else the policy's rest, longer for a spent quota. */
  rest(model: string, reason: Trigger, failure: Failure, policy: FallbackPolicy): void {
    const now = this.now()
    const rests = read<Record<string, Rest>>(this.db, keys.rests, {})
    const before = rests[model]
    const strikes = reason === "usageLimit" ? (before?.strikes ?? 0) + 1 : 0
    const told = afterMs(failure.retryAfter, now)
    const ms =
      told ??
      (reason === "usageLimit"
        ? (quotaLadderMs[Math.min(strikes, quotaLadderMs.length) - 1] ?? quotaLadderMs[0]!)
        : policy.restMinutes * 60_000)
    rests[model] = { until: now + Math.max(1000, ms), reason, strikes }
    for (const [name, one] of Object.entries(rests)) {
      if (one.until < now - 7 * 86_400_000) delete rests[name]
    }
    write(this.db, keys.rests, rests)
  }

  /** A model that answered rests no more, and its spent-quota count starts over. */
  answered(model: string): void {
    const rests = read<Record<string, Rest>>(this.db, keys.rests, {})
    if (rests[model] === undefined) return
    delete rests[model]
    write(this.db, keys.rests, rests)
  }

  /** The model a session's requests for `requested` go to while the policy says stay. */
  stayingOn(requested: string): string | undefined {
    return read<Record<string, string>>(this.db, keys.stay, {})[requested]
  }

  stay(requested: string, on: string): void {
    const stay = read<Record<string, string>>(this.db, keys.stay, {})
    if (stay[requested] === on) return
    stay[requested] = on
    write(this.db, keys.stay, stay)
  }

  record(event: Omit<FallbackEvent, "at">): void {
    const recent = read<Array<FallbackEvent>>(this.db, keys.recent, [])
    recent.unshift({ at: this.now(), ...event })
    write(this.db, keys.recent, recent.slice(0, 100))
  }

  recent(): ReadonlyArray<FallbackEvent> {
    return read<Array<FallbackEvent>>(this.db, keys.recent, [])
  }

  /** Every model resting now, with when it ends and why. */
  rests(): Readonly<Record<string, { until: number; reason: Trigger }>> {
    const now = this.now()
    return Object.fromEntries(
      Object.entries(read<Record<string, Rest>>(this.db, keys.rests, {}))
        .filter(([, one]) => one.until > now)
        .map(([name, one]) => [name, { until: one.until, reason: one.reason }]),
    )
  }

  /**
   * The models to try for a request, in order: the one it asked for (or the
   * fallback it stays on), then its chain, those resting left out. When every
   * one rests, the one whose rest ends soonest is tried alone.
   */
  plan(requested: string): ReadonlyArray<string> {
    const { chains, policy } = this.settings()
    const chain = chains[requested] ?? []
    // Staying on a fallback leaves the primary out until the chains are saved again.
    const staying = policy.afterwards === "stay" ? this.stayingOn(requested) : undefined
    const order =
      staying !== undefined && chain.includes(staying)
        ? chain.slice(chain.indexOf(staying))
        : [requested, ...chain]
    const awake = order.filter((one) => this.restingUntil(one) === undefined)
    if (awake.length > 0) return awake
    const soonest = [...order].sort(
      (a, b) => (this.restingUntil(a) ?? 0) - (this.restingUntil(b) ?? 0),
    )[0]
    return soonest === undefined ? [requested] : [soonest]
  }
}
