import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  AccessSection,
  AccessSectionMessage,
  AddAdmin,
  FixAccessApp,
  LoadAccess,
  RemoveAdmin,
  SaveSessionHours,
} from "./AccessSection.ts"
import type { AccessState } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"

const access: AccessState = {
  team: "example.cloudflareaccess.com",
  account: "Example",
  connected: true,
  hostname: "lasso.example.com",
  admins: ["me@example.com", "you@example.com"],
  sessionHours: 168,
  bots: [
    { name: "jessica", app: "lasso · jessica", drifted: false, clients: 2 },
    { name: "stub", app: "lasso · stub", drifted: true },
  ],
}

const button = (name: string) => HtmlLocator.role("button", { name })
const loaded = (state: AccessState = access) =>
  Effect.map(HtmlScene.make(AccessSection, {}), (s) =>
    s.resolve(LoadAccess, AccessSectionMessage.SucceededLoadAccess({ access: state })),
  )

describe("AccessSection", () => {
  it.effect(
    "shows the Cloudflare connection, the admins, the session length and each bot's application",
    () =>
      Effect.gen(function* () {
        const s = yield* loaded()
        const cloudflare = HtmlLocator.role("region", { name: "Cloudflare" })
        s.expect(Locator.inside(cloudflare, Locator.tag("dl")))
          .toHaveCount(1)
          .expect(Locator.inside(cloudflare, Locator.text("example.cloudflareaccess.com")))
          .toExist()
          .expect(Locator.inside(cloudflare, Locator.text("lasso.example.com")))
          .toExist()
          .expect(HtmlLocator.role("button", { name: "Reconnect" }))
          .toExist()
        s.expect(HtmlLocator.role("list", { name: "Admins" }))
          .toHaveText(/me@example\.com.*you@example\.com/s)
          .expect(HtmlLocator.role("combobox", { name: "Stay signed in for" }))
          .toHaveValue("168")
          .expect(HtmlLocator.role("table", { name: "Access applications" }))
          .toHaveText(/jessica.*lasso\.example\.com\/b\/jessica\/.*2.*in step.*stub.*drifted/s)
      }),
  )

  it.effect(
    "a drifted application is fixed, an admin added and removed, the session length picked",
    () =>
      Effect.gen(function* () {
        const s = yield* loaded()
        s.click(button("Fix stub's application")).expectExact(FixAccessApp)
        s.resolve(FixAccessApp, AccessSectionMessage.SucceededFixAccessApp({ name: "stub" }))
          .emitted(
            SettingsSectionEvents.Noticed({ text: "Set stub's Access application back in step" }),
          )
          .resolve(LoadAccess, AccessSectionMessage.SucceededLoadAccess({ access }))
        const admin = HtmlLocator.role("textbox", { name: "Add an admin" })
        s.type(admin, "nobody").expect(button("Add admin")).toBeDisabled()
        s.type(admin, "new@example.com").submit(admin).expectExact(AddAdmin)
        assert.deepStrictEqual(s.pending[0]?.command.args, { email: "new@example.com" })
        s.resolve(
          AddAdmin,
          AccessSectionMessage.FailedAddAdmin({ reason: "Cloudflare refused it" }),
        )
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Cloudflare refused it")
        s.click(button("Remove you@example.com"))
          .expectNone()
          .click(button("Remove"))
          .expectExact(RemoveAdmin)
        s.resolve(
          RemoveAdmin,
          AccessSectionMessage.SucceededRemoveAdmin({ email: "you@example.com" }),
        )
          .emitted(SettingsSectionEvents.Noticed({ text: "you@example.com is no longer an admin" }))
          .resolve(
            LoadAccess,
            AccessSectionMessage.SucceededLoadAccess({
              access: { ...access, admins: ["me@example.com"] },
            }),
          )
          .expect(HtmlLocator.role("list", { name: "Admins" }))
          .toHaveText(/The last admin cannot be removed/)
        s.change(HtmlLocator.role("combobox", { name: "Stay signed in for" }), "720").expectExact(
          SaveSessionHours,
        )
        assert.deepStrictEqual(s.pending[0]?.command.args, { hours: 720 })
        s.resolve(SaveSessionHours, AccessSectionMessage.SucceededSaveSessionHours({ hours: 720 }))
          .emitted(SettingsSectionEvents.Noticed({ text: "Clients stay signed in for 30 days" }))
          .resolve(LoadAccess, AccessSectionMessage.SucceededLoadAccess({ access }))
      }),
  )

  it.effect("says not available yet when the server has no front door to report", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccessSection, {})
      s.expect(Locator.text("Reading the front door…")).toExist()
      s.resolve(
        LoadAccess,
        AccessSectionMessage.FailedLoadAccess({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
    }),
  )
})
