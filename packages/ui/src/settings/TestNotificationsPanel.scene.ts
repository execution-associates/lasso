import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  LoadTargets,
  TestNotificationsMessage as M,
  TestNotificationsPanel,
  TestTarget,
} from "./TestNotificationsPanel.ts"

const targets = [
  { key: "device:d1", name: "Safari on iPhone", kind: "Push device" },
  { key: "channel:3", name: "ops-slack", kind: "Slack or Mattermost" },
]

const row = (name: string) => HtmlLocator.role("row", { name: new RegExp(name) })

describe("Settings › Notifications › Send a test notification", () => {
  it.effect("tests one target and shows its answer on its row", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TestNotificationsPanel, {})
      s.resolve(LoadTargets, M.Loaded({ targets }))
      s.expect(row("Safari on iPhone")).toHaveText(/Not tested/)
      s.click(HtmlLocator.role("button", { name: "Send a test to ops-slack" })).expectExact(
        TestTarget,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, { key: "channel:3" })
      s.expect(row("ops-slack")).toHaveText(/Sending…/)
      s.resolve(TestTarget, M.Tested({ key: "channel:3", error: "webhook answered 404" }))
      s.expect(row("ops-slack")).toHaveText(/Failed:.*webhook answered 404/)
      s.expect(row("Safari on iPhone")).toHaveText(/Not tested/)
    }),
  )

  it.effect("Test all sends through every target at once and tallies the answers", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TestNotificationsPanel, {})
      s.resolve(LoadTargets, M.Loaded({ targets }))
      s.click(HtmlLocator.role("button", { name: "Test all 2" }))
      assert.deepStrictEqual(
        s.pending.map((one) => one.command.args),
        [{ key: "device:d1" }, { key: "channel:3" }],
      )
      s.resolve(TestTarget, M.Tested({ key: "device:d1", error: null }))
      s.expect(row("Safari on iPhone")).toHaveText(/Sent/)
      s.resolve(TestTarget, M.Tested({ key: "channel:3", error: null })).emitted(
        SettingsSectionEvents.Noticed({ text: "Every test went." }),
      )
      s.expect(row("ops-slack")).toHaveText(/Sent/)
    }),
  )

  it.effect("with nowhere to send, says how to add a place", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TestNotificationsPanel, {})
      s.resolve(LoadTargets, M.Loaded({ targets: [] }))
      s.expect(HtmlLocator.role("region", { name: "Send a test notification" })).toHaveText(
        /Nowhere to send a test yet/,
      )
    }),
  )
})
