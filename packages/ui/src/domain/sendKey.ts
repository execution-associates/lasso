// How a chat's reply box sends: by ⌘/Ctrl+Enter, Enter making a new line (the
// default), or by Enter, Shift+Enter making one. The person's choice is kept
// with the appearance (Settings › Appearance › Text); App's subscription
// (`keepSendKey`) holds it here, so every reply box, the App's and the thread
// panes' alike, reads the same one as a key is pressed.
import { Stream } from "effect"

export type SendKey = "mod-enter" | "enter"

let current: SendKey = "mod-enter"

const mac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "")

/** Holds the choice. */
export const setSendKey = (key: SendKey): void => {
  current = key
}

/** The App's choice, as it stands; the stream emits nothing. */
export const keepSendKey = (key: SendKey) =>
  Stream.suspend(() => {
    setSendKey(key)
    return Stream.never
  })

/** Whether this key press sends the reply (else it types, a new line included). */
export const sends = (press: {
  readonly key: string
  readonly shift: boolean
  readonly meta?: boolean
  readonly ctrl?: boolean
  readonly composing?: boolean
}): boolean => {
  if (press.key !== "Enter" || press.composing === true) return false
  const mod = press.meta === true || press.ctrl === true
  return current === "enter" ? !press.shift : mod
}

/** The placeholder's word for how to send. */
export const sendHint = (): string =>
  current === "enter" ? "Enter sends" : mac() ? "⌘↩ sends" : "Ctrl+Enter sends"
