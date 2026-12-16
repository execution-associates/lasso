// Swipe right from the left edge to go back, on a phone, where lasso runs from
// the Home Screen. The page follows the finger; let go past the line and the
// page's Back (the header's `.bar-back`) is pressed, short of it the page
// slides back. A page without a Back does nothing.
//
// Only in a standalone app: Safari in a tab already has its own edge swipe
// (which would go back twice), and Android has the system back gesture.
//
// Touch events, as in Swipe.ts: iOS hands a sideways drag to the page reliably
// only through them, and only a touchmove can stop the scroll.
import { Mount } from "@effect/ui"
import { Effect, Stream } from "effect"

/** Below Tailwind's md (860px): a phone. */
const phone = "(max-width: 859.98px)"
/** How close to the left edge a touch starts to be a back swipe. */
const edge = 24
/** How far the finger moves before the gesture is a swipe or a scroll. */
const slop = 8
const settle = "transform 180ms ease-out"

const standalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches === true ||
  (navigator as { standalone?: boolean }).standalone === true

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
          const reset = () => {
            if (page !== null) {
              page.style.transition = settle
              show(0)
            }
            state = "none"
          }
          const start = (event: TouchEvent) => {
            if (state === "drag" || event.touches.length !== 1) return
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
          }
          const move = (event: TouchEvent) => {
            const finger = find(event)
            if (finger === undefined || state === "none") return
            const dx = finger.clientX - x0
            const dy = finger.clientY - y0
            if (state === "maybe") {
              if (Math.abs(dy) > slop && Math.abs(dy) > Math.abs(dx)) state = "none"
              else if (dx > slop && dx > Math.abs(dy) * 1.5) state = "drag"
            }
            if (state === "drag") {
              if (event.cancelable) event.preventDefault()
              show(dx - slop)
            }
          }
          const end = (event: TouchEvent) => {
            if (find(event) === undefined) return
            if (state !== "drag") {
              state = "none"
              return
            }
            if (event.cancelable) event.preventDefault()
            if (by < line() || back === undefined || !back.isConnected) return reset()
            // The next page takes the stage from where it is; its own motion plays.
            if (page !== null) {
              page.style.transition = ""
              show(0)
            }
            state = "none"
            back.click()
          }
          const cancel = (event: TouchEvent) => {
            if (find(event) !== undefined && state !== "none") reset()
          }
          // Capture: a terminal or a carousel under the edge does not get to keep the touch.
          node.addEventListener("touchstart", start, { passive: true, capture: true })
          node.addEventListener("touchmove", move, { passive: false, capture: true })
          node.addEventListener("touchend", end, { capture: true })
          node.addEventListener("touchcancel", cancel, { capture: true })
          return () => {
            node.removeEventListener("touchstart", start, { capture: true })
            node.removeEventListener("touchmove", move, { capture: true })
            node.removeEventListener("touchend", end, { capture: true })
            node.removeEventListener("touchcancel", cancel, { capture: true })
            if (page !== null) page.style.transform = ""
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
