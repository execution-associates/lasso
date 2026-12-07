// The thinking effort Claude Code on this machine starts a model on, from its
// settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`'s): a model's
// own `modelSettings[<id>].effortLevel`, else `effortLevel`. A Chat shows it
// when nothing newer says (no `--effort`, no `/effort`, nothing seen by the tap).
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface ClaudeEfforts {
  readonly default: string | null
  /** By model id, as Claude Code keys `modelSettings`. */
  readonly models: Readonly<Record<string, string>>
}

const none: ClaudeEfforts = { default: null, models: {} }
let held: { path: string; mtime: number; efforts: ClaudeEfforts } | undefined

const settingsPath = () =>
  join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json")

const level = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z]{1,20}$/.test(value) ? value : null

/** Read again only when the file has changed. */
export function claudeEfforts(path: string = settingsPath()): ClaudeEfforts {
  let mtime: number
  try {
    mtime = statSync(path).mtimeMs
  } catch {
    return none
  }
  if (held?.path === path && held.mtime === mtime) return held.efforts
  let efforts = none
  try {
    const settings = JSON.parse(readFileSync(path, "utf8")) as {
      effortLevel?: unknown
      modelSettings?: Record<string, { effortLevel?: unknown } | null>
    }
    const models: Record<string, string> = {}
    for (const [model, one] of Object.entries(settings.modelSettings ?? {})) {
      const set = level(one?.effortLevel)
      if (set) models[model] = set
    }
    efforts = { default: level(settings.effortLevel), models }
  } catch {
    // Unreadable or mid-write: nothing to say this time.
  }
  held = { path, mtime, efforts }
  return efforts
}
