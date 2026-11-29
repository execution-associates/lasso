import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { PushState } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import {
  LoadPush,
  NotificationsSection,
  NotificationsSectionMessage,
  RemoveDevice,
  SaveKinds,
  TestDevice,
  TurnOnPush,
} from "./NotificationsSection.ts"

const now = Date.UTC(2026, 10, 28, 12)
const kinds = {
  agent_question: true,
  agent_permission: true,
  bot_ask: true,
  agent_done: false,
  bot_down: true,
  bot_recovered: true,
}
const push: PushState = {
  key: true,
  public_key:
    "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
  devices: [
    { id: "d1", name: "Safari on iPhone", added_at: now - 2 * 86_400_000, kinds },
    { id: "d2", name: "Chrome on Mac", added_at: now - 5 * 60_000, kinds },
  ],
}

const button = (name: string) => HtmlLocator.role("button", { name })
const gridButton = (name: string) => Locator.inside(grid, button(name))
// The grid and the phone's sections are both on the page (CSS shows one): the grid's are asked for.
const grid = HtmlLocator.role("table")
const kindSwitch = (name: string) => Locator.inside(grid, HtmlLocator.role("switch", { name }))
const loaded = NotificationsSectionMessage.SucceededLoadPush({ push, here: null })

describe("NotificationsSection", () => {
  it.effect(
    "is kinds by devices: each device's switch per kind, Finished work off by default",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(NotificationsSection, { now })
        s.resolve(LoadPush, loaded)
          .expect(HtmlLocator.role("columnheader", { name: /Safari on iPhone/ }))
          .toExist()
          .expect(kindSwitch("Agent questions on Chrome on Mac"))
          .toBeChecked()
          .expect(kindSwitch("Finished work on Chrome on Mac"))
          .toBeChecked(false)
          .expect(HtmlLocator.role("definition"))
          .toHaveText(/key is set/)
      }),
  )

  it.effect("a switch sends the device's whole map of kinds", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(LoadPush, loaded)
        .click(kindSwitch("Finished work on Safari on iPhone"))
        .expectExact(SaveKinds)
      assert.deepStrictEqual(s.pending[0]!.command.args, {
        id: "d1",
        kinds: { ...kinds, agent_done: true },
      })
      s.resolve(SaveKinds, NotificationsSectionMessage.SavedKinds({ reason: null }))
        .expect(kindSwitch("Finished work on Safari on iPhone"))
        .toBeChecked()
    }),
  )

  it.effect("sends a test to one device, and removes one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(LoadPush, loaded)
        .click(gridButton("Send a test to Chrome on Mac"))
        .expectExact(TestDevice)
      s.resolve(
        TestDevice,
        NotificationsSectionMessage.CompletedTest({ name: "Chrome on Mac", reason: null }),
      ).emitted(
        SettingsSectionEvents.Noticed({
          text: "Sent a test notification to Chrome on Mac. If nothing appears, check your system's notification settings for that browser (and Focus or Do Not Disturb).",
        }),
      )
      s.click(gridButton("Remove Chrome on Mac")).expectExact(RemoveDevice)
      s.resolve(RemoveDevice, NotificationsSectionMessage.SucceededRemoveDevice({ id: "d2" }))
        .emitted(
          SettingsSectionEvents.Noticed({
            text: "Removed Chrome on Mac. It gets no more notifications.",
          }),
        )
        .expect(button("Remove Chrome on Mac"))
        .toBeAbsent()
    }),
  )

  it.effect("turns on for this browser with the server's key, and names it once it is one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(LoadPush, loaded).click(button("Turn on for this browser")).expectExact(TurnOnPush)
      assert.deepStrictEqual(s.pending[0]!.command.args, { key: push.public_key })
      s.resolve(
        TurnOnPush,
        NotificationsSectionMessage.TurnedOn({
          device: { id: "d3", name: "Firefox on Linux", added_at: now, kinds },
          reason: null,
        }),
      )
        .emitted(SettingsSectionEvents.Noticed({ text: "Notifications are on for this browser." }))
        .expect(button("Turn on for this browser"))
        .toBeAbsent()
        .expect(HtmlLocator.role("columnheader", { name: /This browser · Firefox on Linux/ }))
        .toExist()
    }),
  )

  it.effect("says not available yet when the server has no Web Push", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(
        LoadPush,
        NotificationsSectionMessage.FailedLoadPush({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
    }),
  )
})
