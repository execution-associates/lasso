import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { BotForm, BotFormEvents, BotFormMessage, SaveBot } from "./BotForm.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const create = HtmlLocator.role("button", { name: "Create bot" })

describe("BotForm", () => {
  it.effect("a bad name is refused before anything is sent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotForm, { initial: null })
      s.type(field("Name"), "My Bot").type(field("Folder"), "/home/me/bots/x").click(create)
      s.expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/A name is 1 to 31 of a-z, 0-9 and -/)
        .expect(field("Name"))
        .toHaveAttribute("aria-invalid", "true")
      // Typing in the field takes the complaint away, and a good name goes out.
      s.type(field("Name"), "my-bot")
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
        .click(create)
        .expectExact(SaveBot)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        spec: {
          name: "my-bot",
          folder: "/home/me/bots/x",
          machine: null,
          model: null,
          channel: null,
          args: [],
          shellSandbox: false,
          shellHosts: [],
          autostart: true,
          sandbox: false,
          forwards: [],
          env: {},
        },
      })
      s.resolve(SaveBot, BotFormMessage.SucceededSaveBot({ name: "my-bot" })).emitted(
        BotFormEvents.Saved({ name: "my-bot" }),
      )
    }),
  )

  it.effect("forwards show only for a sandbox, and env rows say they hold references", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotForm, { initial: null })
      s.expect(field("Forwards"))
        .toBeAbsent()
        .expect(HtmlLocator.role("group", { name: "Environment" }))
        .toHaveText(/A value is a reference, never the secret itself/)
      s.fire(HtmlLocator.role("checkbox", { name: "Run in a sandbox" }), "change", {
        checked: true,
      })
        .expect(field("Forwards"))
        .toExist()
      s.type(field("Name"), "boxed")
        .type(field("Folder"), "/b")
        .type(field("Forwards"), "8390 8391")
        .click("Add a variable")
        .type(field("Variable 1"), "TOKEN")
        .type(field("Reference 1"), "op://vault/item/field")
        .click(create)
        .expectExact(SaveBot)
      assert.deepStrictEqual(
        (s.pending[0]!.command.args as { spec: Record<string, unknown> }).spec,
        {
          name: "boxed",
          folder: "/b",
          machine: null,
          model: null,
          channel: null,
          args: [],
          shellSandbox: false,
          shellHosts: [],
          autostart: true,
          sandbox: true,
          forwards: [8390, 8391],
          env: { TOKEN: "op://vault/item/field" },
        },
      )
      s.resolve(SaveBot, BotFormMessage.FailedSaveBot({ reason: "the folder is not there" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("the folder is not there")
    }),
  )

  it.effect("an existing bot keeps its name and its machine", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BotForm, {
        initial: {
          name: "stub",
          folder: "/b",
          machine: "box",
          model: "opus",
          channel: null,
          args: ["--verbose"],
          shellSandbox: true,
          shellHosts: ["github.com"],
          autostart: false,
          sandbox: false,
          forwards: [],
          env: { A: "env:A" },
        },
      })
      s.expect(field("Name"))
        .toHaveAttribute("readonly")
        .expect(field("Variable 1"))
        .toHaveValue("A")
        .type(field("Model"), "sonnet")
        .click("Save")
        .expectExact(SaveBot)
      assert.deepStrictEqual(
        (s.pending[0]!.command.args as { spec: Record<string, unknown> }).spec,
        {
          name: "stub",
          folder: "/b",
          machine: "box",
          model: "sonnet",
          channel: null,
          args: ["--verbose"],
          shellSandbox: true,
          shellHosts: ["github.com"],
          autostart: false,
          sandbox: false,
          forwards: [],
          env: { A: "env:A" },
        },
      )
      s.resolve(SaveBot, BotFormMessage.FailedSaveBot({ reason: "no" }))
        .click("Cancel")
        .emitted(BotFormEvents.RequestedClose())
    }),
  )
})
