import { HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Combobox } from "@effect/ui-kit"
import { Effect } from "effect"
import { HoldFocusOnTrigger, Picker, PickerEvents } from "./Picker.ts"

const props = {
  label: "Base branch",
  id: "base",
  value: "",
  placeholder: "main",
  items: [
    { value: "main", label: "main", note: "current" },
    { value: "origin/main", label: "origin/main" },
  ],
  custom: true,
  disabled: false,
}

describe("Picker", () => {
  it.effect(
    "reads its placeholder, lists its items with the current one marked, and offers a typed ref",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Picker, props)
        s.expect(Locator.text("main")).toExist()
        // A click on the trigger keeps focus in the filter on a Mac's WebKit.
        s.expectMount(HoldFocusOnTrigger())
        s.childEmit(Combobox, { _tag: "RequestedOpen", reason: "trigger-press" })
        s.expect(Locator.text("current")).toExist()
        s.childEmit(Combobox, {
          _tag: "RequestedInputValue",
          inputValue: "release-2",
          reason: "input-change",
        })
        s.expect(Locator.text("use as typed")).toExist()
        s.childEmit(Combobox, { _tag: "Picked", value: "release-2", reason: "item-press" }).emitted(
          PickerEvents.Chose({ value: "release-2" }),
        )
      }),
  )
})
