import * as Y from "yjs"
import { type Awareness, applyAwarenessUpdate } from "y-protocols/awareness"
import { docSocketUrl, type DocLevel } from "./client.ts"

import { bindReplica, identity } from "./replica.ts"
export { identity }

type Hooks = {
  ready: (doc: Y.Doc, awareness: Awareness, level: DocLevel) => void
  reset: () => void
  status: (message: string) => void
  blocked?: () => void
}
const quiet: Hooks = { ready: () => {}, reset: () => {}, status: () => {} }

/** Every connection in this page, and the ones that outlive their editor
 * because they still hold edits the server has not seen. */
const open = new Set<{ unsynced: () => boolean }>()
const parked = new Map<string, (hooks: Hooks) => () => void>()
// The only copy of offline edits is the replica in this page. Ask before
// an unload would drop one.
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (event) => {
    if ([...open].some((connection) => connection.unsynced())) event.preventDefault()
  })

/** The editor outlives transient disconnects. Only a rejected replica or a
 * permission change requires replacing the binding. Leaving a Doc with edits
 * made while offline keeps its replica connecting in the background until it
 * has sent them, and opening the Doc again picks that replica up. */
export const connectDoc = (id: string, hooks: Hooks) => {
  const resume = parked.get(id)
  if (resume) {
    parked.delete(id)
    return resume(hooks)
  }
  return session(id, hooks)
}

function session(id: string, first: Hooks) {
  const url = docSocketUrl(id)
  let hooks = first
  let socket: WebSocket | undefined
  let live = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 500
  let healthy: ReturnType<typeof setTimeout> | undefined
  // Local edits the server may not have: typed while the socket was down.
  let unsynced = false
  let away = false
  let finishing: ReturnType<typeof setTimeout> | undefined
  let blocked = false
  const connection = { unsynced: () => unsynced && !blocked }
  open.add(connection)
  const send = (tag: 0 | 1, payload: Uint8Array) => {
    if (!live || socket?.readyState !== WebSocket.OPEN) {
      if (tag === 0) unsynced = true
      return
    }
    if (tag === 0 && payload.length > 4 * 1024 * 1024) {
      // A browser may only initiate application-defined close codes. Stop locally
      // before attempting to send a frame the server would close with 1009.
      const closing = socket
      live = false
      blocked = true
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

  let replica: ReturnType<typeof bindReplica> | undefined
  const discard = () => {
    unsynced = false
    if (!replica) return
    hooks.reset()
    replica.cancel()
    replica.doc.destroy() // Awareness also subscribes to the document's destroy event.
    replica = undefined
  }
  const stop = () => {
    open.delete(connection)
    if (parked.get(id) === resume) parked.delete(id)
    clearTimeout(timer)
    clearTimeout(healthy)
    clearTimeout(finishing)
    discard()
    const closing = socket
    socket = undefined
    closing?.close()
  }
  const leave = () => {
    if (!unsynced || blocked || !replica || replica.level === "view") return stop()
    // Keep connecting without an editor until the edits are sent.
    away = true
    hooks = quiet
    parked.set(id, resume)
  }
  function resume(next: Hooks) {
    away = false
    clearTimeout(finishing)
    hooks = next
    if (replica) {
      hooks.ready(replica.doc, replica.awareness, replica.level)
      hooks.status(live ? "" : "offline")
    }
    return leave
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
          // Nothing of a closed editor's is left to send.
          if (away) stop()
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
          unsynced = false
        }
        if (away) {
          // Sent, or no longer allowed to edit. Give the server a moment to
          // take the frame before the close reaches it.
          finishing = setTimeout(stop, 2000)
          return
        }
        if (previous !== level) {
          hooks.reset()
          hooks.ready(doc, awareness, level)
        }
        awareness.setLocalStateField("user", identity())
      } else {
        if (away) return stop()
        const doc = new Y.Doc()
        Y.applyUpdate(doc, payload)
        live = true
        replica = bindReplica(doc, level, () => live, send)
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
      clearTimeout(finishing)
      live = false
      if (code === 4404) {
        const told = hooks
        stop()
        told.status("missing")
        return
      }
      if (code === 1007 || code === 1009) {
        blocked = true
        hooks.blocked?.()
        const why =
          code === 1009
            ? "The update was too large. Docs allow 512 KiB of Markdown and 4 MiB per Yjs update."
            : "The server rejected invalid presence data."
        hooks.status(`${why} Copy any unsaved text before reloading.`)
        if (away) stop()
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
  return leave
}
