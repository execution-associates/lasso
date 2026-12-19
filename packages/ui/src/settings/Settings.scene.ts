import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { SettingsSection } from "../routes.ts"
import { SettingsTabs } from "./Settings.ts"

/** The strip as the shell draws it, with going somewhere kept as the open section. */
const Went = UiSchema.TaggedEnum({ Went: { section: SettingsSection } })
const Strip = Html.component({
  name: "SettingsStrip",
  props: Schema.Struct({ start: SettingsSection }),
  model: Schema.Struct({ section: SettingsSection }),
  message: Went,
  restore: false,
}).make({
  init: ($) => $.set({ section: $.props.start }),
  update: { Went: ($, { section }) => $.evolve({ section }) },
  view: (h, model) => SettingsTabs(h, model.section, (section) => Went.Went({ section })),
})

const tab = (name: string) => HtmlLocator.role("tab", { name })

describe("Settings › the tab strip", () => {
  it.effect("ten tabs in order, the open one from the route, each linking its own route", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Strip, { start: "agents" })
      s.expect(HtmlLocator.role("tablist", { name: "Settings sections" })).toHaveText(
        "AppearanceModelsAgentsMachinesBrowsersMCP gatewayNotificationsCalendarCloudflareSecretsServer",
      )
      s.expect(tab("Agents"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tab("Agents"))
        .toHaveAttribute("href", "/settings/agents")
        .expect(tab("MCP gateway"))
        .toHaveAttribute("href", "/settings/gateway")
        .expect(tab("Models"))
        .toHaveAttribute("aria-selected", "false")
        .expect(tab("Models"))
        .toHaveAttribute("tabindex", "-1")
    }),
  )

  it.effect("the arrow keys, Home and End walk the tabs, wrapping at either end", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Strip, { start: "appearance" })
      s.keydown(tab("Appearance"), "ArrowRight")
      s.expect(tab("Models")).toHaveAttribute("aria-selected", "true")
      s.keydown(tab("Models"), "End")
      s.expect(tab("Server")).toHaveAttribute("aria-selected", "true")
      s.keydown(tab("Server"), "ArrowRight")
      s.expect(tab("Appearance")).toHaveAttribute("aria-selected", "true")
      s.keydown(tab("Appearance"), "ArrowLeft")
      s.expect(tab("Server")).toHaveAttribute("aria-selected", "true")
      s.keydown(tab("Server"), "Home")
      s.expect(tab("Appearance")).toHaveAttribute("aria-selected", "true")
    }),
  )

  it.effect("Alerts, Notifications' old name, opens on the Notifications tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Strip, { start: "alerts" })
      s.expect(tab("Notifications"))
        .toHaveAttribute("aria-selected", "true")
        .expect(tab("Notifications"))
        .toHaveAttribute("href", "/settings/notifications")
    }),
  )

  it.effect("a click goes to that section", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Strip, { start: "models" })
      s.click(tab("Browsers"))
      s.expect(tab("Browsers")).toHaveAttribute("aria-selected", "true")
    }),
  )
})
