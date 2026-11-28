import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { epoch } from "../domain/chat.fixtures.ts"
import {
  BotSettings,
  BotSettingsEvents,
  BotSettingsMessage,
  draftOf,
  LoadBotBrowsers,
  PicturePicker,
  RemovePicture,
  RemoveBot,
  SaveSettings,
  specWith,
} from "./Settings.ts"

const eba = {
  name: "eba",
  folder: "/home/you/bots/eba",
  machine: null,
  model: null,
  profile: null,
  channel: "lasso-chat",
  channels: [],
  args: ["--effort", "high", "--verbose"],
  ownMcpOnly: true,
  autostart: true,
  held: false,
  terminal: "t5",
  status: null,
}

const props = {
  bot: eba,
  tab: "general" as const,
  state: "running" as const,
  where: "devbox",
  reach: null,
  profiles: ["cyber"],
  now: epoch,
  chat: "present" as const,
  connected: true,
  pictureRev: 0,
}

const tab = (name: string) => HtmlLocator.role("tab", { name })
const button = (name: string) => HtmlLocator.role("button", { name })

const opened = (from = props) =>
  Effect.map(HtmlScene.make(BotSettings, from), (s) =>
    s
      .resolve(LoadBotBrowsers, BotSettingsMessage.SucceededBrowsers({ names: ["laptop"] }))
      .expectMount(PicturePicker({ name: "eba" })),
  )

describe("a bot's settings", () => {
  it.effect("has today's head and tabs, in today's order, General first", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(HtmlLocator.role("heading", { name: "eba settings" })).toExist()
      s.expect(HtmlLocator.role("tablist", { name: "eba settings" })).toHaveText(
        /General.*Connections.*Jobs.*People.*Skills.*Environment.*Launch/s,
      )
      s.expect(tab("General")).toHaveAttribute("aria-selected", "true")
      s.expect(HtmlLocator.role("link", { name: "Back to the conversation" })).toHaveAttribute(
        "href",
        "/bot/eba/threads",
      )
    }),
  )

  it.effect(
    "General's effort and permission mode ride claude's arguments; Save sends the draft",
    () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.expect(button("Save")).toBeDisabled()
        s.change(HtmlLocator.role("combobox", { name: "Permission mode" }), "plan")
        s.type(HtmlLocator.role("textbox", { name: "Model" }), "claude-opus-5-5")
        s.click(button("Save")).expectExact(SaveSettings)
        const { spec, restart } = s.pending[0]!.command.args as {
          spec: { args: Array<string>; model: string }
          restart: boolean
        }
        assert.strictEqual(restart, false)
        assert.strictEqual(spec.model, "claude-opus-5-5")
        assert.deepStrictEqual(spec.args, [
          "--effort",
          "high",
          "--permission-mode",
          "plan",
          "--verbose",
        ])
        s.resolve(
          SaveSettings,
          BotSettingsMessage.CompletedSave({ restart: false, reason: null }),
        ).emitted(BotSettingsEvents.ChangedBot(), BotSettingsEvents.Noticed({ text: "eba saved" }))
        s.expect(button("Save")).toBeDisabled()
      }),
  )

  it.effect("Save & restart restarts it; Delete bot… asks once", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "low")
      s.click(button("Save & restart")).expectExact(SaveSettings)
      assert.strictEqual((s.pending[0]!.command.args as { restart: boolean }).restart, true)
      s.resolve(
        SaveSettings,
        BotSettingsMessage.CompletedSave({ restart: true, reason: null }),
      ).emitted(
        BotSettingsEvents.ChangedBot(),
        BotSettingsEvents.Noticed({ text: "eba saved and restarting" }),
      )
      s.click(button("Delete bot…")).expectNone()
      s.click(button("Delete")).expectExact(RemoveBot)
      s.resolve(RemoveBot, BotSettingsMessage.CompletedDelete({ reason: "refused for the test" }))
      s.expect(HtmlLocator.role("alert")).toHaveText("refused for the test")
    }),
  )

  it.effect("the draft reads effort and permission mode out of its arguments, and back", () =>
    Effect.sync(() => {
      const draft = draftOf({
        ...eba,
        args: ["--permission-mode=acceptEdits", "--effort", "max", "--x"],
      })
      assert.strictEqual(draft.effort, "max")
      assert.strictEqual(draft.permissionMode, "acceptEdits")
      assert.strictEqual(draft.args, "--x")
      assert.deepStrictEqual(specWith(eba, draft).args, [
        "--effort",
        "max",
        "--permission-mode",
        "acceptEdits",
        "--x",
      ])
    }),
  )

  it.effect(
    "General's picture: a chosen file is set, the ✕ removes it, and the shell hears both",
    () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.mounted(PicturePicker, null).emitted(
          BotSettingsEvents.ChangedPicture(),
          BotSettingsEvents.Noticed({ text: "eba's picture is set" }),
        )
        s.mounted(PicturePicker, "the image must be a PNG, JPEG, WebP or GIF")
        s.expect(HtmlLocator.role("alert")).toHaveText("the image must be a PNG, JPEG, WebP or GIF")
        s.click(button("Remove the picture")).expectExact(RemovePicture)
        s.resolve(RemovePicture, BotSettingsMessage.RemovedPicture({ reason: null })).emitted(
          BotSettingsEvents.ChangedPicture(),
          BotSettingsEvents.Noticed({ text: "eba's picture is removed" }),
        )
      }),
  )
})
