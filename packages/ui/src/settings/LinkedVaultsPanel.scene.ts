import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  LinkedVaultsPanel,
  LinkedVaultsPanelMessage as M,
  LinkVault,
  LoadSecretLinks,
  UnlinkVault,
} from "./LinkedVaultsPanel.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const button = (name: string) => HtmlLocator.role("button", { name })
const providers = [{ id: "1password", label: "1Password" }]
const titan = {
  id: "l1",
  provider: "1password",
  providerLabel: "1Password",
  vault: "v-titan",
  vaultName: "titan",
  item: "i-global",
  itemTitle: "titan/global",
  mode: "keys" as const,
  syncedAt: "2026-12-20T10:00:00.000Z",
  items: 1,
  served: 544,
}

describe("Settings › Connections › Linked vaults", () => {
  it.effect("links one item of a vault as keys, and lists what it serves", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LinkedVaultsPanel, {})
      s.resolve(LoadSecretLinks, M.Loaded({ loaded: { providers, links: [] } }))
      s.expect(Locator.text("No vault linked.")).toExist()
      s.expect(button("Link")).toHaveAttribute("disabled", "")
      s.type(field("Vault"), " titan ")
      s.type(field("Item"), "titan/global")
      s.click(button("Link")).expectExact(LinkVault)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        provider: "1password",
        vault: "titan",
        item: "titan/global",
        mode: "keys",
        prefix: "",
      })
      s.resolve(
        LinkVault,
        M.SucceededLink({ loaded: { providers, links: [titan] }, vault: "titan" }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Linked titan." }))
      s.expect(Locator.text("1Password titan › titan/global")).toExist()
      s.expect(Locator.text("544 secrets")).toExist()
    }),
  )

  it.effect("unlinks once asked twice, and shows why a sync failed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LinkedVaultsPanel, {})
      const failing = { ...titan, problem: "1Password could not list titan" }
      s.resolve(LoadSecretLinks, M.Loaded({ loaded: { providers, links: [failing] } }))
      s.expect(Locator.text("1Password could not list titan")).toExist()
      s.click(button("Unlink titan › titan/global"))
      s.click(button("Unlink")).expectExact(UnlinkVault)
      assert.deepStrictEqual(s.pending[0]?.command.args, { id: "l1" })
      s.resolve(UnlinkVault, M.SucceededUnlink({ loaded: { providers, links: [] } })).emitted(
        SettingsSectionEvents.Noticed({ text: "Unlinked." }),
      )
    }),
  )
})
