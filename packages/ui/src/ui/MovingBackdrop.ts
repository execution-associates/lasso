// The backdrop's loop, over the still picture .app paints and under everything
// else (app.css .moving-backdrop), with the same scrim. The still stays the
// ground: the loop fades in once it plays, so a slow line, a refused autoplay
// or a missing file leaves the picture as it was. It loads nothing on a phone
// or under reduced motion, and pauses in a hidden tab.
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
        // Autoplay asks for the property; the attribute alone sets only the default.
        video.muted = true
        const follow = () => {
          if (held.matches) {
            video.pause()
            layer?.removeAttribute("data-playing")
          } else if (document.visibilityState === "hidden") video.pause()
          else {
            const src = video.dataset.src
            if (src && !video.hasAttribute("src")) video.src = src
            // Refused (a phone saving power): the still picture stays.
            video.play().catch(() => undefined)
          }
        }
        const shown = () => layer?.setAttribute("data-playing", "")
        video.addEventListener("playing", shown)
        document.addEventListener("visibilitychange", follow)
        held.addEventListener("change", follow)
        follow()
        return () => {
          video.removeEventListener("playing", shown)
          document.removeEventListener("visibilitychange", follow)
          held.removeEventListener("change", follow)
          video.pause()
          video.removeAttribute("src")
          video.load()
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
