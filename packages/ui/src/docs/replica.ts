import type * as Y from "yjs"
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness"

// The Page bridge identifies the owner by role only. Give each tab a friendly
// alias, stable across Docs and reconnects even when storage is unavailable.
const colours = ["#9960cf", "#3476c5", "#008570", "#bd526b", "#ad661d", "#5864cc"]
const birds = ["Finch", "Robin", "Wren", "Sparrow", "Heron", "Swift", "Kestrel", "Lark"]
const adjectives = ["Sunny", "Quiet", "Curious", "Happy", "Brisk", "Bright", "Bold", "Gentle"]
let seed: number | undefined
export const identity = () => {
  if (seed === undefined) {
    seed = Math.floor(Math.random() * 2 ** 32)
    try {
      const key = "throne.docs.client"
      const saved = sessionStorage.getItem(key)
      if (saved && /^\d{1,10}$/.test(saved)) seed = Number(saved)
      else sessionStorage.setItem(key, String(seed))
    } catch {
      // Private WebViews can disable session storage.
    }
  }
  return {
    name: `${adjectives[Math.floor(seed / birds.length) % adjectives.length]} ${birds[seed % birds.length]}`,
    color: colours[seed % colours.length]!,
  }
}

/** Bind only locally authored changes and selections to this connection. */
export function bindReplica(
  doc: Y.Doc,
  level: "view" | "edit" | "manage",
  live: () => boolean,
  send: (tag: 0 | 1, payload: Uint8Array) => void,
) {
  const awareness = new Awareness(doc)
  const binding = { doc, awareness, level, cancel }
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== awareness && binding.level !== "view") send(0, update)
  })
  // Coalesce fast pointer drags. Announce the initial state immediately, then
  // send only this client’s latest selection at most 40 times a second.
  let pending: ReturnType<typeof setTimeout> | undefined
  let sentAt = -Infinity
  const publish = () => {
    pending = undefined
    if (!live()) return
    sentAt = Date.now()
    const payload = encodeAwarenessUpdate(awareness, [doc.clientID])
    if (payload.length <= 16 * 1024) send(1, payload)
  }
  awareness.on("update", (_change: unknown, origin: unknown) => {
    if (origin !== "local" || !live()) return
    const wait = sentAt + 25 - Date.now()
    if (wait <= 0 || awareness.getLocalState() === null) {
      clearTimeout(pending)
      publish()
    } else pending ??= setTimeout(publish, wait)
  })
  function cancel() {
    clearTimeout(pending)
    pending = undefined
    sentAt = -Infinity
  }
  return binding
}
