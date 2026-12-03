// Swipe a row left to act on it, on a phone. One mount watches a whole view:
// any row in it with a `data-swipe` (Row's `swipe`) can be swiped. The row's
// link follows the finger and uncovers the action's strip behind it
// (`.row-swipe`). Let go past the line and the row slides out and its
// `data-swipe` is said; short of it, the row slides back. Only a touch on a
// phone-width screen starts one, and only a mostly sideways one, so scrolling
// stays the browser's. A swipe never opens the row's link.
import { Mount } from "@effect/ui"
import { Effect, Queue, Stream } from "effect"

/** Below Tailwind's md (860px): a phone. */
const phone = "(width < 860px)"
/** How far the finger moves before the gesture is a swipe or a scroll. */
const slop = 10
const settle = "transform 180ms ease-out"

export const SwipeAway = Mount.makeStream("SwipeAway", {}, (node: HTMLElement) =>
  Stream.callback<string>(
    Effect.fnUntraced(function* (swiped) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          let row: HTMLElement | null = null
          let link: HTMLElement | null = null
          let strip: HTMLElement | null = null
          // The ⋯ floats over the link's end, so it moves with it.
          let ends: Array<HTMLElement> = []
          let state: "none" | "maybe" | "drag" | "gone" = "none"
          let pointer = -1
          let x0 = 0
          let y0 = 0
          let by = 0
          let swallow = false
          const line = () => Math.min(120, (row?.offsetWidth ?? 0) * 0.35)
          const show = (dx: number) => {
            if (link === null || strip === null) return
            by = Math.min(0, dx)
            for (const one of [link, ...ends])
              one.style.transform = by === 0 ? "" : `translateX(${by}px)`
            strip.style.width = `${-by}px`
            if (-by >= line()) strip.setAttribute("data-armed", "")
            else strip.removeAttribute("data-armed")
          }
          const back = () => {
            if (link === null || strip === null) return
            for (const one of [link, ...ends]) one.style.transition = settle
            strip.style.transition = "width 180ms ease-out"
            show(0)
            state = "none"
          }
          const down = (event: PointerEvent) => {
            swallow = false
            if (event.pointerType !== "touch" || state === "drag") return
            if (!window.matchMedia(phone).matches) return
            const target = event.target instanceof Element ? event.target : null
            const one = target?.closest<HTMLElement>("[data-swipe]") ?? null
            const its = one?.querySelector<HTMLElement>(".row-link") ?? null
            const behind = one?.querySelector<HTMLElement>(".row-swipe") ?? null
            if (one === null || its === null || behind === null) return
            // A row still sliding out is gone; its strip and link are its own.
            if (state === "gone" && one === row) return
            row = one
            link = its
            strip = behind
            ends = [...one.querySelectorAll<HTMLElement>(".row-actions")]
            state = "maybe"
            pointer = event.pointerId
            x0 = event.clientX
            y0 = event.clientY
            for (const el of [its, behind, ...ends]) el.style.transition = ""
          }
          const move = (event: PointerEvent) => {
            if (event.pointerId !== pointer || row === null) return
            const dx = event.clientX - x0
            const dy = event.clientY - y0
            if (state === "maybe") {
              if (Math.abs(dy) > slop && Math.abs(dy) > Math.abs(dx)) state = "none"
              else if (dx < -slop && Math.abs(dx) > Math.abs(dy) * 1.5) {
                state = "drag"
                // Keeps the moves coming when the finger leaves the row; a pointer gone already throws.
                try {
                  row.setPointerCapture(pointer)
                } catch {}
              }
            }
            if (state === "drag") show(dx + slop)
          }
          const up = (event: PointerEvent) => {
            if (event.pointerId !== pointer || row === null || link === null) return
            if (state !== "drag") {
              state = "none"
              return
            }
            // A swipe ends on the link, which would open it.
            swallow = true
            if (-by < line()) return back()
            state = "gone"
            for (const one of [link, ...ends]) one.style.transition = settle
            show(-row.offsetWidth)
            const gone = row
            const id = gone.dataset["swipe"]
            if (id !== undefined) Queue.offerUnsafe(swiped, id)
            // The row leaves the list once the action is taken; should it stay, it comes back.
            setTimeout(() => {
              if (state === "gone" && row === gone) {
                if (gone.isConnected) back()
                else state = "none"
              }
            }, 800)
          }
          const cancel = (event: PointerEvent) => {
            if (event.pointerId === pointer && state !== "gone") back()
          }
          const click = (event: MouseEvent) => {
            if (!swallow) return
            swallow = false
            event.preventDefault()
            event.stopPropagation()
          }
          node.addEventListener("pointerdown", down)
          node.addEventListener("pointermove", move)
          node.addEventListener("pointerup", up)
          node.addEventListener("pointercancel", cancel)
          node.addEventListener("click", click, true)
          return () => {
            node.removeEventListener("pointerdown", down)
            node.removeEventListener("pointermove", move)
            node.removeEventListener("pointerup", up)
            node.removeEventListener("pointercancel", cancel)
            node.removeEventListener("click", click, true)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
