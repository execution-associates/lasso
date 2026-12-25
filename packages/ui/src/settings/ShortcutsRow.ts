// Settings › Appearance › Keyboard shortcuts: each shortcut's key, pressed anew
// to change it, cleared or put back to throne's own.
import type { Html } from "@effect/ui/html"
import {
  comboLabel,
  defaultKeys,
  keysFor,
  shortcutActions,
  type ShortcutId,
} from "../domain/shortcuts.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { buttonClass } from "../ui/Button.ts"
import { Setting } from "./Setting.ts"

export const ShortcutsRow = (h: Html.H<AppMessage>, model: AppModel, open: string | null) => {
  const chosen = model.appearance.keys ?? {}
  const changed = Object.keys(chosen).length
  const button = (label: string, name: string, message: AppMessage) =>
    h.button
      .class("button button-small button-quiet", buttonClass("quiet"))
      .attr("type", "button")
      .attr("aria-label", name)
      .on("click", message)
      .children(label)
  const line = (id: ShortcutId, title: string) => {
    const recording = model.recordingShortcut === id
    const label = comboLabel(keysFor(id, chosen))
    return h.div
      .key(id)
      .class("flex flex-wrap items-center gap-2 border-b border-line py-1 text-13")
      .children(
        h.span.class("min-w-0 flex-1").children(title),
        h.kbd.children(recording ? "Press keys…" : label === "" ? "None" : label),
        recording
          ? button("Cancel", `Cancel ${title}`, AppMessage.ClickedRecordShortcut({ id: null }))
          : button("Change", `Change ${title}`, AppMessage.ClickedRecordShortcut({ id })),
        label !== "" &&
          button("Remove", `Remove ${title}`, AppMessage.ChangedShortcut({ id, keys: "" })),
        chosen[id] !== undefined &&
          chosen[id] !== defaultKeys(id) &&
          button("Reset", `Reset ${title}`, AppMessage.ChangedShortcut({ id, keys: null })),
      )
  }
  return Setting(
    h,
    {
      section: "appearance",
      row: "shortcuts",
      open,
      title: "Keyboard shortcuts",
      summary: changed === 0 ? "Throne's own" : `${changed} changed`,
      description:
        "Press Change, then the new keys, with ⌘, Ctrl or Alt. Backspace removes the key; Escape keeps it. A few keys, such as ⌘W and ⌘T, belong to the browser.",
    },
    h.div.children(shortcutActions.map((action) => line(action.id, action.title))),
  )
}
