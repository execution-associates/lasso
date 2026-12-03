// How a chat's reply box sends: by Enter, Shift+Enter making a new line (the
// default), or by ⌘/Ctrl+Enter, Enter making one. The person's choice is kept
// with the appearance (Settings › Appearance › Text); App's subscription
// (`keepSendKey`) holds it here, so every reply box, the App's and the thread
// panes' alike, reads the same one as a key is pressed.
//
// On a touch screen with no pointer that hovers (a phone, a tablet without a
// trackpad), the on-screen keyboard's return key always makes a new line and the
// send button sends, as claude.ai does: there is no Shift to hold there.
import { Stream } from "effect"

export type SendKey = "enter" | "mod-enter"

let current: SendKey = "enter"

const mac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "")

/** Whether typing happens on an on-screen keyboard: a touch screen, no hovering pointer. */
export const touchKeyboard = (): boolean =>
  typeof matchMedia !== "undefined" && matchMedia("(hover: none) and (pointer: coarse)").matches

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
  if (mod) return true
  return current === "enter" && !press.shift && !touchKeyboard()
}

/** What the on-screen keyboard's return key is labelled: a new line where it makes one. */
export const enterKeyHint = (): "send" | "enter" => (touchKeyboard() ? "enter" : "send")

/** The placeholder's word for how to send; empty on an on-screen keyboard, where the button sends. */
export const sendHint = (): string =>
  touchKeyboard()
    ? ""
    : current === "enter"
      ? "Enter sends"
      : mac()
        ? "⌘↩ sends"
        : "Ctrl+Enter sends"

/** A placeholder with how to send after it, when there is a key to name. */
export const withSendHint = (text: string): string => {
  const hint = sendHint()
  return hint === "" ? text : `${text} · ${hint}`
}
