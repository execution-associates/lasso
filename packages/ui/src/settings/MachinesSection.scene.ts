import type { Machine } from "@throne/protocol"
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { SettingsSectionEvents } from "./events.ts"
import {
  AddMachine,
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
  core: "devbox",
  runs: { devbox: ["Rotate the tunnel"], "throne-bot-stub": ["bot stub"] },
}

const button = (name: string) => HtmlLocator.role("button", { name })
const table = HtmlLocator.role("table", { name: "Machines" })
const listed = (machines: ReadonlyArray<Machine>) =>
  MachinesSectionMessage.SucceededListMachines({ machines })

const opened = () => HtmlScene.make(MachinesSection, props)

describe("MachinesSection", () => {
  it.effect(
    "lists this machine first, then the ssh machines with their state and what runs on them",
    () =>
      Effect.gen(function* () {
        const s = yield* opened()
        s.expect(HtmlLocator.role("status", { name: "Loading the machines…" })).toExist()
        s.resolve(
          ListMachines,
          listed([
            machine("server"),
            machine("laptop", { state: "ssh: connection refused", target: "you@laptop" }),
            machine("throne-bot-stub", {
              via: true,
              target: "isb exec -i throne-bot-stub -- sh -c",
            }),
          ]),
        )
          .expect(table)
          .toHaveText(
            /devbox.*This machine.*Rotate the tunnel.*server.*Connected.*ssh.*Nothing.*laptop.*you@laptop.*ssh: connection refused.*throne-bot-stub.*through a command.*ssh.*bot stub/s,
          )
          .expect(button("Remove server"))
          .toExist()
          // This machine, and one that runs something, cannot be removed.
          .expect(button("Remove devbox"))
          .toBeAbsent()
          .expect(button("Remove throne-bot-stub"))
          .toBeAbsent()
      }),
  )

  it.effect("Remove asks once, inline, before it removes, and the shell hears of it", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.resolve(ListMachines, listed([machine("server"), machine("laptop")]))
      s.click(button("Remove server")).expectNone()
      s.click(button("Keep")).expectNone()
      s.click(button("Remove server")).click(button("Remove")).expectExact(RemoveMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "server" })
      s.resolve(RemoveMachine, MachinesSectionMessage.SucceededRemoveMachine({ name: "server" }))
        .emitted(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: "Removed server" }),
        )
        .resolve(ListMachines, listed([machine("laptop")]))
        .expect(button("Remove server"))
        .toBeAbsent()
    }),
  )

  it.effect("adds a machine by its ssh target, with a name only when one is given", () =>
    Effect.gen(function* () {
      const target = HtmlLocator.role("textbox", { name: "ssh target" })
      const name = HtmlLocator.role("textbox", { name: "Name" })
      const s = yield* opened()
      s.resolve(ListMachines, listed([]))
      s.click(button("Add machine")).expectNone()
      s.type(target, " you@buildbox ").submit(target).expectExact(AddMachine)
      assert.deepStrictEqual(s.pending[0]?.command.args, { target: "you@buildbox" })
      s.resolve(
        AddMachine,
        MachinesSectionMessage.FailedAddMachine({ reason: "ssh could not reach it" }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("ssh could not reach it")
        .expect(target)
        .toHaveValue(" you@buildbox ")
      s.type(name, "giga").submit(target)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target: "you@buildbox",
        name: "giga",
      })
      s.resolve(AddMachine, MachinesSectionMessage.SucceededAddMachine({ name: "giga" }))
        .emitted(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: "Added giga" }),
        )
        .resolve(ListMachines, listed([machine("giga", { target: "you@buildbox" })]))
        .expect(target)
        .toHaveValue("")
        .expect(button("Remove giga"))
        .toExist()
    }),
  )
})
