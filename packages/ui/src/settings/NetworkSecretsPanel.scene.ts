import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AddNetworkSecret,
  LoadNetworkSecrets,
  NetworkSecretsPanel,
  NetworkSecretsPanelMessage as M,
  RemoveNetworkSecret,
} from "./NetworkSecretsPanel.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const button = (name: string) => HtmlLocator.role("button", { name })
const rule = {
  id: "ab12cd34",
  host: "api.example.com",
  header: "Authorization",
  template: "Bearer {secret}",
  secretSet: true,
}
const none = { rules: [], tap: { up: true, hosts: [] } }
const one = { rules: [rule], tap: { up: true, hosts: ["api.example.com"] } }

describe("Settings › Secrets › Network secrets", () => {
  it.effect("adds a rule with its secret, which the list shows only as saved", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NetworkSecretsPanel, {})
      s.resolve(LoadNetworkSecrets, M.Loaded({ loaded: none }))
      s.expect(Locator.text("No network secrets yet.")).toExist()
      s.type(field("Host"), " api.example.com ")
      s.type(HtmlLocator.label("Secret"), "op://vault/example/key")
      s.click(button("Add")).expectExact(AddNetworkSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        host: "api.example.com",
        header: "Authorization",
        template: "Bearer {secret}",
        secret: "op://vault/example/key",
      })
      s.resolve(AddNetworkSecret, M.SucceededAdd({ loaded: one, host: "api.example.com" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved the network secret for api.example.com." }),
      )
      s.expect(Locator.text("In use")).toExist()
      s.expect(HtmlLocator.label("Secret")).toHaveAttribute("type", "password")
    }),
  )

  it.effect("removes a rule once asked twice, and says why a change was refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NetworkSecretsPanel, {})
      s.resolve(LoadNetworkSecrets, M.Loaded({ loaded: one }))
      s.click(button("Remove api.example.com's Authorization"))
      s.click(button("Remove")).expectExact(RemoveNetworkSecret)
      s.resolve(
        RemoveNetworkSecret,
        M.Failed({ reason: "the network secrets change only from this machine" }),
      )
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "the network secrets change only from this machine",
      )
    }),
  )
})
