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
      name: "THRONE_ACCESS_EMAILS",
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
      name: "THRONE_PUBLIC_HOSTNAME",
      section: "access" as const,
      label: "Public host name",
      hint: "The name throne is reached at.",
      kind: "text" as const,
      localOnly: true,
      live: true,
      value: "",
      set: false,
    },
    {
      name: "THRONE_CLOUDFLARE_API_TOKEN",
      section: "access" as const,
      label: "Cloudflare API token",
      hint: "An account token.",
      kind: "secret" as const,
      localOnly: true,
      live: true,
      set: true,
    },
    {
      name: "THRONE_ASK_PUSH",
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
      name: "THRONE_PAGE_PUSH",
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
      name: "THRONE_PAGE_QUIET_SECONDS",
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
    { name: "THRONE_PORT", value: "8290" },
    { name: "THRONE_LISTEN_ACCESS", value: "127.0.0.1:8096" },
    { name: "THRONE_LISTEN_BOTS", value: "" },
  ],
}

describe("Settings › Server", () => {
  it.effect("saves a part's changes, a secret only when one is typed, through its own door", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerPanel, { parts: ["cloudflare"] })
      s.resolve(LoadServerSettings, ServerPanelMessage.Loaded({ loaded }))
      // The secret's field is empty, masked, and says one is saved: nothing to save yet.
      const token = HtmlLocator.label("Cloudflare API token")
      s.expect(token).toHaveAttribute("type", "password")
      s.expect(token).toHaveAttribute("placeholder", "Saved · type a new one to replace it")
      s.expect(HtmlLocator.role("button", { name: "Save" })).toHaveAttribute("disabled", "")
      s.type(token, "op://vault/cloudflare/token")
      s.click(HtmlLocator.role("button", { name: "Save" })).expectExact(SaveServerSettings)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        part: "cloudflare",
        access: true,
        settings: { THRONE_CLOUDFLARE_API_TOKEN: "op://vault/cloudflare/token" },
      })
      // Through Access the save is refused, and the panel says why.
      s.resolve(
        SaveServerSettings,
        ServerPanelMessage.FailedSave({
          reason: "the Access settings change only from this machine",
          part: "cloudflare",
        }),
      )
      s.expect(Locator.text("the Access settings change only from this machine")).toExist()
    }),
  )

  it.effect(
    "a switch saves 0 or 1, says when it applies, and the process's own are read-only",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ServerPanel, { parts: ["typing", "process"] })
        s.resolve(LoadServerSettings, ServerPanelMessage.Loaded({ loaded }))
        s.expect(Locator.text("Off: agents pull them. Applies when throne restarts.")).toExist()
        // Typed and not saved yet: a switch beside it leaves it alone.
        const quiet = HtmlLocator.role("textbox", { name: "Page event quiet time (seconds)" })
        s.type(quiet, "30")
        const answers = HtmlLocator.role("switch", { name: /Type answers into terminals/ })
        s.click(answers).expectExact(SaveServerSettings)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          part: "typing",
          access: false,
          settings: { THRONE_ASK_PUSH: "0" },
        })
        // Refused, it goes back; taken, it stays.
        s.resolve(
          SaveServerSettings,
          ServerPanelMessage.FailedSave({ reason: "not now", part: "typing" }),
        )
        s.expect(Locator.text("not now")).toExist()
        s.expect(answers).toBeChecked()
        s.click(answers).expectExact(SaveServerSettings)
        s.resolve(
          SaveServerSettings,
          ServerPanelMessage.SucceededSave({
            loaded: {
              ...loaded,
              settings: loaded.settings.map((one) =>
                one.name === "THRONE_ASK_PUSH" ? { ...one, value: "0", set: true } : one,
              ),
            },
            saved: ["THRONE_ASK_PUSH"],
          }),
        ).emitted(SettingsSectionEvents.Noticed({ text: "Saved the settings." }))
        s.expect(answers).toBeChecked(false)
        s.expect(quiet).toHaveValue("30")
        s.click(HtmlLocator.role("button", { name: "Save" })).expectExact(SaveServerSettings)
        assert.deepStrictEqual(s.pending[0]?.command.args, {
          part: "typing",
          access: false,
          settings: { THRONE_PAGE_QUIET_SECONDS: "30" },
        })
        s.resolve(
          SaveServerSettings,
          ServerPanelMessage.SucceededSave({ loaded, saved: ["THRONE_PAGE_QUIET_SECONDS"] }),
        ).emitted(SettingsSectionEvents.Noticed({ text: "Saved the settings." }))
        s.expect(Locator.text("127.0.0.1:8096")).toExist()
        s.expect(Locator.text("not set")).toExist()
      }),
  )

  it.effect("Remote access says on its row where its listener stands", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerPanel, {
        open: "admins",
        parts: ["remote", "admins"],
      })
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
      const remote = HtmlLocator.role("link", { name: /^Remote access/ })
      s.expect(remote).toHaveText(/On/)
      s.expect(remote).toHaveAttribute("href", "/settings/server/remote")
      s.expect(remote).toHaveAttribute("aria-expanded", "false")
      // The open row closes back to its section.
      const admins = HtmlLocator.role("link", { name: /^Admins/ })
      s.expect(admins).toHaveText(/1 person/)
      s.expect(admins).toHaveAttribute("href", "/settings/server")
      s.type(HtmlLocator.role("textbox", { name: "Admins" }), "you@example.com")
      s.click(HtmlLocator.role("button", { name: "Save" })).expectExact(SaveServerSettings)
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
          saved: ["THRONE_ACCESS_EMAILS"],
        }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Saved the settings." }))
      s.expect(remote).toHaveText(/Port 8096 is in use by another program\./)
    }),
  )

  it.effect("through Cloudflare, who reaches throne is locked and says so; the rest is not", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerPanel, { parts: ["admins", "typing"] })
      s.resolve(
        LoadServerSettings,
        ServerPanelMessage.Loaded({ loaded: { ...loaded, local: false } }),
      )
      s.expect(HtmlLocator.role("region", { name: "Admins" })).toHaveText(/Locked here/)
      s.expect(HtmlLocator.role("textbox", { name: "Admins" })).toHaveAttribute("disabled", "")
      s.expect(
        HtmlLocator.role("textbox", { name: "Page event quiet time (seconds)" }),
      ).toBeDisabled(false)
      s.expect(HtmlLocator.role("button", { name: "Save" })).toHaveCount(1)
    }),
  )

  it.effect(
    "Set up with Cloudflare connects throne's own application, once changes are saved",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ServerPanel, { parts: ["remote", "admins"] })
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
            reason: "throne has no public hostname: set the Public host name first",
            part: "remote",
          }),
        )
        s.expect(
          Locator.text("throne has no public hostname: set the Public host name first"),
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
        ).emitted(SettingsSectionEvents.Noticed({ text: "Connected throne's Access application." }))
        s.expect(
          Locator.text(
            "Listening for Cloudflare Access on 127.0.0.1:8096: point your tunnel's public hostname at http://127.0.0.1:8096.",
          ),
        ).toExist()
      }),
  )
})
