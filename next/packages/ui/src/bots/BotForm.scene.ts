import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { Machine } from "@lasso/protocol"
import type { BotSpec } from "../domain/bots.ts"
import {
  BotForm,
  BotFormEvents,
  BotFormMessage,
  ListMachines,
  ListProfiles,
  SaveBot,
} from "./BotForm.ts"

const field = (name: string) => HtmlLocator.role("textbox", { name })
const create = HtmlLocator.role("button", { name: "Create bot" })
const machinePicker = HtmlLocator.role("combobox", { name: "Machine" })
const profilePicker = HtmlLocator.role("combobox", { name: "Model profile" })
const checkbox = (name: string) => HtmlLocator.role("checkbox", { name })

const machine = (name: string, fields: Partial<Machine> = {}): Machine => ({
  name,
  state: "connected",
  target: name,
  via: false,
  temporary: false,
  ...fields,
})

/** The form once the machines have answered: one ssh machine, and another bot's sandbox. */
const form = (initial: BotSpec | null = null) =>
  Effect.map(HtmlScene.make(BotForm, { initial }), (s) =>
    s
      .resolve(
        ListMachines,
        BotFormMessage.SucceededListMachines({
          machines: [machine("citadel"), machine("lasso-bot-other", { via: true })],
        }),
      )
      .resolve(
        ListProfiles,
        BotFormMessage.SucceededListProfiles({ names: ["day", "cheap"], active: "day" }),
      ),
  )

describe("BotForm", () => {
  it.effect("a bad name is refused before anything is sent", () =>
    Effect.gen(function* () {
      const s = yield* form()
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
          profile: null,
          channel: null,
          args: [],
          ownMcpOnly: true,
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
      const s = yield* form()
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
          profile: null,
          channel: null,
          args: [],
          ownMcpOnly: true,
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

  it.effect("the machine is picked from the ones herdr-core reaches, unless it is sandboxed", () =>
    Effect.gen(function* () {
      const s = yield* form()
      s.expect(machinePicker)
        .toHaveValue("")
        .expect(machinePicker)
        .toHaveText(/This machine.*citadel/s)
        .expect(HtmlLocator.role("option", { name: /lasso-bot-other/ }))
        .toBeAbsent()
      s.type(field("Name"), "far").type(field("Folder"), "/b").change(machinePicker, "citadel")
      s.expect(machinePicker).toHaveValue("citadel").click(create).expectExact(SaveBot)
      assert.strictEqual((s.pending[0]!.command.args as { spec: BotSpec }).spec.machine, "citadel")
      s.resolve(SaveBot, BotFormMessage.FailedSaveBot({ reason: "no" }))
      // A sandbox names its own machine, so the picker is out of reach and the choice is not sent.
      s.fire(checkbox("Run in a sandbox"), "change", { checked: true })
        .expect(machinePicker)
        .toBeDisabled()
        .click(create)
      const sandboxed = (s.pending[0]!.command.args as { spec: BotSpec }).spec
      assert.strictEqual(sandboxed.machine, null)
      assert.strictEqual(sandboxed.sandbox, true)
      s.resolve(SaveBot, BotFormMessage.FailedSaveBot({ reason: "no" }))
    }),
  )

  it.effect("the shell sandbox says what it covers, and its hosts go with the bot", () =>
    Effect.gen(function* () {
      const s = yield* form()
      s.expect(field("Hosts its shell may reach"))
        .toBeAbsent()
        .expect(HtmlLocator.role("form"))
        .toHaveText(/It wraps shell commands only; file tools and MCP servers are outside it\./)
      s.fire(checkbox("Sandbox its shell commands"), "change", { checked: true })
        .fire(checkbox("Only its own MCP servers"), "change", { checked: false })
        .type(field("Name"), "careful")
        .type(field("Folder"), "/b")
        .type(field("Hosts its shell may reach"), "github.com, *.npmjs.org")
        .click(create)
      const spec = (s.pending[0]!.command.args as { spec: BotSpec }).spec
      assert.strictEqual(spec.shellSandbox, true)
      assert.deepStrictEqual(spec.shellHosts, ["github.com", "*.npmjs.org"])
      assert.strictEqual(spec.ownMcpOnly, false)
      s.resolve(SaveBot, BotFormMessage.FailedSaveBot({ reason: "no" }))
    }),
  )

  it.effect("an existing bot keeps its name and its machine", () =>
    Effect.gen(function* () {
      const s = yield* form({
        name: "stub",
        folder: "/b",
        machine: "box",
        model: "opus",
        profile: "night",
        channel: null,
        args: ["--verbose"],
        ownMcpOnly: true,
        shellSandbox: true,
        shellHosts: ["github.com"],
        autostart: false,
        sandbox: false,
        forwards: [],
        env: { A: "env:A" },
      })
      s.expect(field("Name"))
        .toHaveAttribute("readonly")
        .expect(field("Variable 1"))
        .toHaveValue("A")
        .type(field("Model"), "sonnet")
        // Its own profile is offered even though the settings no longer hold it.
        .expect(profilePicker)
        .toHaveValue("night")
        .expect(profilePicker)
        .toHaveText(
          /Active profile \(day now\).*No fallbacks.*day.*cheap.*night \(not in the settings\)/s,
        )
        .change(profilePicker, "cheap")
        .click("Save")
        .expectExact(SaveBot)
      assert.deepStrictEqual(
        (s.pending[0]!.command.args as { spec: Record<string, unknown> }).spec,
        {
          name: "stub",
          folder: "/b",
          machine: "box",
          model: "sonnet",
          profile: "cheap",
          channel: null,
          args: ["--verbose"],
          ownMcpOnly: true,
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
