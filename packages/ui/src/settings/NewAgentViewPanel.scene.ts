import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  LoadDefaultMachine,
  LoadNewAgentView,
  NewAgentViewPanel,
  NewAgentViewPanelMessage as M,
  SaveDefaultMachine,
} from "./NewAgentViewPanel.ts"

it.effect(
  "the default machine saves independently of the view and rolls back a failed change",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NewAgentViewPanel, {
        core: "local",
        machines: [
          { name: "laptop", state: "connected", target: "laptop", via: false, temporary: false },
        ],
      })
      s.resolve(LoadDefaultMachine, M.ReceivedMachine({ machine: "" })).resolve(
        LoadNewAgentView,
        M.SucceededLoad({ view: "chat" }),
      )
      const field = HtmlLocator.role("combobox", { name: "Default machine" })
      s.change(field, "laptop")
      assert.deepStrictEqual(s.pending[0]?.command.args, { machine: "laptop" })
      s.resolve(SaveDefaultMachine, M.ReceivedMachine({ machine: "laptop" }))
      s.expect(field).toHaveValue("laptop")
      s.change(field, "")
      assert.deepStrictEqual(s.pending[0]?.command.args, { machine: null })
      s.resolve(SaveDefaultMachine, M.MachineFailed({ reason: "Offline" }))
      s.expect(field).toHaveValue("laptop")
      s.expect(HtmlLocator.role("alert")).toHaveText("Offline")
    }),
)
