// The backdrop's loop, over the still picture .app paints and under everything
// else (app.css .moving-backdrop), with the same scrim. The still stays the
// ground: the loop fades in once it plays, so a slow line, a refused autoplay
// or a missing file leaves the picture as it was. It loads nothing on a phone
// or under reduced motion, and pauses in a hidden tab.
//
// The loop is fetched whole once the page has loaded, and played from memory. A
// <video> given the address itself holds its download open while it is paused:
// one of the few connections a browser gives a server, and the next tab waits
// on it before it counts as loaded.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Stream } from "effect"

const still = "(prefers-reduced-motion: reduce), (max-width: 859.98px)"

/** Plays the loop while it may move; a scene acknowledges it with `expectMount`. */
export const PlayBackdrop = Mount.makeStream("PlayBackdrop", {}, (video: HTMLVideoElement) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const layer = video.parentElement
        const held = matchMedia(still)
        const gone = new AbortController()
        let asked = false
        let loop: string | undefined
        // Autoplay asks for the property; the attribute alone sets only the default.
        video.muted = true
        const load = async () => {
          const src = video.dataset.src
          if (asked || !src) return
          asked = true
          try {
            const answer = await fetch(src, { signal: gone.signal })
            if (!answer.ok) throw new Error(`${src}: ${answer.status}`)
            const bytes = await answer.blob()
            if (gone.signal.aborted) return
            loop = URL.createObjectURL(bytes)
            video.src = loop
            follow()
          } catch {
            // The still picture stays, and the next return to the tab asks again.
            asked = false
          }
        }
        const follow = () => {
          if (held.matches) {
            video.pause()
            layer?.removeAttribute("data-playing")
          } else if (document.visibilityState === "hidden") video.pause()
          else if (loop === undefined) void load()
          // Refused (a phone saving power): the still picture stays.
          else video.play().catch(() => undefined)
        }
        const shown = () => layer?.setAttribute("data-playing", "")
        video.addEventListener("playing", shown)
        document.addEventListener("visibilitychange", follow)
        held.addEventListener("change", follow)
        if (document.readyState === "complete") follow()
        else window.addEventListener("load", follow, { once: true })
        return () => {
          gone.abort()
          window.removeEventListener("load", follow)
          video.removeEventListener("playing", shown)
          document.removeEventListener("visibilitychange", follow)
          held.removeEventListener("change", follow)
          video.pause()
          video.removeAttribute("src")
          video.load()
          if (loop !== undefined) URL.revokeObjectURL(loop)
        }
      }),
      (release) => Effect.sync(release),
    ),
  ),
)

export const MovingBackdrop = <M>(h: Html.H<M>, src: string, scrim: string) =>
  h.div
    // Another picture is another element, so it starts from its own still.
    .key(`backdrop-${src}`)
    .class("moving-backdrop")
    .attr("aria-hidden", "true")
    // Glass paints fixed layers last, over the page: its picture keeps to the still.
    .attr("data-glass-skip", "")
    .children(
      h.video
        .attr("data-src", src)
        .attr("loop", "")
        .attr("muted", "")
        .attr("playsinline", "")
        .attr("tabindex", "-1")
        .onMount(PlayBackdrop()),
      h.div.style({ backgroundColor: scrim }),
    )
