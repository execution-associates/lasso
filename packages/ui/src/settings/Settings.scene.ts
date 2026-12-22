import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { findSettings, settingsRows, settingsSections } from "./rows.ts"
import {
  MarkSetting,
  SettingsFind,
  SettingsFindEvents,
  SettingsFindMessage,
} from "./SettingsFind.ts"
import {
  ConnectionPages,
  ConnectionPagesMessage,
  CountWaiting,
  ReadConnections,
  SettingsNav,
  SettingsNavMessage,
} from "./SettingsNav.ts"

const link = (name: string | RegExp) => HtmlLocator.role("link", { name })

describe("Settings › the sections", () => {
  it.effect("six in order, the open one from the route, a dot where something needs you", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsNav, { section: "agents" })
      s.expect(HtmlLocator.role("navigation", { name: "Settings sections" })).toHaveText(
        "AppearanceAgentsModelsNotificationsConnectionsServer",
      )
      s.expect(link("Agents")).toHaveAttribute("aria-current", "page")
      s.expect(link("Agents")).toHaveAttribute("href", "/settings/agents")
      s.expect(link("Models")).toHaveAttribute("aria-current", false)
      s.expect(HtmlLocator.label("Needs you")).toBeAbsent()
      s.resolve(CountWaiting, SettingsNavMessage.Counted({ waiting: 1 }))
      s.expect(link(/^Connections/)).toHaveText("Connections")
      s.expect(HtmlLocator.label("Needs you")).toExist()
    }),
  )

  it.effect("the gateway and Secrets lead to pages of their own, and say what waits", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConnectionPages, {})
      s.resolve(
        ReadConnections,
        ConnectionPagesMessage.Read({ servers: { total: 31, waiting: 1 }, secrets: 1 }),
      )
      s.expect(link(/^MCP gateway/)).toHaveText("MCP gateway31 servers, 1 needs attention")
      s.expect(link(/^MCP gateway/)).toHaveAttribute("href", "/settings/connections/gateway")
      s.expect(link(/^Secrets/)).toHaveText("Secrets1 secret")
    }),
  )
})

describe("Settings › the search", () => {
  it("every row is in a section, once", () => {
    const ids = settingsRows.map((one) => `${one.section}/${one.id}`)
    assert.strictEqual(new Set(ids).size, ids.length)
    for (const { id } of settingsSections)
      assert.isTrue(settingsRows.some((one) => one.section === id))
  })

  it("finds rows by section and title, fields by their labels, in any order of words", () => {
    const names = (query: string) =>
      findSettings(query).map(
        ({ row, field }) => `${row.section}/${row.id}${field ? `: ${field}` : ""}`,
      )
    assert.deepStrictEqual(names("team access"), ["server/advanced: Access team"])
    assert.deepStrictEqual(names("liquid"), ["appearance/background: Liquid glass"])
    assert.strictEqual(names("naming")[0], "agents/naming")
    assert.deepStrictEqual(names("  "), [])
  })

  it.effect("the arrows and Enter go to a field's row, and mark the field", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsFind, {})
      const box = HtmlLocator.role("combobox", { name: "Find a setting" })
      s.type(box, "apns key")
      s.expect(HtmlLocator.role("option")).toHaveCount(2)
      s.keydown(box, "ArrowDown")
      s.keydown(box, "Enter")
        .expectExact(MarkSetting)
        .emitted(SettingsFindEvents.Went({ section: "notifications", row: "advanced" }))
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        path: "notifications/advanced",
        field: "APNs key id",
      })
      s.resolve(MarkSetting, SettingsFindMessage.Marked())
      s.expect(box).toHaveValue("")
      s.type(box, "zzz")
      s.expect(HtmlLocator.role("status")).toHaveText(/Nothing found/)
    }),
  )
})
