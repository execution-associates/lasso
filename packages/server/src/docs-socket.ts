import {
  validPresence,
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "@lasso/docs"
import * as Y from "yjs"
import type { DocAccess, DocLevel } from "./doc-access.ts"
import { DocError, docStateLimit, type DocStore } from "./docs.ts"

export const frameUpdate = 0
export const frameAwareness = 1
export const awarenessLimit = 16 * 1024
export const awarenessRate = 60

export interface DocSocketData {
  readonly doc: string
  readonly caller: string
  readonly relay?: boolean
  // Bun can deliver a message or a close while the initial database read is pending.
  ready?: Promise<void>
  editor?: boolean
  session?: symbol
  pending?: Array<{ revision: number; frame: Uint8Array }>
  pendingBytes?: number
  presence?: { published: Set<number>; state: Awareness; since: number; count: number }
  stopping?: boolean
}
export interface DocSocketLike {
  readonly data: DocSocketData
  send(message: string | Uint8Array): unknown
  getBufferedAmount?(): number
  close(code?: number, reason?: string): unknown
}
const framed = (tag: number, payload: Uint8Array) => {
  const out = new Uint8Array(payload.byteLength + 1)
  out[0] = tag
  out.set(payload, 1)
  return out
}
const canEdit = (level: DocLevel) => level === "edit" || level === "manage"
function stop(peer: DocSocketLike, code: number, reason: string) {
  if (peer.data.stopping) return
  peer.data.stopping = true
  peer.close(code, reason)
}
// Bun returns -1 when it queues under pressure and 0 when it drops a frame.
// A new connection receives a fresh state, so no unbounded send queue is needed.
function send(peer: DocSocketLike, message: string | Uint8Array) {
  if (peer.data.stopping) return
  try {
    const result = peer.send(message)
    if (result === 0 || (peer.getBufferedAmount?.() ?? 0) > 2 * docStateLimit)
      stop(peer, 1013, "slow connection, reconnect")
  } catch {
    stop(peer, 1012, "send failed, reconnect")
  }
}
export class DocSockets {
  private readonly peers = new Map<string, Set<DocSocketLike>>()
  constructor(
    private readonly docs: DocStore,
    private readonly access: DocAccess,
  ) {
    docs.onChange((id, { origin, revision, update, source }) => {
      const peers = this.peers.get(id)
      if (!peers) return
      if (origin === "delete" || origin === "invalidate") {
        for (const peer of peers) {
          if (origin === "delete") stop(peer, 4404, "no such doc")
          else stop(peer, 1012, "document changed on another server, reconnect")
        }
        return
      }
      if (!update) return
      const frame = framed(frameUpdate, update)
      for (const peer of peers) {
        if (peer === source || peer.data.stopping) continue
        if (this.level(peer) === "none") stop(peer, 4404, "no such doc")
        else if (peer.data.pending) {
          peer.data.pendingBytes = (peer.data.pendingBytes ?? 0) + frame.length
          if (peer.data.pendingBytes > docStateLimit + 1)
            stop(peer, 1013, "initial sync overflow, reconnect")
          else peer.data.pending.push({ revision, frame })
        } else send(peer, frame)
      }
    })
  }
  private level({ data }: DocSocketLike) {
    if (data.relay) return "view"
    const level = this.access.levelOf(data.caller, data.doc)
    return !this.docs.writer && canEdit(level) ? "view" : level
  }
  /** Awareness IDs of local editors, which equal their Yjs client IDs. */
  localClients(doc: string) {
    const ids = new Set<number>()
    for (const peer of this.peers.get(doc) ?? [])
      if (!peer.data.relay) for (const id of peer.data.presence?.published ?? []) ids.add(id)
    return ids
  }
  open(socket: DocSocketLike) {
    socket.data.ready = this.join(socket)
    return socket.data.ready
  }
  private async join(socket: DocSocketLike) {
    const { data } = socket
    const level = this.level(socket)
    if (level === "none") {
      stop(socket, 4404, "no such doc")
      return
    }
    let peers = this.peers.get(data.doc)
    if (!peers) this.peers.set(data.doc, (peers = new Set()))
    // Subscribe before reading so no update can fall between the snapshot and hello.
    data.pending = []
    peers.add(socket)
    try {
      const { revision, state, session } = await this.docs.connect(data.doc, canEdit(level))
      data.session = session
      data.editor = canEdit(level)
      if (this.level(socket) !== level) {
        stop(socket, 4403, "access changed")
        return
      }
      send(socket, JSON.stringify({ type: "hello", level, revision }))
      send(socket, framed(frameUpdate, state))
      for (const change of data.pending) if (change.revision > revision) send(socket, change.frame)
      delete data.pending
      for (const other of peers) {
        const cached = other.data.presence?.state
        if (cached?.states.size && !other.data.stopping && this.level(other) !== "none") {
          send(
            socket,
            framed(frameAwareness, encodeAwarenessUpdate(cached, [...cached.states.keys()])),
          )
        }
      }
    } catch (error) {
      if (error instanceof DocError && error.status === 404) stop(socket, 4404, "no such doc")
      else stop(socket, 1012, "Doc temporarily unavailable, reconnect")
    }
  }
  private presence(socket: DocSocketLike, payload: Uint8Array) {
    if (payload.length > awarenessLimit) return stop(socket, 1009, "awareness frame too large")
    const { data } = socket
    const now = Date.now()
    if (!data.presence) {
      const state = new Awareness(new Y.Doc())
      state.setLocalState(null)
      // Each socket owns an independent clock map. Re-encode only accepted
      // updates, including the protocol's expiry and disconnect tombstones.
      const published = new Set<number>()
      data.presence = { state, published, since: now, count: 0 }
      state.on(
        "update",
        ({
          added,
          updated,
          removed,
        }: {
          added: number[]
          updated: number[]
          removed: number[]
        }) => {
          const ids = [
            ...new Set([...added, ...updated, ...removed.filter((id) => published.has(id))]),
          ]
          if (!ids.length) return
          const peers = this.peers.get(data.doc)
          if (!peers) return
          if (added.length || updated.length) {
            if ([...state.states.values()].some((value) => !validPresence(value)))
              return stop(socket, 1007, "invalid awareness state")
            if (
              state.meta.size > (data.relay ? 1025 : 9) ||
              (!data.relay &&
                encodeAwarenessUpdate(state, [...state.states.keys()]).length > awarenessLimit)
            )
              return stop(socket, 1009, "too much awareness state")
            // Set order is connection order. The newer stream owns the ID,
            // even when an older stream delivers a delayed packet. Forget the
            // old entry silently so close cannot erase the replacement cursor.
            let older = true
            for (const peer of peers) {
              if (peer === socket) {
                older = false
                continue
              }
              const other = peer.data.presence?.state
              if (!other) continue
              for (const id of [...added, ...updated]) {
                if (!other.states.has(id)) continue
                const displaced = older ? other : state
                displaced.states.delete(id)
                if (older) peer.data.presence?.published.delete(id)
                else published.delete(id)
                if (!displaced.states.size)
                  stop(older ? peer : socket, 1000, "presence moved to newer connection")
              }
            }
          }
          const accepted = ids.filter((id) => state.states.has(id) || removed.includes(id))
          if (!accepted.length) return
          for (const id of accepted) {
            if (state.states.has(id)) published.add(id)
            else published.delete(id)
          }
          const frame = framed(frameAwareness, encodeAwarenessUpdate(state, accepted))
          // The DO assigns a fresh id to every socket. A departure is final,
          // so retain no relay clock after serializing its tombstone.
          if (data.relay) for (const id of removed) state.meta.delete(id)
          for (const peer of peers) {
            if (peer !== socket && !peer.data.pending && this.level(peer) !== "none")
              send(peer, frame)
          }
        },
      )
    }
    const presence = data.presence
    if (now - presence.since >= 1000) {
      presence.since = now
      presence.count = 0
    }
    if (!data.relay && ++presence.count > awarenessRate) return
    try {
      applyAwarenessUpdate(presence.state, payload, socket)
      // A coalesced departure can be the first frame for this id. Yjs
      // records a clock without emitting a removal event in that case.
      if (data.relay && presence.state.meta.size > presence.state.states.size + 1) {
        for (const id of presence.state.meta.keys())
          if (id !== presence.state.clientID && !presence.state.states.has(id))
            presence.state.meta.delete(id)
      }
      if (presence.state.meta.size > (data.relay ? 1025 : 9))
        stop(socket, 1009, "too many awareness clients")
    } catch {
      stop(socket, 1007, "invalid awareness frame")
    }
  }
  async message(socket: DocSocketLike, message: string | ArrayBuffer | Uint8Array) {
    // Bun's maxPayloadLength is shared with CDP and terminal sockets. Enforce
    // the narrower Docs cap here before awaiting a pending database read.
    if (
      (typeof message === "string" ? Buffer.byteLength(message) : message.byteLength) >
      docStateLimit + 1
    )
      return stop(socket, 1009, "Doc frame too large")
    if (typeof message === "string" || !message.byteLength) return
    const { data } = socket
    await data.ready
    if (data.stopping || data.editor === undefined || data.pending) return
    const level = this.level(socket)
    if (level === "none") {
      stop(socket, 4404, "no such doc")
      return
    }
    const bytes = message instanceof Uint8Array ? message : new Uint8Array(message)
    if (bytes[0] === frameAwareness) return this.presence(socket, bytes.subarray(1))
    if (bytes[0] !== frameUpdate) return
    const refuse = (reason: string) => {
      send(socket, JSON.stringify({ type: "refused", reason }))
    }
    if (!this.docs.writer)
      return refuse("Docs are read-only on this server. Edit on the database owner.")
    if (!canEdit(level)) return refuse("you may only view this doc")
    try {
      await this.docs.apply(data.doc, bytes.subarray(1), data.caller, socket)
    } catch (error) {
      if (error instanceof DocError && error.status === 404)
        return stop(socket, 4404, "no such doc")
      if (!(error instanceof DocError) || error.status >= 500 || error.status === 429)
        return stop(socket, 1012, "Doc temporarily unavailable, reconnect")
      refuse(error.message)
    }
  }
  async close(socket: DocSocketLike) {
    const { data } = socket
    data.stopping = true
    await data.ready
    const peers = this.peers.get(data.doc)
    if (!peers?.delete(socket)) return
    if (!peers.size) this.peers.delete(data.doc)
    if (data.presence) {
      const { state } = data.presence
      removeAwarenessStates(state, [...state.states.keys()], socket)
      state.doc.destroy()
      delete data.presence
    }
    if (data.editor !== undefined) {
      await this.docs
        .leave(data.doc, data.editor, data.session)
        .catch(() => console.error("Doc leave failed"))
    }
  }
}
