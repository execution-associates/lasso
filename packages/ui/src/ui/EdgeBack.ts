// Swipe right from the left edge to go back, on a phone, where throne runs from
// the Home Screen. The page follows the finger; let go past the line and the
// page's Back (the header's `.bar-back`) is pressed, short of it the page
// slides back. A page without a Back does nothing.
//
// Only in an app: throne added to the Home Screen, or Throne for iPhone (mobile/,
// whose web view says " Throne" at the end of its user agent and has no back
// swipe of its own). Safari in a tab already has its own edge swipe (which
// would go back twice), and Android has the system back gesture.
//
// Touch events, as in Swipe.ts: iOS hands a sideways drag to the page reliably
// only through them, and only a touchmove can stop the scroll.
import { Mount } from "@effect/ui"
import { Effect, Stream } from "effect"
import { formerName } from "@throne/protocol"

/** Below Tailwind's md (860px): a phone. */
const phone = "(max-width: 859.98px)"
/** How close to the left edge a touch starts to be a back swipe. */
const edge = 24
/** How far the finger moves before the gesture is a swipe or a scroll. */
const slop = 8
const settle = "transform 180ms ease-out"

const standalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches === true ||
  (navigator as { standalone?: boolean }).standalone === true ||
  [" Throne", ` ${formerName("Throne")}`].some((name) => navigator.userAgent.endsWith(name))

const android = () => /Android/i.test(navigator.userAgent)

/** The Back link of the page on screen, if it has one. */
const backLink = (node: HTMLElement) =>
  [...node.querySelectorAll<HTMLElement>(".bar-back")].find((one) => one.offsetParent !== null)

/** Mounted on the stage; its `.main-body` is what moves. */
export const EdgeBack = Mount.makeStream("EdgeBack", {}, (node: HTMLElement) =>
  Stream.callback<never>(
    Effect.fnUntraced(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          let state: "none" | "maybe" | "drag" = "none"
          let touch = -1
          let x0 = 0
          let y0 = 0
          let by = 0
          let page: HTMLElement | null = null
          let back: HTMLElement | undefined
          // The touch's own target: iOS keeps sending its moves there even
          // after a redraw (a terminal's rows) takes it out of the stage.
          let held: EventTarget | null = null
          const line = () => Math.min(120, node.offsetWidth * 0.3)
          const show = (dx: number) => {
            if (page === null) return
            by = Math.max(0, dx)
            page.style.transform = by === 0 ? "" : `translateX(${by}px)`
          }
          const find = (event: TouchEvent) => {
            for (const one of Array.from(event.changedTouches))
              if (one.identifier === touch) return one
            return undefined
          }
          const release = () => {
            held?.removeEventListener("touchmove", move as EventListener)
            held?.removeEventListener("touchend", end as EventListener)
            held?.removeEventListener("touchcancel", cancel as EventListener)
            held = null
            state = "none"
          }
          const reset = () => {
            if (page !== null) {
              page.style.transition = settle
              show(0)
            }
            release()
          }
          const start = (event: TouchEvent) => {
            // A gesture whose end never came is over.
            if (state !== "none") reset()
            if (event.touches.length !== 1 || event.target === null) return
            const finger = event.changedTouches[0]!
            if (finger.clientX > edge) return
            if (!window.matchMedia(phone).matches || !standalone() || android()) return
            back = backLink(node)
            page = node.querySelector<HTMLElement>(".main-body")
            if (back === undefined || page === null) return
            state = "maybe"
            touch = finger.identifier
            x0 = finger.clientX
            y0 = finger.clientY
            page.style.transition = ""
            held = event.target
            held.addEventListener("touchmove", move as EventListener, { passive: false })
            held.addEventListener("touchend", end as EventListener)
            held.addEventListener("touchcancel", cancel as EventListener)
          }
          function move(event: TouchEvent) {
            const finger = find(event)
            if (finger === undefined || state === "none") return
            const dx = finger.clientX - x0
            const dy = finger.clientY - y0
            if (state === "maybe") {
              if (Math.abs(dy) > slop && Math.abs(dy) > Math.abs(dx)) return release()
              else if (dx > slop && dx > Math.abs(dy) * 1.5) state = "drag"
            }
            if (state === "drag") {
              if (event.cancelable) event.preventDefault()
              show(dx - slop)
            }
          }
          function end(event: TouchEvent) {
            if (find(event) === undefined) return
            if (state !== "drag") return release()
            if (event.cancelable) event.preventDefault()
            if (by < line() || back === undefined || !back.isConnected) return reset()
            // The page comes back at once; the next page's own motion plays.
            if (page !== null) {
              page.style.transition = ""
              show(0)
            }
            release()
            back.click()
          }
          function cancel(event: TouchEvent) {
            if (find(event) !== undefined && state !== "none") reset()
          }
          // Capture: a terminal or a carousel under the edge does not get to keep the touch.
          node.addEventListener("touchstart", start, { passive: true, capture: true })
          return () => {
            node.removeEventListener("touchstart", start, { capture: true })
            release()
            if (page !== null) page.style.transform = ""
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
