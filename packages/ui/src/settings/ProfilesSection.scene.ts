import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { ModelPicker, ModelPickerEvents } from "../ui/ModelPicker.ts"
import { SettingsSectionEvents } from "./events.ts"
import {
  bodyOf,
  DeleteProfile,
  ListProfiles,
  ProfilesSection,
  ProfilesSectionMessage,
  SaveProfile,
} from "./ProfilesSection.ts"

const cyber = {
  name: "cyber",
  baseUrl: "throne",
  model: "refuseless/deepseek-v4.1-flash-abliterated",
  opus: "refuseless/glm-5.3-abliterated",
  sonnet: "",
  haiku: "",
  subagent: "",
  authToken: "",
  env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000" },
}

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })

describe("Settings › Agents › Profiles", () => {
  it.effect("says what a profile is, and lists each with where it goes and its main model", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProfilesSection, { providers: [] })
      s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [cyber] }))
        .expect(HtmlLocator.role("table", { name: "Profiles" }))
        .toHaveText(/cyber.*throne's gateway.*refuseless\/deepseek-v4\.1-flash-abliterated/s)
    }),
  )

  it.effect("on the gateway a profile needs its main model; a saved one sends its variables", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProfilesSection, { providers: [] })
      s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [] }))
      s.click(button("Add a profile")).type(field("Name"), "night")
      s.click(button("Add profile")).expectNone()
      s.expect(HtmlLocator.role("alert")).toHaveText(/needs its main model/)
      s.childEmit(
        ModelPicker,
        "model",
        ModelPickerEvents.Chose({ value: "refuseless/glm-5.3-abliterated" }),
      )
      s.childEmit(ModelPicker, "opus", ModelPickerEvents.Chose({ value: "codex/gpt-6.3-astra" }))
      s.type(HtmlLocator.label("Auth token"), "test-token")
      s.click(button("Add a variable"))
      s.type(field("Variable 1 name"), "FOO").type(field("Variable 1 value"), "bar")
      s.click(button("Add profile")).expectExact(SaveProfile)
      const { draft } = s.pending[0]!.command.args as { draft: Parameters<typeof bodyOf>[0] }
      assert.deepStrictEqual(bodyOf(draft), {
        baseUrl: "throne",
        model: "refuseless/glm-5.3-abliterated",
        opus: "codex/gpt-6.3-astra",
        sonnet: "",
        haiku: "",
        subagent: "",
        authTokenValue: "test-token",
        env: { FOO: "bar" },
      })
      s.resolve(SaveProfile, ProfilesSectionMessage.SucceededSave({ name: "night" })).emitted(
        SettingsSectionEvents.Changed({ what: "models" }),
        SettingsSectionEvents.Noticed({ text: "Saved night" }),
      )
      s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [] }))
    }),
  )

  for (const action of ["keep", "remove", "replace"] as const) {
    it.effect(`a saved token stays masked on edit: ${action}`, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProfilesSection, { providers: [] })
        s.resolve(
          ListProfiles,
          ProfilesSectionMessage.SucceededList({ profiles: [{ ...cyber, authTokenSet: true }] }),
        )
        s.click(button("Edit cyber"))
        s.expect(Locator.text("Token saved")).toExist()
        const token = HtmlLocator.label("Auth token")
        s.expect(token).toHaveAttribute("type", "password")
        if (action === "remove") s.click(button("Remove token"))
        if (action === "replace") s.type(token, "op://vault/item/field")
        s.click(button("Save")).expectExact(SaveProfile)
        const { draft } = s.pending[0]!.command.args as { draft: Parameters<typeof bodyOf>[0] }
        const body = bodyOf(draft)
        assert.isFalse("authTokenValue" in body)
        if (action === "keep") assert.isFalse("authToken" in body)
        else assert.strictEqual(body.authToken, action === "remove" ? "" : "op://vault/item/field")
        s.resolve(SaveProfile, ProfilesSectionMessage.SucceededSave({ name: "cyber" })).emitted(
          SettingsSectionEvents.Changed({ what: "models" }),
          SettingsSectionEvents.Noticed({ text: "Saved cyber" }),
        )
        s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [] }))
      }),
    )
  }

  it.effect("removing one asks once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProfilesSection, { providers: [] })
      s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [cyber] }))
      s.click(button("Remove cyber")).expectNone()
      s.click(button("Remove")).expectExact(DeleteProfile)
      s.resolve(DeleteProfile, ProfilesSectionMessage.SucceededDelete({ name: "cyber" })).emitted(
        SettingsSectionEvents.Changed({ what: "models" }),
        SettingsSectionEvents.Noticed({ text: "Removed cyber" }),
      )
      s.resolve(ListProfiles, ProfilesSectionMessage.SucceededList({ profiles: [] }))
    }),
  )
})
