// The daily Claude Code updates for bots (claude-updates.ts) as actions: the
// setting with a dry run of what the next run would do, and its change. They
// are Settings' `claude_updates` section (voice.ts) too.
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { type ClaudeUpdates, UpdateError, type UpdateSettings, windowMs } from "./claude-updates.ts"

const S = Schema
const optional = Schema.optionalKey

export function claudeUpdateActions(updates: ClaudeUpdates): ReadonlyArray<ThroneAction> {
  const guard = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof UpdateError) throw new ActionError(error.message)
      throw error
    }
  }
  return [
    action({
      name: "get_claude_updates",
      description: `Daily Claude Code updates for bots: whether they are on, the time of day (HH:MM) and IANA timezone they run at, the next run, and, unless bots is false, every bot read now: the Claude Code it runs (Claude Code's own session record of its process), the one installed on its machine (claude --version in its launch's login shell), the newest released, herdr-core's status, and what the run would do (would: restart, busy, current, stopped or unknown, with reason). This is a dry run: nothing restarts. The run restarts an idle bot that runs an older Claude Code than is installed, onto its own session; a busy one is tried every minute for ${windowMs / 3_600_000} hours, then waits a day.`,
      method: "GET",
      path: "claude-updates",
      input: S.Struct({ bots: optional(S.Union([S.Boolean, S.String])) }),
      run: async ({ bots }) => ({
        updates: await updates.view(bots !== false && bots !== "false" && bots !== "0"),
      }),
    }),
    action({
      name: "update_claude_updates",
      description:
        "Change the daily Claude Code updates for bots; what is not given stays. enabled: restart bots once a day when their machine has a newer Claude Code installed than they run. time: HH:MM on a 24-hour clock, e.g. 04:00. timezone: an IANA name, e.g. America/Los_Angeles or UTC.",
      method: "PATCH",
      path: "claude-updates",
      input: S.Struct({
        enabled: optional(S.Boolean),
        time: optional(S.String),
        timezone: optional(S.String),
      }),
      run: async (change) => {
        await guard(() => updates.update(change as Partial<UpdateSettings>))
        return { updates: await updates.view(false) }
      },
    }),
  ]
}
