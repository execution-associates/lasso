// A long press on a row opens its menu, as a right click does. iOS Safari never
// says contextmenu for a held touch (it shows its own link preview, which the
// rows turn off in app.css), so a touch held still on anything under a
// `data-menu` says contextmenu there, at the finger. Android says it already:
// a real one cancels ours. The touch's own click after it is dropped.

/** How long a touch is held, still, before it is a long press. */
const holdMs = 500
/** How far the finger can drift and still be holding. */
const slop = 10

/** Watches the page for long presses; call once as the app starts. */
export const longPressMenus = (): void => {
  let timer: ReturnType<typeof setTimeout> | null = null
  let x0 = 0
  let y0 = 0
  let fired = false
  const clear = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  document.addEventListener(
    "touchstart",
    (event) => {
      clear()
      fired = false
      if (event.touches.length !== 1) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("[data-menu]") == null) return
      const finger = event.touches[0]!
      x0 = finger.clientX
      y0 = finger.clientY
      timer = setTimeout(() => {
        timer = null
        fired = true
        target.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: x0,
            clientY: y0,
          }),
        )
      }, holdMs)
    },
    { passive: true, capture: true },
  )
  document.addEventListener(
    "touchmove",
    (event) => {
      const finger = event.touches[0]
      if (
        timer !== null &&
        finger !== undefined &&
        Math.hypot(finger.clientX - x0, finger.clientY - y0) > slop
      )
        clear()
    },
    { passive: true, capture: true },
  )
  const done = (event: TouchEvent) => {
    clear()
    // The menu is open: lifting the finger is not a tap on the row.
    if (fired && event.cancelable) event.preventDefault()
  }
  document.addEventListener("touchend", done, { capture: true })
  document.addEventListener("touchcancel", clear, { capture: true })
  document.addEventListener(
    "contextmenu",
    (event) => {
      if (event.isTrusted) clear()
    },
    { capture: true },
  )
}
