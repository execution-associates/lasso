// Throne's "work in flight" mark: thinking-orbs' dotted orb, its `working`
// state, drawn on a canvas by the package's framework-free engine (the
// package's React component is not used). The design is tuned at 20px; a
// smaller orb paints that design into a smaller box rather than picking
// another. It is monochrome by design: light ink on a dark scheme, dark on a
// light one, read each frame from the root's color-scheme (shell/chrome.ts
// sets it), so an appearance change repaints it. It parks while off screen
// or in a hidden tab, and holds one still frame under reduced motion.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Stream } from "effect"
import { MODE_FRAMES, paintFrame, resolvePreset } from "thinking-orbs/engine"
import { cx } from "./cx.ts"

const design = 20

const dark = () => {
  const scheme =
    document.documentElement.style.colorScheme ||
    getComputedStyle(document.documentElement).colorScheme
  return (
    scheme === "dark" || (scheme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches)
  )
}

/** The orb's drawing loop; a scene acknowledges it with `expectMount(OrbSpin())`. */
export const OrbSpin = Mount.makeStream("OrbSpin", {}, (canvas: HTMLCanvasElement) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const ctx = canvas.getContext("2d")
        if (!ctx) return () => undefined
        const dpr = Math.min(2, devicePixelRatio || 1)
        canvas.width = Math.round(design * dpr)
        canvas.height = Math.round(design * dpr)
        const { mode, speed, opts } = resolvePreset("working", design)
        const frameOf = MODE_FRAMES[mode]
        const draw = (seconds: number) => {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          ctx.clearRect(0, 0, design, design)
          paintFrame(ctx, frameOf(design, seconds, opts), dark())
        }
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
          draw(0.6)
          return () => undefined
        }
        let raf = 0
        let running = false
        let visible = true
        const loop = () => {
          draw((performance.now() / 1000) * speed)
          if (running) raf = requestAnimationFrame(loop)
        }
        const start = () => {
          if (running) return
          running = true
          raf = requestAnimationFrame(loop)
        }
        const stop = () => {
          running = false
          cancelAnimationFrame(raf)
        }
        draw((performance.now() / 1000) * speed)
        const observer =
          typeof IntersectionObserver === "undefined"
            ? null
            : new IntersectionObserver(([entry]) => {
                visible = entry?.isIntersecting ?? true
                if (visible && document.visibilityState !== "hidden") start()
                else stop()
              })
        observer?.observe(canvas)
        const onVisibility = () => {
          if (document.visibilityState === "hidden") stop()
          else if (visible) start()
        }
        document.addEventListener("visibilitychange", onVisibility)
        if (!observer) start()
        return () => {
          stop()
          observer?.disconnect()
          document.removeEventListener("visibilitychange", onVisibility)
        }
      }),
      (release) => Effect.sync(release),
    ),
  ),
)

/** The working orb, 12px by default (`md` 16px), beside text that says what is under way. */
export const Orb = <M>(h: Html.H<M>, size: "sm" | "md" = "sm") =>
  h.canvas
    .class(cx("orb block flex-none", size === "sm" ? "size-3" : "size-4"))
    .attr("aria-hidden", "true")
    .onMount(OrbSpin())
