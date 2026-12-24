// The plan's monthly API credits, for the footer. No documented Anthropic API
// returns a credit balance, so the remaining amount is computed: the grant
// (a setting, Ultra's $200 by default) less what was spent since the cycle
// began. The spend is the organization's, from the Admin API's cost report,
// when an Admin key is set; otherwise only what throne's own SDK agents spent,
// and the entry says so. The Console is never scraped.
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { sdkRoot } from "./agents.ts"
import { cycleEnd, cycleStart, type ClaudeApiSettings } from "./settings.ts"

export interface Credits {
  readonly grantUsd: number
  readonly spentUsd: number
  readonly remainingUsd: number
  /** The cycle's start and its renewal, ISO. */
  readonly since: string
  readonly renews: string
  /** "organization": the Admin API's cost report; "throne": throne's own agents only. */
  readonly source: "organization" | "throne"
  /** Why the organization's spend could not be read, when an Admin key is set. */
  readonly error?: string
}

/** What throne's SDK agents spent since `since`, from their spend.jsonl lines. */
export async function throneSpend(since: number, root = sdkRoot()): Promise<number> {
  const dirs = await readdir(root).catch(() => [] as Array<string>)
  let total = 0
  for (const dir of dirs) {
    const text = await readFile(join(root, dir, "spend.jsonl"), "utf8").catch(() => "")
    for (const line of text.split("\n")) {
      if (line === "") continue
      try {
        const one = JSON.parse(line) as { at?: number; usd?: number }
        if (typeof one.at === "number" && one.at >= since && typeof one.usd === "number")
          total += one.usd
      } catch {
        // A line being written.
      }
    }
  }
  return total
}

/**
 * The organization's spend since `since`, from the Admin API's cost report
 * (GET /v1/organizations/cost_report, an `sk-ant-admin…` key). Its amounts are
 * in cents, as decimal strings.
 */
export async function organizationSpend(
  adminKey: string,
  since: Date,
  until: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  let total = 0
  let page: string | undefined
  for (let pages = 0; pages < 20; pages += 1) {
    const url = new URL("https://api.anthropic.com/v1/organizations/cost_report")
    url.searchParams.set("starting_at", since.toISOString())
    url.searchParams.set("ending_at", until.toISOString())
    url.searchParams.set("limit", "31")
    if (page) url.searchParams.set("page", page)
    const answer = await fetchImpl(url, {
      headers: { "x-api-key": adminKey, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(10_000),
    })
    // The status alone: an error body could echo a request back.
    if (!answer.ok) throw new Error(`the Admin API answered ${answer.status}`)
    const body = (await answer.json()) as {
      data?: ReadonlyArray<{ results?: ReadonlyArray<{ amount?: string | number }> }>
      has_more?: boolean
      next_page?: string | null
    }
    for (const bucket of body.data ?? []) {
      for (const result of bucket.results ?? []) {
        const cents = Number(result.amount)
        if (Number.isFinite(cents)) total += cents / 100
      }
    }
    if (!body.has_more || !body.next_page) break
    page = body.next_page
  }
  return total
}

export async function readCredits(
  settings: ClaudeApiSettings,
  resolve: (reference: string) => Promise<string>,
  now: Date = new Date(),
  fetchImpl: typeof fetch = fetch,
): Promise<Credits> {
  const since = cycleStart(settings.cycleDay, now)
  const renews = cycleEnd(settings.cycleDay, now)
  const base = {
    grantUsd: settings.grantUsd,
    since: since.toISOString(),
    renews: renews.toISOString(),
  }
  const make = (spentUsd: number, source: Credits["source"], error?: string): Credits => ({
    ...base,
    spentUsd,
    remainingUsd: Math.max(0, settings.grantUsd - spentUsd),
    source,
    ...(error ? { error } : {}),
  })
  if (settings.adminKey) {
    try {
      const key = await resolve(settings.adminKey)
      return make(await organizationSpend(key, since, now, fetchImpl), "organization")
    } catch (error) {
      const why = error instanceof Error ? error.message : "the Admin API could not be read"
      return make(await throneSpend(since.getTime()), "throne", why)
    }
  }
  return make(await throneSpend(since.getTime()), "throne")
}
