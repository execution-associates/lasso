import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { PushState } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import {
  LoadPush,
  NotificationsSection,
  NotificationsSectionMessage,
  RemoveDevice,
  TestPush,
} from "./NotificationsSection.ts"

const now = Date.UTC(2026, 10, 28, 12)
const push: PushState = {
  key: true,
  devices: [
    { id: "d1", name: "Safari on iPhone", added_at: now - 2 * 86_400_000 },
    { id: "d2", name: "Chrome on Mac", added_at: now - 5 * 60_000 },
  ],
}

const button = (name: string) => HtmlLocator.role("button", { name })
const devices = HtmlLocator.role("list", { name: "Devices" })

describe("NotificationsSection", () => {
  it.effect("shows the push key and the devices, with when each was added", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.expect(button("Send a test")).toBeAbsent()
      s.resolve(LoadPush, NotificationsSectionMessage.SucceededLoadPush({ push }))
        .expect(HtmlLocator.role("definition"))
        .toHaveText(/key is set/)
        .expect(devices)
        .toHaveText(/Safari on iPhone.*added 2 days ago.*Chrome on Mac.*added 5 min ago/s)
    }),
  )

  it.effect("sends a test, and removes a device", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(LoadPush, NotificationsSectionMessage.SucceededLoadPush({ push }))
      s.click(button("Send a test")).expectExact(TestPush)
      s.resolve(TestPush, NotificationsSectionMessage.SucceededTestPush({ sent: 2 })).emitted(
        SettingsSectionEvents.Noticed({ text: "Sent a test to 2 devices" }),
      )
      s.click(button("Remove Chrome on Mac")).expectExact(RemoveDevice)
      s.resolve(RemoveDevice, NotificationsSectionMessage.SucceededRemoveDevice({ id: "d2" }))
        .emitted(SettingsSectionEvents.Noticed({ text: "Removed Chrome on Mac" }))
        .resolve(
          LoadPush,
          NotificationsSectionMessage.SucceededLoadPush({
            push: { ...push, devices: [push.devices[0]!] },
          }),
        )
        .expect(devices)
        .toHaveText(/Safari on iPhone/)
        .expect(button("Remove Chrome on Mac"))
        .toBeAbsent()
    }),
  )

  it.effect("with no devices, a test cannot be sent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NotificationsSection, { now })
      s.resolve(
        LoadPush,
        NotificationsSectionMessage.SucceededLoadPush({ push: { key: true, devices: [] } }),
      )
        .expect(button("Send a test"))
        .toBeDisabled()
        .expect(Locator.text("No devices yet. Open lasso on a phone and allow notifications."))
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
        .expect(devices)
        .toBeAbsent()
    }),
  )
})
