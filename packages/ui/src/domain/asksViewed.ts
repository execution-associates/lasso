// The page tells throne whose asks its Asks tab has on screen, so the agent's
// own session keeps its ask band to one line meanwhile (the throne mod reads it,
// server ask-views.ts). Said at once, every `beatMs` while it lasts, and once
// more with none when it ends or the page goes; throne forgets a page that
// stops saying it.
import { Effect, Stream } from "effect"

/** Under the server's `VIEW_TTL_MS` (45 s), with room for one late beat. */
const beatMs = 20_000

/** This page's own id, made up when it loads. */
const viewer = `v${Math.random().toString(36).slice(2, 14)}${Date.now().toString(36)}`

let shown: string | null = null

const say = (terminal: string | null, keepalive = false) => {
  try {
    void fetch("/api/agent-asks/viewed", {
      method: "POST",
      keepalive,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ viewer, terminal }),
    }).catch(() => undefined)
  } catch {
    // Throne forgets it within its time anyway.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (shown !== null) say(null, true)
  })
}

/** While it runs, throne knows this page shows `terminal`'s asks; the stream emits nothing. */
export const keepAsksViewed = (terminal: string) =>
  Stream.tick(`${beatMs} millis`).pipe(
    Stream.tap(() =>
      Effect.sync(() => {
        shown = terminal
        say(terminal)
      }),
    ),
    Stream.drain,
    // A switch to another agent's asks starts the next stream at once, and its
    // word replaces this one: "none" goes only when nothing took its place, so
    // it cannot land after the next agent's word.
    Stream.ensuring(
      Effect.sync(() => {
        setTimeout(() => {
          if (shown !== terminal) return
          shown = null
          say(null)
        }, 1000)
      }),
    ),
  )
