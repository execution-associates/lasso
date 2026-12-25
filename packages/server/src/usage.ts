// Claude Code's usage windows: the 5-hour block, the 7-day window and a
// model's own weekly limit, as the endpoint Claude Code itself reads reports
// them, with the token from ~/.claude/.credentials.json. Read at most every
// five minutes, however many browsers poll: the endpoint allows few reads.
// After a 429 it is left alone for as long as its Retry-After says (a read
// before then is refused again), and the last good reading is served with
// when it was read (`asOf`), so a page can say it is old. The token is never
// logged and never leaves this module but in the request.
//
// Codex's windows come the same way when asked for (Settings › Appearance ›
// Footer): from the endpoint Codex CLI reads, with its ChatGPT login
// (llm/codex.ts), on a cache and cooldown of their own.
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { type CodexOptions, codexReadHeaders, codexToken } from "./llm/codex.ts"

export interface UsageLimit {
  readonly label: string
  readonly percent: number
  readonly resetsAt?: string
  readonly countdown?: boolean
  /** How far through the window it is, 0-100, or -1 when that is not known. */
  readonly elapsedPct: number
  readonly windowMs?: number
  /** A dollar grant (the monthly API credits): what remains of it, and whose spend it counts. */
  readonly amount?: {
    readonly remainingUsd: number
    readonly grantUsd: number
    readonly source: "organization" | "throne"
    readonly error?: string
  }
}

export interface UsageProvider {
  readonly name: string
  readonly plan?: string
  readonly limits: ReadonlyArray<UsageLimit>
  /** When these figures were read; later answers repeat them while the endpoint refuses. */
  readonly asOf?: string
  readonly err?: string
}

export interface UsageOptions {
  readonly fetch?: typeof fetch
  readonly credentials?: () => Promise<string | undefined>
  /** Codex's login: its token and account, or undefined when it has none. */
  readonly codexCredentials?: () => Promise<{ token: string; account: string } | undefined>
  readonly codex?: CodexOptions
  readonly now?: () => number
  /**
   * Keeps the last good reading across restarts (the database), so a restart
   * while the endpoint is rate-limiting still shows real figures.
   */
  readonly kept?: {
    readonly load: () => Promise<UsageProvider | undefined>
    readonly save: (provider: UsageProvider) => Promise<void>
  }
}

const hour = 60 * 60 * 1000
/** Between good readings of Claude's usage. */
const cacheMs = 5 * 60 * 1000
/** Between readings of Codex's, and before trying again after Claude's could not be read. */
const briefMs = 25_000
const cooldownMs = 5 * 60 * 1000
/** Added to Retry-After, so the next read lands after the wait and not on its edge. */
const marginMs = 10_000
/** No wait is longer than this, whatever the endpoint answers. */
const longestWaitMs = 6 * hour

/** How long a 429 says to stay away: its Retry-After (seconds or a date), never under five minutes. */
export function restMs(retryAfter: string | null, now: number): number {
  const seconds = retryAfter === null || retryAfter.trim() === "" ? Number.NaN : Number(retryAfter)
  const asked = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter ?? "") - now
  return Number.isNaN(asked)
    ? cooldownMs
    : Math.min(longestWaitMs, Math.max(cooldownMs, asked + marginMs))
}

/** The OAuth access token Claude Code signed in with, or undefined. */
export async function claudeToken(
  file = join(homedir(), ".claude", ".credentials.json"),
): Promise<string | undefined> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as {
      claudeAiOauth?: { accessToken?: unknown }
    }
    const token = parsed.claudeAiOauth?.accessToken
    return typeof token === "string" && token.startsWith("sk-ant-oat") ? token : undefined
  } catch {
    return undefined
  }
}

const iso = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value === "") return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

const num = (value: unknown): number | undefined => {
  const n = typeof value === "string" ? Number(value) : value
  return typeof n === "number" && Number.isFinite(n) ? n : undefined
}

export function elapsedPct(resetsAt: string | undefined, windowMs: number, now: number): number {
  if (!resetsAt) return -1
  const start = Date.parse(resetsAt) - windowMs
  return Math.min(100, Math.max(0, Math.trunc(((now - start) / windowMs) * 100)))
}

