// The Claude API settings for agents on the Agent SDK: the API key they bill
// (a reference, op:// or env:NAME, never the key) and what the footer reads of
// the plan's monthly API credits: the grant, the day its cycle starts, and an
// optional Admin API key (also a reference) that reads the organization's spend.
import type { Db } from "@throne/chat-server/pg"

export interface ClaudeApiSettings {
  /** The API key's reference, from the Console organization linked to the plan; "" when unset. */
  readonly key: string
  /** An Admin API key's reference (sk-ant-admin…), to read the organization's spend; "" when unset. */
  readonly adminKey: string
  /** The monthly grant in US dollars (Ultra: 200, Max: 100). */
  readonly grantUsd: number
  /** The day of the month the grant renews (the plan's billing day), 1 to 28. */
  readonly cycleDay: number
}

export const defaultClaudeApi: ClaudeApiSettings = {
  key: "",
  adminKey: "",
  grantUsd: 200,
  cycleDay: 3,
}

const kvKey = "claude_api"

export async function readClaudeApi(db: Db): Promise<ClaudeApiSettings> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", kvKey)
  if (!row) return defaultClaudeApi
  try {
    const raw = JSON.parse(row.value) as Partial<ClaudeApiSettings>
    return {
      key: typeof raw.key === "string" ? raw.key : "",
      adminKey: typeof raw.adminKey === "string" ? raw.adminKey : "",
      grantUsd:
        typeof raw.grantUsd === "number" && raw.grantUsd >= 0
          ? raw.grantUsd
          : defaultClaudeApi.grantUsd,
      cycleDay:
        typeof raw.cycleDay === "number" && raw.cycleDay >= 1 && raw.cycleDay <= 28
          ? Math.floor(raw.cycleDay)
          : defaultClaudeApi.cycleDay,
    }
  } catch {
    return defaultClaudeApi
  }
}

export async function writeClaudeApi(
  db: Db,
  settings: ClaudeApiSettings,
): Promise<ClaudeApiSettings> {
  await db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    kvKey,
    JSON.stringify(settings),
  )
  return readClaudeApi(db)
}

/** The API key's reference, or undefined when none is set. */
export const claudeApiKey = async (db: Db): Promise<string | undefined> =>
  (await readClaudeApi(db)).key || undefined

/** The current grant cycle's first moment, the `cycleDay` on or before `now` (UTC). */
export function cycleStart(cycleDay: number, now: Date = new Date()): Date {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), cycleDay))
  if (start.getTime() > now.getTime()) start.setUTCMonth(start.getUTCMonth() - 1)
  return start
}

/** The next renewal, one month after the cycle's start. */
export function cycleEnd(cycleDay: number, now: Date = new Date()): Date {
  const end = cycleStart(cycleDay, now)
  end.setUTCMonth(end.getUTCMonth() + 1)
  return end
}
