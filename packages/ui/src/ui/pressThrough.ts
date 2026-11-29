// A press outside a modal closes it, and the modal's backdrop takes the press:
// what lay under it never hears of it, and the closing dialog hands focus back
// to whatever opened it (the Inbox's tray, the New button). When that press
// was over a terminal or a chat, that takes the keys instead, as it would have
// had the modal not been in the way.

/** Where typing goes in a terminal pane, and in a chat (an agent's, a bot's thread). */
const typingField = ".xterm-helper-textarea, .compose-field"

/** The typing field of the pane a point is in: the nearest one around what is there. */
const fieldAt = (x: number, y: number): HTMLElement | null => {
  for (let at = document.elementFromPoint(x, y); at !== null; at = at.parentElement) {
    // Still a modal there (a refused close, or one under the one that closed): its own.
    if (at.matches(".modal-viewport, .modal-backdrop, .modal-popup")) return null
    // A press on a control is not a press on the pane around it.
    if (at.matches("a, button, select, input")) return null
    const field = at.matches(typingField) ? at : at.querySelector(typingField)
    if (field instanceof HTMLElement) return field
  }
  return null
}

/** Watches the page for presses outside a modal; call once as the app starts. */
export const focusUnderOutsidePress = (): void => {
  let outside: number | null = null
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target instanceof Element ? event.target : null
      const onModal = target?.closest(".modal-viewport, .modal-backdrop") != null
      outside = onModal && target?.closest(".modal-popup") == null ? event.pointerId : null
    },
    { capture: true },
  )
  document.addEventListener(
    "pointerup",
    (event) => {
      if (outside !== event.pointerId) return
      outside = null
      const { clientX, clientY } = event
      // Two frames on: the dialog gives focus back on the first, and this comes after.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          fieldAt(clientX, clientY)?.focus()
        }),
      )
    },
    { capture: true },
  )
}