/** The usage endpoint's answer as windows. */
export function claudeLimits(root: Record<string, unknown>, now: number): Array<UsageLimit> {
  const limits: Array<UsageLimit> = []
  const window = (key: string, label: string, windowMs: number, countdown: boolean) => {
    const block = root[key] as Record<string, unknown> | undefined
    const used = num(block?.utilization)
    if (!block || used === undefined) return
    const resetsAt = iso(block.resets_at)
    limits.push({
      label,
      percent: Math.round(Math.max(0, used)),
      ...(resetsAt ? { resetsAt } : {}),
      ...(countdown ? { countdown } : {}),
      elapsedPct: elapsedPct(resetsAt, windowMs, now),
      windowMs,
    })
  }
  window("five_hour", "5-Hour Block", 5 * hour, true)
  window("seven_day", "7-Day Rolling", 7 * 24 * hour, false)
  // A model's own weekly limit, such as Fable's.
  const scoped = Array.isArray(root.limits) ? (root.limits as Array<Record<string, unknown>>) : []
  for (const one of scoped) {
    const percent = num(one?.percent)
    if (one?.kind !== "weekly_scoped" || percent === undefined) continue
    const model = (one.scope as { model?: { display_name?: unknown } } | undefined)?.model
    const name =
      typeof model?.display_name === "string" && model.display_name !== ""
        ? model.display_name
        : "Scoped"
    const resetsAt = iso(one.resets_at)
    limits.push({
      label: `${name} Weekly`,
      percent: Math.round(Math.max(0, percent)),
      ...(resetsAt ? { resetsAt } : {}),
      elapsedPct: elapsedPct(resetsAt, 7 * 24 * hour, now),
      windowMs: 7 * 24 * hour,
    })
    break
  }
  return limits
}

/** Codex's usage endpoint's answer as windows: `rate_limit`'s primary and secondary windows. */
export function codexLimits(root: Record<string, unknown>, now: number): Array<UsageLimit> {
  const rate = root.rate_limit as Record<string, unknown> | undefined
  const limits: Array<UsageLimit> = []
  const window = (key: string) => {
    const block = rate?.[key] as Record<string, unknown> | undefined
    const used = num(block?.used_percent)
    const seconds = num(block?.limit_window_seconds)
    if (!block || used === undefined || seconds === undefined || seconds <= 0) return
    const windowMs = seconds * 1000
    const resetAt = num(block.reset_at)
    const resetsAt = resetAt === undefined ? undefined : new Date(resetAt * 1000).toISOString()
    // Codex names its windows by length: five hours today, a week.
    const label =
      windowMs <= 6 * hour
        ? "5-Hour Block"
        : windowMs >= 6 * 24 * hour
          ? "7-Day Rolling"
          : `${Math.round(windowMs / hour)}-Hour Window`
    limits.push({
      label,
      percent: Math.round(Math.max(0, used)),
      ...(resetsAt ? { resetsAt } : {}),
      ...(windowMs <= 24 * hour ? { countdown: true } : {}),
      elapsedPct: elapsedPct(resetsAt, windowMs, now),
      windowMs,
    })
  }
  window("primary_window")
  window("secondary_window")
  return limits
}

const planName = (value: unknown): string | undefined =>
  typeof value === "string" && value !== ""
    ? value.charAt(0).toUpperCase() + value.slice(1)
    : undefined

export class Usage {
  private cached: { at: number; providers: ReadonlyArray<UsageProvider> } | undefined
  private lastGood: UsageProvider | undefined
  /** The kept reading, read once, before the first read uses it. */
  private loaded: Promise<void> | undefined
  /** Whether the latest reading was a good one, not the last good one repeated. */
  private fresh = false
  private quietUntil = 0
  private running: Promise<ReadonlyArray<UsageProvider>> | undefined
  private codexCached: { at: number; provider: UsageProvider | undefined } | undefined
  private codexGood: UsageProvider | undefined
  private codexQuietUntil = 0
  private codexRunning: Promise<UsageProvider | undefined> | undefined

  constructor(private readonly options: UsageOptions = {}) {}

