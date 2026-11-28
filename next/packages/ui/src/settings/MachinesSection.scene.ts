import type { Machine } from "@lasso/protocol"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AddMachine,
  AddSandbox,
  ListMachines,
  MachinesSection,
  MachinesSectionMessage,
  RemoveMachine,
} from "./MachinesSection.ts"

const machine = (name: string, fields: Partial<Machine> = {}): Machine => ({
  name,
  state: "connected",
  target: name,
  via: false,
  temporary: false,
  ...fields,
})

const props = {
  core: "titan",
  runs: { titan: ["Rotate the tunnel"], "lasso-bot-stub": ["bot stub"] },
}

const button = (name: string) => HtmlLocator.role("button", { name })
const table = HtmlLocator.role("table", { name: "Machines" })
const listed = (machines: ReadonlyArray<Machine>) =>
  MachinesSectionMessage.SucceededListMachines({ machines })

describe("MachinesSection", () => {
  it.effect(
    "lists this machine first, then ssh machines and sandboxes with their state and what runs on them",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(MachinesSection, props)
        s.expect(Locator.text("Reading the machines…")).toExist()
        s.resolve(
          ListMachines,
          listed([
            machine("citadel"),
            machine("minime", { state: "ssh: connection refused", target: "stephan@minime" }),
            machine("lasso-bot-stub", { via: true, target: "isb exec -i lasso-bot-stub -- sh -c" }),
          ]),
        )
          .expect(table)
          .toHaveText(
            /titan.*This machine.*Rotate the tunnel.*citadel.*Connected.*ssh.*Nothing.*minime.*stephan@minime.*ssh: connection refused.*lasso-bot-stub.*isb sandbox.*bot stub/s,
          )
          .expect(button("Remove citadel"))
          .toExist()
          // This machine, and one that runs something, cannot be removed.
          .expect(button("Remove titan"))
          .toBeAbsent()
          .expect(button("Remove lasso-bot-stub"))
          .toBeAbsent()
      }),
  )

  it.effect("Remove asks once, inline, before it removes, and the shell hears of it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MachinesSection, props)
      s.resolve(ListMachines, listed([machine("citadel"), machine("minime")]))
      s.click(button("Remove citadel")).expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Remove citadel")).click(button("Remove")).expectExact(RemoveMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "citadel" })
      s.resolve(RemoveMachine, MachinesSectionMessage.SucceededRemoveMachine({ name: "citadel" }))
        .emitted(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: "Removed citadel" }),
        )
        .resolve(ListMachines, listed([machine("minime")]))
        .expect(button("Remove citadel"))
        .toBeAbsent()
    }),
  )

  it.effect("adds a machine by its ssh target, with a name only when one is given", () =>
    Effect.gen(function* () {
      const target = HtmlLocator.role("textbox", { name: "ssh target" })
      const name = HtmlLocator.role("textbox", { name: "Name" })
      const s = yield* HtmlScene.make(MachinesSection, props)
      s.resolve(ListMachines, listed([]))
      s.click(button("Add machine")).expectNone()
      s.type(target, " stephan@gigachad ").submit(target).expectExact(AddMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { target: "stephan@gigachad" })
      s.resolve(
        AddMachine,
        MachinesSectionMessage.FailedAddMachine({ reason: "ssh could not reach it" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("ssh could not reach it")
        .expect(target)
        .toHaveValue(" stephan@gigachad ")
      s.type(name, "giga").submit(target)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target: "stephan@gigachad",
        name: "giga",
      })
      s.resolve(AddMachine, MachinesSectionMessage.SucceededAddMachine({ name: "giga" }))
        .emitted(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: "Added giga" }),
        )
        .resolve(ListMachines, listed([machine("giga", { target: "stephan@gigachad" })]))
        .expect(target)
        .toHaveValue("")
        .expect(button("Remove giga"))
        .toExist()
    }),
  )

  it.effect("a sandbox is asked for by name, and says so when the server cannot make one yet", () =>
    Effect.gen(function* () {
      const sandbox = HtmlLocator.role("textbox", { name: "Add a sandbox" })
      const s = yield* HtmlScene.make(MachinesSection, props)
      s.resolve(ListMachines, listed([]))
      s.type(sandbox, "Bad Name").expect(button("Add sandbox")).toBeDisabled()
      s.type(sandbox, "lasso-scratch").submit(sandbox).expectExact(AddSandbox)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "lasso-scratch" })
      s.resolve(
        AddSandbox,
        MachinesSectionMessage.FailedAddSandbox({ reason: "not available yet", absent: true }),
      )
        .expect(HtmlLocator.role("status"))
        .toHaveText(/Not available yet/)
        .expect(button("Add sandbox"))
        .toBeDisabled()
    }),
  )
})
