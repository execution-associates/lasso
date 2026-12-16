import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  ConnectAccess,
  LoadServerSettings,
  SaveServerSettings,
  ServerPanel,
  ServerPanelMessage,
} from "./ServerPanel.ts"

const loaded = {
  settings: [
    {
      name: "LASSO_ACCESS_EMAILS",
      section: "access" as const,
      label: "Admins",
      hint: "Who reaches everything.",
      kind: "text" as const,
      localOnly: true,
      live: true,
      value: "me@example.com",
      set: true,
    },
    {
      name: "LASSO_CLOUDFLARE_API_TOKEN",
      section: "access" as const,
      label: "Cloudflare API token",
      hint: "An account token.",
      kind: "secret" as const,
      localOnly: true,
      live: true,
      set: true,
    },
    {
      name: "LASSO_ASK_PUSH",
      section: "notifications" as const,
      label: "Type answers into terminals",
      hint: "Off: agents pull them.",
      kind: "switch" as const,
      localOnly: false,
      live: false,
      value: "",
      set: false,
    },
    {
      name: "LASSO_PAGE_PUSH",
      section: "notifications" as const,
      label: "Type page events into terminals",
      hint: "When off, agents read page events with page_events.",
      kind: "switch" as const,
      localOnly: false,
      live: false,
      value: "",
      set: false,
    },
    {
      name: "LASSO_PAGE_QUIET_SECONDS",
      section: "notifications" as const,
      label: "Page event quiet time (seconds)",
      hint: "Defaults to 20 seconds.",
      kind: "text" as const,
      localOnly: false,
      live: false,
      value: "",
      set: false,
    },
  ],
  process: [
    { name: "LASSO_PORT", value: "8290" },
    { name: "LASSO_LISTEN_ACCESS", value: "127.0.0.1:8096" },
    { name: "LASSO_LISTEN_BOTS", value: "" },
  ],
}

describe("Settings › Server", () => {
  it.effect(
    "saves a section's changes, a secret only when one is typed, through its own door",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ServerPanel, {})
        s.resolve(LoadServerSettings, ServerPanelMessage.Loaded({ loaded }))
        // The secret's field is empty, masked, and says one is saved.
        const token = HtmlLocator.label("Cloudflare API token")
        s.expect(token).toHaveAttribute("type", "password")
        s.expect(token).toHaveAttribute("placeholder", "Saved · type a new one to replace it")
        s.type(HtmlLocator.role("textbox", { name: "Admins" }), "me@example.com,you@example.com")
        s.click(HtmlLocator.role("button", { name: "Save access" })).expectExact(SaveServerSettings)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          section: "access",
          settings: { LASSO_ACCESS_EMAILS: "me@example.com,you@example.com" },
        })
        // Through Access the save is refused, and the panel says why.
        s.resolve(
          SaveServerSettings,
          ServerPanelMessage.FailedSave({
            reason: "the Access settings change only from this machine",
            section: "access",
          }),
        )
        s.expect(Locator.text("the Access settings change only from this machine")).toExist()
      }),
  )

  it.effect(
    "a switch saves 0 or 1, says when it applies, and the process's own are read-only",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ServerPanel, {})
        s.resolve(LoadServerSettings, ServerPanelMessage.Loaded({ loaded }))
        s.expect(Locator.text("Off: agents pull them. Applies when lasso restarts.")).toExist()
        s.click(HtmlLocator.role("switch", { name: /Type answers into terminals/ }))
        s.click(HtmlLocator.role("switch", { name: /Type page events into terminals/ }))
        s.type(HtmlLocator.role("textbox", { name: "Page event quiet time (seconds)" }), "30")
        s.click(HtmlLocator.role("button", { name: "Save notifications" })).expectExact(
          SaveServerSettings,
        )
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          section: "notifications",
          settings: { LASSO_ASK_PUSH: "0", LASSO_PAGE_PUSH: "0", LASSO_PAGE_QUIET_SECONDS: "30" },
        })
        s.resolve(
          SaveServerSettings,
          ServerPanelMessage.SucceededSave({ loaded, section: "notifications" }),
        ).emitted(SettingsSectionEvents.Noticed({ text: "Saved the settings." }))
        s.expect(Locator.text("127.0.0.1:8096")).toExist()
        s.expect(Locator.text("not set")).toExist()
      }),
  )

  it.effect("the Access panel says where its listener stands", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerPanel, {})
      s.resolve(
        LoadServerSettings,
        ServerPanelMessage.Loaded({
          loaded: {
            ...loaded,
            accessListener: {
              address: "127.0.0.1:8096",
              listening: true,
              from: "settings",
              problem: null,
            },
          },
        }),
      )
      s.expect(
        Locator.text(
          "Listening for Cloudflare Access on 127.0.0.1:8096: point your tunnel's public hostname at http://127.0.0.1:8096.",
        ),
      ).toExist()
      s.type(HtmlLocator.role("textbox", { name: "Admins" }), "you@example.com")
      s.click(HtmlLocator.role("button", { name: "Save access" })).expectExact(SaveServerSettings)
      s.resolve(
        SaveServerSettings,
        ServerPanelMessage.SucceededSave({
          loaded: {
            ...loaded,
            accessListener: {
              address: "127.0.0.1:8096",
              listening: false,
              from: "settings",
              problem: "Port 8096 is in use by another program.",
            },
          },
          section: "access",
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Saved the settings." }))
      s.expect(Locator.text("Port 8096 is in use by another program.")).toExist()
    }),
  )

  it.effect("Set up with Cloudflare connects lasso's own application, once changes are saved", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerPanel, {})
      s.resolve(LoadServerSettings, ServerPanelMessage.Loaded({ loaded }))
      const connect = HtmlLocator.role("button", { name: "Set up with Cloudflare" })
      // Unsaved changes first: it works from what is saved.
      s.type(HtmlLocator.role("textbox", { name: "Admins" }), "you@example.com")
      s.expect(connect).toHaveAttribute("disabled", "")
      s.type(HtmlLocator.role("textbox", { name: "Admins" }), "me@example.com")
      s.click(connect).expectExact(ConnectAccess)
      s.resolve(
        ConnectAccess,
        ServerPanelMessage.FailedSave({
          reason: "lasso has no public hostname: set the Public host name first",
          section: "access",
        }),
      )
      s.expect(
        Locator.text("lasso has no public hostname: set the Public host name first"),
      ).toExist()
      s.click(connect).expectExact(ConnectAccess)
      s.resolve(
        ConnectAccess,
        ServerPanelMessage.SucceededConnect({
          loaded: {
            ...loaded,
            accessListener: {
              address: "127.0.0.1:8096",
              listening: true,
              from: "settings",
              problem: null,
            },
          },
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Connected lasso's Access application." }))
      s.expect(
        Locator.text(
          "Listening for Cloudflare Access on 127.0.0.1:8096: point your tunnel's public hostname at http://127.0.0.1:8096.",
        ),
      ).toExist()
    }),
  )
})
