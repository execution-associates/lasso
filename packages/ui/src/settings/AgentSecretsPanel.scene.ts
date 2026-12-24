import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AgentSecretsPanel,
  AgentSecretsPanelMessage as M,
  LoadAgentSecrets,
  RemoveAgentSecret,
  SaveAgentSecret,
} from "./AgentSecretsPanel.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const button = (name: string) => HtmlLocator.role("button", { name })
const runpod = {
  name: "RUNPOD_API_KEY",
  note: "RunPod jobs",
  updatedAt: "2026-12-18T00:00:00.000Z",
  readAt: "2026-12-18T00:10:00.000Z",
  served: 3,
}
const fal = {
  name: "FAL_KEY",
  onePassword: "op://Agents/fal/credential",
  updatedAt: "2026-12-18T00:00:00.000Z",
  served: 0,
}
const none = { secrets: [] }
const one = { secrets: [runpod] }

describe("Settings › Connections › Secrets", () => {
  it.effect("adds a secret kept in throne, which the list never shows the value of", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentSecretsPanel, {})
      s.resolve(LoadAgentSecrets, M.Loaded({ loaded: none }))
      s.expect(Locator.text("No secrets yet.")).toExist()
      s.type(field("Name"), " RUNPOD_API_KEY ")
      s.type(HtmlLocator.label("Value"), "rp-0123456789")
      s.type(field("Note"), "RunPod jobs")
      s.click(button("Add")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "RUNPOD_API_KEY",
        value: "rp-0123456789",
        note: "RunPod jobs",
        host: "",
        header: "",
        template: "",
        sent: false,
      })
      s.resolve(SaveAgentSecret, M.SucceededSave({ loaded: one, name: "RUNPOD_API_KEY" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved RUNPOD_API_KEY." }),
      )
      s.expect(Locator.text("Served 3 times")).toExist()
      s.expect(Locator.text("In Throne")).toExist()
      s.expect(HtmlLocator.label("Value")).toHaveAttribute("type", "password")
    }),
  )

  it.effect("sends a secret to a host as a header, and says so in the list", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentSecretsPanel, {})
      s.resolve(LoadAgentSecrets, M.Loaded({ loaded: none }))
      s.type(field("Name"), "STRIPE_API_KEY")
      s.type(HtmlLocator.label("Value"), "sk_live_0123456789")
      s.type(field("Send to host"), "api.stripe.com")
      // A host needs its header before it can be saved.
      s.expect(button("Add")).toHaveAttribute("disabled", "")
      s.type(field("Header"), "Authorization")
      s.type(field("Header value"), "Bearer {secret}")
      s.click(button("Add")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "STRIPE_API_KEY",
        value: "sk_live_0123456789",
        note: "",
        host: "api.stripe.com",
        header: "Authorization",
        template: "Bearer {secret}",
        sent: false,
      })
      const stripe = {
        name: "STRIPE_API_KEY",
        send: { host: "api.stripe.com", header: "Authorization", template: "Bearer {secret}" },
        usedBy: ["invoice-chase"],
        updatedAt: "2026-12-18T00:00:00.000Z",
        served: 0,
      }
      s.resolve(
        SaveAgentSecret,
        M.SucceededSave({ loaded: { secrets: [stripe] }, name: "STRIPE_API_KEY" }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Saved STRIPE_API_KEY." }))
      s.expect(Locator.text("Sent to api.stripe.com as Authorization")).toExist()
      s.expect(Locator.text("Used by 1 job: invoice-chase")).toExist()
      // Changing it with the host emptied stops sending it.
      s.click(button("Change STRIPE_API_KEY"))
      s.type(field("Send to host"), "")
      s.click(button("Save")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "STRIPE_API_KEY",
        value: "",
        note: "",
        host: "",
        header: "Authorization",
        template: "Bearer {secret}",
        sent: true,
      })
      s.resolve(
        SaveAgentSecret,
        M.SucceededSave({ loaded: { secrets: [] }, name: "STRIPE_API_KEY" }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Saved STRIPE_API_KEY." }))
    }),
  )

  it.effect("changes a note without sending a value, so the saved one stays", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentSecretsPanel, {})
      s.resolve(LoadAgentSecrets, M.Loaded({ loaded: one }))
      s.click(button("Change RUNPOD_API_KEY"))
      s.type(field("Note"), "RunPod GPU jobs")
      s.click(button("Save")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "RUNPOD_API_KEY",
        value: "",
        note: "RunPod GPU jobs",
        host: "",
        header: "",
        template: "",
        sent: false,
      })
      s.resolve(SaveAgentSecret, M.SucceededSave({ loaded: one, name: "RUNPOD_API_KEY" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved RUNPOD_API_KEY." }),
      )
      s.expect(button("Add")).toExist()
    }),
  )

  it.effect("takes an op:// reference in the same Value field and shows it as written", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentSecretsPanel, {})
      s.resolve(LoadAgentSecrets, M.Loaded({ loaded: none }))
      s.type(field("Name"), "FAL_KEY")
      s.type(HtmlLocator.label("Value"), "op://Agents/fal/credential")
      s.click(button("Add")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "FAL_KEY",
        value: "op://Agents/fal/credential",
        note: "",
        host: "",
        header: "",
        template: "",
        sent: false,
      })
      s.resolve(
        SaveAgentSecret,
        M.SucceededSave({ loaded: { secrets: [fal] }, name: "FAL_KEY" }),
      ).emitted(SettingsSectionEvents.Noticed({ text: "Saved FAL_KEY." }))
      s.expect(Locator.text("1Password op://Agents/fal/credential")).toExist()
      s.click(button("Change FAL_KEY"))
      s.type(HtmlLocator.label("Value"), "fal-typed")
      s.click(button("Save")).expectExact(SaveAgentSecret)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "FAL_KEY",
        value: "fal-typed",
        note: "",
        host: "",
        header: "",
        template: "",
        sent: false,
      })
      s.resolve(SaveAgentSecret, M.SucceededSave({ loaded: one, name: "FAL_KEY" })).emitted(
        SettingsSectionEvents.Noticed({ text: "Saved FAL_KEY." }),
      )
    }),
  )

  it.effect("removes a secret once asked twice, and says why a change was refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AgentSecretsPanel, {})
      s.resolve(LoadAgentSecrets, M.Loaded({ loaded: one }))
      s.click(button("Remove RUNPOD_API_KEY"))
      s.click(button("Remove")).expectExact(RemoveAgentSecret)
      s.resolve(
        RemoveAgentSecret,
        M.Failed({ reason: "the secrets for agents change only from this machine" }),
      )
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "the secrets for agents change only from this machine",
      )
    }),
  )
})
