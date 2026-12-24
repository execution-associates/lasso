import type { Db } from "@throne/chat-server/pg"
import { stampGuestAwareness } from "@throne/docs"
import { DocError, docStateLimit, type DocStore } from "./docs.ts"
import { type DocSocketLike, type DocSockets, frameAwareness, frameUpdate } from "./docs-socket.ts"
import { type Edge, emailPattern, recordViewers } from "./share-edge.ts"
import type { Config } from "./shares.ts"

interface GuestFrame {
  viewers?: unknown
  type: string
  email: string
  level: string
  data: string
  id: string
  peer?: number
  clock: number
}

const stableMs = 60_000

// The outbound connection is a read-only local peer. Only a stamped frame
// from its authenticated counterpart can take the separate guest write path.
export class DocShareLink {
  viewers: string[] = []
  private ws: WebSocket | undefined
  private peer: DocSocketLike | undefined
  private retry?: ReturnType<typeof setTimeout>
  private failures = 0
  get generation() {
    return this.target.generation
  }
  constructor(
    private target: { slug: string; id: string; generation?: string },
    private edge: Edge,
    private db: Db,
    private docs: DocStore,
    private sockets: DocSockets,
  ) {}

  close() {
    this.viewers = []
    clearTimeout(this.retry)
    const ws = this.ws
    this.ws = undefined
    ws?.close()
    if (this.peer) void this.sockets.close(this.peer)
    this.peer = undefined
  }
  connect() {
    this.close()
    if (!this.docs.writer) return
    const ws = (this.ws = this.edge.socket())
    let snapshot = true
    let peer: DocSocketLike = {
      data: { doc: this.target.id, caller: "share", relay: true },
      close: () => ws.close(),
      getBufferedAmount: () => ws.bufferedAmount,
      send: (message) => {
        if (typeof message === "string" || this.ws !== ws) return
        ws.send(
          JSON.stringify({ type: "doc", data: Buffer.from(message).toString("base64"), snapshot }),
        )
        snapshot = false
      },
    }
    // The DO has at most one unacknowledged edit. Keep a single pending
    // cursor per connection and one viewer list while a database write waits.
    const pending = new Map<number | "presence" | "edit", GuestFrame>()
    // Shares disconnects this link on access changes. Only cursor reads
    // use this cache. Writes always recheck the grant in the Doc queue.
    const grants = new Map<string, string>()
    let queue = Promise.resolve()
    let opened = 0
    ws.onopen = () => {
      if (this.ws !== ws) return
      opened = Date.now()
      this.peer = peer
      queue = this.sockets.open(peer).catch(() => ws.close())
    }
    ws.onmessage = (event) => {
      if (typeof event.data !== "string" || event.data.length > 6 * 1024 * 1024) return ws.close()
      let frame: GuestFrame
      try {
        frame = JSON.parse(event.data)
      } catch {
        return ws.close()
      }
      if (frame?.type !== "doc" && frame?.type !== "presence") return
      const key = frame.type === "presence" ? "presence" : (frame.peer ?? "edit")
      if (
        typeof key === "number" &&
        (!Number.isSafeInteger(key) ||
          key < 0 ||
          key > 0xffffffff ||
          typeof frame.data !== "string" ||
          frame.data.length > 22000)
      )
        return
      if (typeof key !== "number" && key !== "presence" && key !== "edit") return ws.close()
      const queued = pending.has(key)
      if (queued && key === "edit") return ws.close()
      if (
        !queued &&
        typeof key === "number" &&
        pending.size >= 512 &&
        !peer.data.presence?.published.has(key)
      )
        return
      pending.set(key, frame)
      if (queued) return
      queue = queue
        .then(async () => {
          const m = pending.get(key)!
          pending.delete(key)
          if (this.ws !== ws || peer.data.stopping) return
          if (m.type === "presence") {
            const viewers = await recordViewers(this.db, this.target.slug, m.viewers)
            if (this.ws === ws) this.viewers = viewers
            return
          }
          const ok = await this.receive(m, peer, grants)
          if (this.ws !== ws || ok === undefined) return
          ws.send(JSON.stringify({ type: "docAck", id: m.id, ok }))
          // A guest's edit that went all the way through is remote progress.
          if (ok) this.failures = 0
          else {
            // Rejoin through the normal snapshot + pending delta barrier.
            await this.sockets.close(peer)
            if (this.ws !== ws) return
            this.peer = peer = {
              ...peer,
              data: { doc: this.target.id, caller: "share", relay: true },
            }
            snapshot = true
            await this.sockets.open(peer)
          }
        })
        .catch(() => ws.close())
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.close()
      // Sending throne's snapshot proves nothing: a Worker can accept the socket
      // and drop it at once. Only a connection that stayed up resets the backoff.
      if (opened && Date.now() - opened >= stableMs) this.failures = 0
      if (e.code !== 4000)
        this.retry = setTimeout(
          () => this.connect(),
          Math.min(30000, 500 * 2 ** this.failures++) * (0.5 + Math.random()),
        )
    }
  }
  private async allowed(email: string, level: string, peer: DocSocketLike) {
    const row = await this.db.get<{ config: string; role: string }>(
      `SELECT s.config,p.role FROM shares s JOIN share_people p ON p.slug=s.slug WHERE s.page='@docs' AND s.page_id=? AND s.slug=? AND s.status<>'deleting' AND p.email=?`,
      this.target.id,
      this.target.slug,
      email,
    )
    if (!row || peer.data.stopping || !emailPattern.test(email)) return false
    const config = JSON.parse(row.config) as Config
    return (
      (config.visibility === "people" || (level === "view" && config.visibility === "public")) &&
      row.role === level &&
      config.people[email] === level
    )
  }
  private async receive(m: GuestFrame, peer: DocSocketLike, grants: Map<string, string>) {
    if (typeof m.data !== "string" || typeof m.email !== "string" || typeof m.id !== "string")
      return false
    const bytes = Buffer.from(m.data, "base64")
    if (bytes.length < 2 || bytes.length > docStateLimit + 1 || bytes.toString("base64") !== m.data)
      return false
    const payload = bytes.subarray(1)
    if (bytes[0] === frameAwareness) {
      if (
        (m.level !== "edit" && m.level !== "view") ||
        typeof m.peer !== "number" ||
        !Number.isSafeInteger(m.peer) ||
        m.peer < 0 ||
        m.peer > 0xffffffff ||
        !Number.isSafeInteger(m.clock) ||
        m.clock < 1
      )
        return
      if (grants.get(m.email) !== m.level) {
        if (!(await this.allowed(m.email, m.level, peer))) return
        grants.set(m.email, m.level)
      }
      let cursor: Uint8Array
      try {
        cursor = stampGuestAwareness(payload, m.email, m.peer, m.clock)
      } catch {
        return
      }
      await this.sockets.message(peer, Buffer.concat([Buffer.from([frameAwareness]), cursor]))
      return
    }
    if (bytes[0] !== frameUpdate || m.level !== "edit") return false
    try {
      await this.docs.apply(
        this.target.id,
        payload,
        m.email,
        peer,
        () => this.allowed(m.email, m.level, peer),
        () => this.sockets.localClients(this.target.id),
      )
    } catch (error) {
      if (error instanceof DocError && error.status < 500 && error.status !== 429) return false
      throw error
    }
    await this.docs.persist(this.target.id)
    return true
  }
}