  private loadKept(): Promise<void> {
    this.loaded ??= (async () => {
      const kept = await this.options.kept?.load().catch(() => undefined)
      // One kept without its time cannot be told from a current one.
      if (kept?.asOf !== undefined) this.lastGood ??= kept
    })()
    return this.loaded
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** Claude Code's windows; an empty list when it is not signed in here. */
  read(): Promise<ReadonlyArray<UsageProvider>> {
    if (this.cached && this.now() - this.cached.at < (this.fresh ? cacheMs : briefMs))
      return Promise.resolve(this.cached.providers)
    this.running ??= this.fetchClaude()
      .then((provider) => {
        const providers = provider ? [provider] : []
        this.cached = { at: this.now(), providers }
        return providers
      })
      .finally(() => {
        this.running = undefined
      })
    return this.running
  }

  /** Codex's windows; undefined when this machine has no ChatGPT login for Codex. */
  readCodex(): Promise<UsageProvider | undefined> {
    if (this.codexCached && this.now() - this.codexCached.at < briefMs)
      return Promise.resolve(this.codexCached.provider)
    this.codexRunning ??= this.fetchCodex()
      .then((provider) => {
        this.codexCached = { at: this.now(), provider }
        return provider
      })
      .finally(() => {
        this.codexRunning = undefined
      })
    return this.codexRunning
  }

  private async fetchCodex(): Promise<UsageProvider | undefined> {
    const login = await (
      this.options.codexCredentials ?? (() => codexToken(this.options.codex).catch(() => undefined))
    )()
    if (!login) return undefined
    const failed = (err: string): UsageProvider =>
      this.codexGood ?? { name: "Codex", limits: [], err }
    if (this.now() < this.codexQuietUntil) return failed("cooldown")
    let answer: Response
    try {
      answer = await (this.options.fetch ?? fetch)("https://chatgpt.com/backend-api/wham/usage", {
        headers: await codexReadHeaders(login.token, login.account, this.options.codex),
        signal: AbortSignal.timeout(12_000),
      })
    } catch {
      return failed("request failed")
    }
    if (answer.status === 429)
      this.codexQuietUntil = this.now() + restMs(answer.headers.get("retry-after"), this.now())
    if (!answer.ok) {
      await answer.body?.cancel().catch(() => undefined)
      return failed(`http ${answer.status}`)
    }
    let root: Record<string, unknown>
    try {
      root = (await answer.json()) as Record<string, unknown>
    } catch {
      return failed("bad response")
    }
    const limits = codexLimits(root ?? {}, this.now())
    const plan = planName(root?.plan_type)
    const provider: UsageProvider = {
      name: "Codex",
      ...(plan ? { plan } : {}),
      limits,
      asOf: new Date(this.now()).toISOString(),
    }
    if (limits.length > 0) this.codexGood = provider
    return provider
  }

  private async fetchClaude(): Promise<UsageProvider | undefined> {
    this.fresh = false
    await this.loadKept()
    const token = await (this.options.credentials ?? (() => claudeToken()))()
    if (!token) return undefined
    const failed = (err: string): UsageProvider =>
      this.lastGood ?? { name: "Claude Code", limits: [], err }
    if (this.now() < this.quietUntil) return failed("cooldown")
    let answer: Response
    try {
      answer = await (this.options.fetch ?? fetch)("https://api.anthropic.com/api/oauth/usage", {
        headers: {
          authorization: `Bearer ${token}`,
          "anthropic-beta": "oauth-2025-04-20",
          "content-type": "application/json",
          "user-agent": "throne-usage/1",
        },
        signal: AbortSignal.timeout(12_000),
      })
    } catch {
      return failed("request failed")
    }
    if (answer.status === 429)
      this.quietUntil = this.now() + restMs(answer.headers.get("retry-after"), this.now())
    if (!answer.ok) {
      await answer.body?.cancel().catch(() => undefined)
      return failed(`http ${answer.status}`)
    }
    let root: Record<string, unknown>
    try {
      root = (await answer.json()) as Record<string, unknown>
    } catch {
      return failed("bad response")
    }
    const limits = claudeLimits(root ?? {}, this.now())
    const provider: UsageProvider = {
      name: "Claude Code",
      limits,
      asOf: new Date(this.now()).toISOString(),
    }
    if (limits.length > 0) {
      this.fresh = true
      this.lastGood = provider
      await this.options.kept?.save(provider).catch(() => undefined)
    }
    return provider
  }
}
