import type { DocAccess, DocLevel } from "./doc-access.ts"
import { DocError, type DocStore } from "./docs.ts"

export const frameUpdate = 0
export const frameAwareness = 1

export interface DocSocketData {
  readonly doc: string
  readonly caller: string
  // Bun can deliver a message or a close while the initial database read is pending.
  ready?: Promise<void>
  editor?: boolean
  pending?: Array<{ revision: number; frame: Uint8Array }>
}

export interface DocSocketLike {
  readonly data: DocSocketData
  send(message: string | Uint8Array): unknown
  close(code?: number, reason?: string): unknown
}

const framed = (tag: number, payload: Uint8Array) => {
  const out = new Uint8Array(payload.byteLength + 1)
  out[0] = tag
  out.set(payload, 1)
  return out
}

const canEdit = (level: DocLevel) => level === "edit" || level === "manage"

export class DocSockets {
  private readonly peers = new Map<string, Set<DocSocketLike>>()

  constructor(
    private readonly docs: DocStore,
    private readonly access: DocAccess,
  ) {
    docs.onChange((id, { origin, revision, update, source }) => {
      const peers = this.peers.get(id)
      if (!peers) return
      if (origin === "delete") {
        for (const peer of peers) peer.close(4404, "no such doc")
        return
      }
      if (!update) return
      const frame = framed(frameUpdate, update)
      for (const peer of peers) {
        if (peer === source) continue
        if (this.level(peer) === "none") peer.close(4404, "no such doc")
        else if (peer.data.pending) peer.data.pending.push({ revision, frame })
        else peer.send(frame)
      }
    })
  }

  private level({ data }: DocSocketLike) {
    return this.access.levelOf(data.caller, data.doc)
  }

  open(socket: DocSocketLike) {
    socket.data.ready = this.join(socket)
    return socket.data.ready
  }

  private async join(socket: DocSocketLike) {
    const { data } = socket
    const level = this.level(socket)
    if (level === "none") {
      socket.close(4404, "no such doc")
      return
    }
    let peers = this.peers.get(data.doc)
    if (!peers) this.peers.set(data.doc, (peers = new Set()))
    // Subscribe before reading so no update can fall between the snapshot and hello.
    data.pending = []
    peers.add(socket)
    try {
      const { revision, state } = await this.docs.connect(data.doc, canEdit(level))
      data.editor = canEdit(level)
      if (this.level(socket) !== level) {
        socket.close(4403, "access changed")
        return
      }
      socket.send(JSON.stringify({ type: "hello", level, revision }))
      socket.send(framed(frameUpdate, state))
      for (const change of data.pending) if (change.revision > revision) socket.send(change.frame)
      delete data.pending
    } catch (error) {
      if (error instanceof DocError && error.status === 404) socket.close(4404, "no such doc")
      else socket.close(1011, "could not open doc")
    }
  }

  async message(socket: DocSocketLike, message: string | ArrayBuffer | Uint8Array) {
    if (typeof message === "string" || !message.byteLength) return
    const { data } = socket
    await data.ready
    if (data.editor === undefined || data.pending) return
    const level = this.level(socket)
    if (level === "none") {
      socket.close(4404, "no such doc")
      return
    }
    const bytes = message instanceof Uint8Array ? message : new Uint8Array(message)
    if (bytes[0] === frameAwareness) {
      for (const peer of this.peers.get(data.doc) ?? []) {
        if (peer !== socket && !peer.data.pending && this.level(peer) !== "none") peer.send(bytes)
      }
      return
    }
    if (bytes[0] !== frameUpdate) return
    const refuse = (reason: string) => {
      socket.send(JSON.stringify({ type: "refused", reason }))
    }
    if (!canEdit(level)) return refuse("you may only view this doc")
    try {
      await this.docs.apply(data.doc, bytes.subarray(1), data.caller, socket)
    } catch (error) {
      refuse(error instanceof DocError ? error.message : "the change was not kept")
    }
  }

  async close(socket: DocSocketLike) {
    const { data } = socket
    await data.ready
    const peers = this.peers.get(data.doc)
    if (!peers?.delete(socket)) return
    if (!peers.size) this.peers.delete(data.doc)
    if (data.editor !== undefined) {
      await this.docs.leave(data.doc, data.editor).catch(() => console.error("Doc leave failed"))
    }
  }
}
