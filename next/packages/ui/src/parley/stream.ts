// Parley's live stream, shared: however many components listen, the page
// holds one connection, open only while something listens.
import { Effect, Queue, Stream } from "effect"
import { type StreamEvent, streamEventOf } from "../domain/parley.ts"

const names = ["hello", "message", "message_state", "ask", "bot_presence", "thread"] as const

const listeners = new Set<(event: StreamEvent) => void>()
let source: EventSource | undefined
let again: ReturnType<typeof setTimeout> | undefined

const close = () => {
  clearTimeout(again)
  again = undefined
  source?.close()
  source = undefined
}

const open = () => {
  close()
  const next = new EventSource("/api/parley/stream")
  for (const name of names) {
    next.addEventListener(name, (event) => {
      const read = streamEventOf(name, (event as MessageEvent<string>).data)
      if (read) for (const listener of listeners) listener(read)
    })
  }
  // Parley ends a stream it wants reopened, and one whose access is gone.
  next.addEventListener("closed", (event) => {
    close()
    if (!(event as MessageEvent<string>).data.includes("access_revoked")) {
      again = setTimeout(open, 1000)
    }
  })
  // The browser reopens a dropped stream by itself, from where it left off;
  // one the server refused outright is opened again after a pause, and its
  // `hello` tells each listener to read what it missed.
  next.onerror = () => {
    if (next.readyState !== EventSource.CLOSED) return
    close()
    again = setTimeout(open, 5000)
  }
  source = next
}

/** Parley's events, for as long as they are read. */
export const parleyEvents: Stream.Stream<StreamEvent> = Stream.callback<StreamEvent>(
  Effect.fnUntraced(function* (events) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (event: StreamEvent) => {
          Queue.offerUnsafe(events, event)
        }
        listeners.add(listener)
        if (listeners.size === 1) open()
        return listener
      }),
      (listener) =>
        Effect.sync(() => {
          listeners.delete(listener)
          if (listeners.size === 0) close()
        }),
    )
  }),
)
