// Claude Code's usage windows: the 5-hour block, the 7-day window and a
// model's own weekly limit, as the endpoint Claude Code itself reads reports
// them, with the token from ~/.claude/.credentials.json. Answered from a
// cache for 25 s, since several browsers poll; after a 429 the endpoint is
// left alone for five minutes and the last good reading is served. The
// token is never logged and never leaves this module but in the request.
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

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
    readonly source: "organization" | "lasso"
    readonly error?: string
  }
}

export interface UsageProvider {
  readonly name: string
  readonly plan?: string
  readonly limits: ReadonlyArray<UsageLimit>
  readonly err?: string
}

export interface UsageOptions {
  readonly fetch?: typeof fetch
  readonly credentials?: () => Promise<string | undefined>
  readonly now?: () => number
  /**
   * Keeps the last good reading across restarts (lasso.db), so a restart while
   * the endpoint is rate-limiting still shows real figures.
   */
  readonly kept?: {
    readonly load: () => UsageProvider | undefined
    readonly save: (provider: UsageProvider) => void
  }
}

const hour = 60 * 60 * 1000
const cacheMs = 25_000
const cooldownMs = 5 * 60 * 1000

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

export class Usage {
  private cached: { at: number; providers: ReadonlyArray<UsageProvider> } | undefined
  private lastGood: UsageProvider | undefined
  private quietUntil = 0
  private running: Promise<ReadonlyArray<UsageProvider>> | undefined

  constructor(private readonly options: UsageOptions = {}) {
    this.lastGood = options.kept?.load()
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** Claude Code's windows; an empty list when it is not signed in here. */
  read(): Promise<ReadonlyArray<UsageProvider>> {
    if (this.cached && this.now() - this.cached.at < cacheMs)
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

  private async fetchClaude(): Promise<UsageProvider | undefined> {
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
          "user-agent": "lasso-usage/1",
        },
        signal: AbortSignal.timeout(12_000),
      })
    } catch {
      return failed("request failed")
    }
    if (answer.status === 429) this.quietUntil = this.now() + cooldownMs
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
    const provider: UsageProvider = { name: "Claude Code", limits }
    if (limits.length > 0) {
      this.lastGood = provider
      this.options.kept?.save(provider)
    }
    return provider
  }
}
