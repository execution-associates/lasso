import * as Y from "yjs"
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness"
import { docSocketUrl, type DocLevel } from "./client.ts"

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
      const key = "lasso.docs.client"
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

type Hooks = {
  ready: (doc: Y.Doc, awareness: Awareness, level: DocLevel) => void
  reset: () => void
  status: (message: string) => void
  blocked?: () => void
}

/** The editor outlives transient disconnects. Only a rejected replica or a
 * permission change requires replacing the binding. */
export const connectDoc = (id: string, hooks: Hooks) => {
  const url = docSocketUrl(id)
  let socket: WebSocket | undefined
  let live = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 500
  let healthy: ReturnType<typeof setTimeout> | undefined
  const send = (tag: 0 | 1, payload: Uint8Array) => {
    if (!live || socket?.readyState !== WebSocket.OPEN) return
    if (tag === 0 && payload.length > 4 * 1024 * 1024) {
      // A browser may only initiate application-defined close codes. Stop locally
      // before attempting to send a frame the server would close with 1009.
      const closing = socket
      live = false
      socket = undefined
      closing.close()
      hooks.blocked?.()
      hooks.status("The update exceeds 4 MiB. Copy unsaved text before reloading.")
      return
    }
    const frame = new Uint8Array(payload.length + 1)
    frame[0] = tag
    frame.set(payload, 1)
    socket.send(frame)
  }

  const bind = (doc: Y.Doc, level: DocLevel) => {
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
      if (!live) return
      sentAt = Date.now()
      const payload = encodeAwarenessUpdate(awareness, [doc.clientID])
      if (payload.length <= 16 * 1024) send(1, payload)
    }
    awareness.on("update", (_change: unknown, origin: unknown) => {
      if (origin !== "local" || !live) return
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
  let replica: ReturnType<typeof bind> | undefined
  const discard = () => {
    if (!replica) return
    hooks.reset()
    replica.cancel()
    replica.doc.destroy() // Awareness also subscribes to the document's destroy event.
    replica = undefined
  }
  const connect = () => {
    const next = new WebSocket(url)
    socket = next
    next.binaryType = "arraybuffer"
    let level: DocLevel | undefined
    let refused = false
    next.onmessage = ({ data }) => {
      if (socket !== next) return
      if (typeof data === "string") {
        const message = JSON.parse(data) as { type: string; level?: DocLevel; reason?: string }
        if (message.type === "hello") {
          if (message.level === "view" || message.level === "edit" || message.level === "manage")
            level = message.level
          else next.close()
        }
        if (message.type === "refused") {
          hooks.status(
            `Change refused. ${message.reason ?? "The server could not save this edit."} Reloading the saved doc.`,
          )
          discard()
          live = false
          refused = true
          next.onmessage = null
          next.close()
        }
        return
      }
      if (!level) return
      const frame = new Uint8Array(data as ArrayBuffer)
      const payload = frame.subarray(1)
      if (live && replica) {
        if (frame[0] === 0) Y.applyUpdate(replica.doc, payload, replica.awareness)
        if (frame[0] === 1) {
          try {
            applyAwarenessUpdate(replica.awareness, payload, replica.awareness)
          } catch {
            // Ignore malformed presence without interrupting document updates.
          }
        }
        return
      }
      if (frame[0] !== 0) return
      if (replica) {
        const { doc, awareness } = replica
        const previous = replica.level
        replica.level = level
        Y.applyUpdate(doc, payload, awareness)
        live = true
        if (level !== "view") {
          // Include unacknowledged edits and offline deletions, even when
          // the server has already received every insertion.
          send(0, Y.encodeStateAsUpdate(doc, Y.encodeStateVectorFromUpdate(payload)))
          if (!live) return
        }
        if (previous !== level) {
          hooks.reset()
          hooks.ready(doc, awareness, level)
        }
        awareness.setLocalStateField("user", identity())
      } else {
        const doc = new Y.Doc()
        Y.applyUpdate(doc, payload)
        live = true
        replica = bind(doc, level)
        replica.awareness.setLocalStateField("user", identity())
        hooks.ready(doc, replica.awareness, level)
      }
      // A completed handshake alone is not evidence of a stable connection.
      healthy = setTimeout(() => {
        delay = 500
      }, 15_000)
      hooks.status("")
    }
    next.onclose = ({ code }) => {
      if (socket !== next) return
      socket = undefined
      replica?.cancel()
      clearTimeout(healthy)
      live = false
      if (code === 4404) {
        discard()
        hooks.status("missing")
        return
      }
      if (code === 1007 || code === 1009) {
        hooks.blocked?.()
        const why =
          code === 1009
            ? "The update was too large. Docs allow 512 KiB of Markdown and 4 MiB per Yjs update."
            : "The server rejected invalid presence data."
        hooks.status(`${why} Copy any unsaved text before reloading.`)
        return
      }
      if (code === 1008 && replica) {
        // y-tiptap filters its own cursor by the document client ID. Rotate both
        // together while disconnected, retaining the existing CRDT and undo history.
        const { doc, awareness } = replica
        const state = awareness.getLocalState()
        awareness.setLocalState(null)
        const fresh = crypto.getRandomValues(new Uint32Array(1))[0]!
        doc.clientID = fresh
        awareness.clientID = fresh
        awareness.setLocalState(state)
      }
      if (!refused) hooks.status("offline")
      timer = setTimeout(connect, Math.round(delay * (0.75 + Math.random() * 0.25)))
      delay = Math.min(delay * 2, 30_000)
    }
  }
  connect()
  return () => {
    clearTimeout(timer)
    clearTimeout(healthy)
    discard()
    const closing = socket
    socket = undefined
    closing?.close()
  }
}
