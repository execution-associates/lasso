import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  ClaudeUpdatesMessage,
  ClaudeUpdatesPanel,
  LoadClaudeUpdates,
  SaveClaudeUpdates,
} from "./ClaudeUpdatesPanel.ts"
import { claudeCodeLine } from "../bot/Bot.ts"
import { SettingsSectionEvents } from "./events.ts"

const view = {
  enabled: false,
  time: "04:00",
  timezone: "America/Los_Angeles",
  nextRun: null,
  inWindow: false,
  windowMinutes: 180,
  latest: "2.1.332",
  bots: [
    {
      name: "jessica",
      machine: null,
      running: "2.1.326",
      installed: "2.1.332",
      latest: "2.1.332",
      status: "working",
      would: "busy",
      reason: "runs 2.1.326; mid-turn",
      updated: null,
    },
    {
      name: "stub",
      machine: null,
      running: "2.1.332",
      installed: "2.1.332",
      latest: "2.1.332",
      status: "done",
      would: "current",
      reason: "runs 2.1.332",
      updated: { from: "2.1.330", to: "2.1.332", at: "2026-11-28T12:00:00.000Z" },
    },
  ],
}

describe("Settings › Agents › Claude Code updates", () => {
  it.effect("reads every bot as a dry run, turns on, and saves the time and zone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ClaudeUpdatesPanel, {})
      // What it is set to first, then each bot's version, which takes longer.
      assert.deepStrictEqual(s.pending[0]?.command.args, { bots: false })
      s.resolve(
        LoadClaudeUpdates,
        ClaudeUpdatesMessage.Loaded({ view: { ...view, bots: [] }, withBots: false }),
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, { bots: true })
      s.resolve(LoadClaudeUpdates, ClaudeUpdatesMessage.Loaded({ view, withBots: true }))
      const table = HtmlLocator.role("table", { name: "Each bot's Claude Code" })
      s.expect(table).toHaveText(/2\.1\.326 → 2\.1\.332/)
      s.expect(table).toHaveText(/Behind, busy/)
      s.expect(table).toHaveText(/Up to date/)
      s.click(
        HtmlLocator.role("switch", { name: /Restart bots onto a newer Claude Code/ }),
      ).expectExact(SaveClaudeUpdates)
      assert.deepStrictEqual(JSON.parse((s.pending[0]!.command.args as { body: string }).body), {
        enabled: true,
      })
      s.resolve(
        SaveClaudeUpdates,
        ClaudeUpdatesMessage.Saved({
          view: { ...view, enabled: true, nextRun: "2026-11-30T12:00:00.000Z", bots: [] },
          text: "Daily Claude Code updates on",
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Daily Claude Code updates on" }))
      // A save answers without the bots: the table read before stays.
      s.expect(table).toHaveText(/Up to date/)
      s.type(HtmlLocator.role("textbox", { name: "Timezone" }), "Europe/Berlin")
      s.submit(HtmlLocator.role("form", { name: "When Claude Code updates run" })).expectExact(
        SaveClaudeUpdates,
      )
      assert.deepStrictEqual(JSON.parse((s.pending[0]!.command.args as { body: string }).body), {
        time: "04:00",
        timezone: "Europe/Berlin",
      })
      s.resolve(
        SaveClaudeUpdates,
        ClaudeUpdatesMessage.Failed({
          reason: "timezone: an IANA name such as America/Los_Angeles or UTC",
        }),
      )
      s.expect(HtmlLocator.role("alert")).toHaveText(/IANA name/)
    }),
  )

  it.effect("a change made while the bots are read is not undone by their answer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ClaudeUpdatesPanel, {})
      s.resolve(
        LoadClaudeUpdates,
        ClaudeUpdatesMessage.Loaded({ view: { ...view, bots: [] }, withBots: false }),
      )
      const daily = HtmlLocator.role("switch", { name: /Restart bots onto a newer Claude Code/ })
      s.keepPending(LoadClaudeUpdates)
      s.click(daily)
      s.resolve(
        SaveClaudeUpdates,
        ClaudeUpdatesMessage.Saved({
          view: { ...view, enabled: true, bots: [] },
          text: "Daily Claude Code updates on",
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Daily Claude Code updates on" }))
      s.resolve(LoadClaudeUpdates, ClaudeUpdatesMessage.Loaded({ view, withBots: true }))
      s.expect(daily).toBeChecked()
      s.expect(HtmlLocator.role("table", { name: "Each bot's Claude Code" })).toExist()
    }),
  )

  it.effect("a bot's page says the version it runs, not when it was updated", () =>
    Effect.sync(() => {
      const updated = { from: "2.1.326", to: "2.1.332", at: "2026-11-29T12:00:00.000Z" }
      const base = { installed: "2.1.332", latest: "2.1.332", checkedAt: null }
      assert.strictEqual(
        claudeCodeLine({ ...base, running: "2.1.332", updated }),
        "Claude Code 2.1.332",
      )
    }),
  )
})
