import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  BotAlerts,
  BotAlertsEvents,
  BotAlertsMessage as M,
  LoadBotAlerts,
  SendBotAlerts,
} from "./Alerts.ts"

const data = (mode: string, alerts: Record<string, unknown>) => ({
  row: {
    bot: "jessica",
    health: { state: "ok" },
    alert: { down: false },
    hold: { held: false },
    mode,
    alerts,
  },
  channels: [
    { id: 3, name: "ops-slack", kind: "slack", enabled: true, config: {} },
    { id: 4, name: "jessica-beat", kind: "heartbeat", enabled: true, config: { bot: "jessica" } },
  ],
  deliveries: [],
})

const body = (s: { pending: ReadonlyArray<{ command: { args: unknown } }> }) =>
  JSON.parse((s.pending[0]!.command.args as { body: string }).body) as unknown

describe("a bot's Alerts tab", () => {
  it.effect("routing to chosen channels keeps the bot's other alert settings", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotAlerts, { bot: "jessica" })
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: "jessica" })
      s.resolve(LoadBotAlerts, M.Loaded({ data: data("inherit", { down_after: 600 }) }))
      s.expect(HtmlLocator.role("region", { name: "Where its alerts go" })).toHaveText(
        /Heartbeat: jessica-beat/,
      )
      s.change(HtmlLocator.role("combobox", { name: "Where jessica's alerts go" }), "custom")
      assert.deepStrictEqual(body(s), { down_after: 600, mode: "custom", channels: [] })
      s.resolve(SendBotAlerts, M.Saved({ text: "saved" })).emitted(
        BotAlertsEvents.Noticed({ text: "saved" }),
      )
      s.resolve(
        LoadBotAlerts,
        M.Loaded({ data: data("custom", { down_after: 600, mode: "custom", channels: [] }) }),
      )
      s.click(HtmlLocator.role("switch", { name: "ops-slack" })).expectExact(SendBotAlerts)
      assert.deepStrictEqual(body(s), { down_after: 600, mode: "custom", channels: [3] })
      s.resolve(SendBotAlerts, M.Failed({ reason: "no such channel" }))
    }),
  )

  it.effect("holds and releases the bot", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotAlerts, { bot: "jessica" })
      s.resolve(LoadBotAlerts, M.Loaded({ data: data("inherit", {}) }))
      s.click(HtmlLocator.role("button", { name: "Hold jessica" })).expectExact(SendBotAlerts)
      const args = s.pending[0]!.command.args as { method: string; path: string }
      assert.strictEqual(args.method, "POST")
      assert.strictEqual(args.path, "/api/bots/jessica/hold")
      s.resolve(SendBotAlerts, M.Saved({ text: "jessica is held" })).emitted(
        BotAlertsEvents.Noticed({ text: "jessica is held" }),
      )
      s.resolve(
        LoadBotAlerts,
        M.Loaded({
          data: {
            ...data("inherit", {}),
            row: { ...data("inherit", {}).row, hold: { held: true } },
          },
        }),
      )
      s.click(HtmlLocator.role("button", { name: "Release jessica" })).expectExact(SendBotAlerts)
      assert.strictEqual((s.pending[0]!.command.args as { method: string }).method, "DELETE")
      s.resolve(SendBotAlerts, M.Failed({ reason: "no such bot" }))
      s.expect(HtmlLocator.role("alert")).toHaveText("no such bot")
    }),
  )
})
