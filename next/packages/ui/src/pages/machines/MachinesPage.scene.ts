import type { Machine } from "@lasso/protocol"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  AddMachine,
  ListMachines,
  MachinesPage,
  MachinesPageMessage,
  RemoveMachine,
} from "./MachinesPage.ts"

const machine = (name: string, fields: Partial<Machine> = {}): Machine => ({
  name,
  state: "connected",
  target: name,
  via: false,
  temporary: false,
  ...fields,
})

const button = (name: string) => HtmlLocator.role("button", { name })
const listed = (machines: ReadonlyArray<Machine>) =>
  MachinesPageMessage.SucceededListMachines({ machines })

describe("MachinesPage", () => {
  it.effect(
    "lists ssh machines with their state, and sandboxes apart with no way to remove them",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(MachinesPage, {})
        s.resolve(
          ListMachines,
          listed([
            machine("citadel"),
            machine("minime", { state: "ssh: connection refused", target: "stephan@minime" }),
            machine("lasso-bot-stub", { via: true, target: "isb exec -i lasso-bot-stub -- sh -c" }),
          ]),
        )
          .expect(HtmlLocator.role("list", { name: "Machines" }))
          .toHaveText(/citadel.*connected.*minime.*ssh: connection refused.*stephan@minime/s)
          .expect(HtmlLocator.role("list", { name: "Sandboxes" }))
          .toHaveText(/lasso-bot-stub.*connected/s)
          .expect(button("Remove citadel"))
          .toExist()
          .expect(button("Remove lasso-bot-stub"))
          .toBeAbsent()
      }),
  )

  it.effect("Remove asks once, inline, before it removes", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MachinesPage, {})
      s.resolve(ListMachines, listed([machine("citadel"), machine("minime")]))
      s.click(button("Remove citadel")).expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Remove citadel")).click(button("Remove")).expectExact(RemoveMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "citadel" })
      s.resolve(RemoveMachine, MachinesPageMessage.CompletedRemoveMachine({ reason: null }))
        .resolve(ListMachines, listed([machine("minime")]))
        .expect(button("Remove citadel"))
        .toBeAbsent()
    }),
  )

  it.effect("adds a machine by its ssh target, with a name only when one is given", () =>
    Effect.gen(function* () {
      const target = HtmlLocator.role("textbox", { name: "ssh target" })
      const name = HtmlLocator.role("textbox", { name: "Name" })
      const s = yield* HtmlScene.make(MachinesPage, {})
      s.resolve(ListMachines, listed([]))
      s.click(button("Add machine")).expectNone()
      s.type(target, " stephan@gigachad ").submit(target).expectExact(AddMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { target: "stephan@gigachad" })
      s.resolve(
        AddMachine,
        MachinesPageMessage.FailedAddMachine({ reason: "ssh could not reach it" }),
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
      s.resolve(AddMachine, MachinesPageMessage.SucceededAddMachine())
        .resolve(ListMachines, listed([machine("giga", { target: "stephan@gigachad" })]))
        .expect(target)
        .toHaveValue("")
        .expect(button("Remove giga"))
        .toExist()
    }),
  )
})
