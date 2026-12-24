import { DocCursors } from "./doc-cursors.ts"
import {
  applyOwnerUpdate,
  applyGuestUpdate,
  claimGuestClients,
  stampGuestAwareness,
} from "@throne/docs"
import * as Y from "yjs"
import type { Guests } from "./guests.ts"

const maxUpdate = 4 * 1024 * 1024
const maxCursor = 16 * 1024
const backlog = 256
const chunk = 512 * 1024
const frame = (tag: number, payload: Uint8Array) => {
  const wire = new Uint8Array(payload.length + 1)
  wire[0] = tag
  wire.set(payload, 1)
  return wire
}
function encode(bytes: Uint8Array) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
function decode(text: string) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function replica(state: Uint8Array) {
  const doc = new Y.Doc()
  doc.getXmlFragment("rich")
  Y.applyUpdate(doc, state)
  return doc
}
/** True when `state` lacks an insertion or a deletion that `sent` has. */
function behind(state: Uint8Array, sent: Y.Doc) {
  const probe = replica(state)
  let changed = false
  probe.on("update", () => {
    changed = true
  })
  Y.applyUpdate(probe, Y.encodeStateAsUpdate(sent))
  probe.destroy()
  return changed
}
// Anonymous viewers of a public Doc must never learn an invited guest's
// address, so every name a guest sees there is a number tied to the socket.
export const guestName = (peer: number) => `Guest ${(peer % 900) + 100}`
/** Edits refused for each tab (origin), by edit id. */
type Refused = Map<string, string[]>

// The empty id holds a confirmed checkpoint. SQLite stores short confirmed
// deltas and a separate queue of speculative edits with their authors.
export class DocRoom {
  private readonly cursors: DocCursors
  private sql: SqlStorage
  private confirmed?: Y.Doc
  private current?: Y.Doc
  constructor(
    private ctx: DurableObjectState,
    private guests: Guests,
  ) {
    this.sql = ctx.storage.sql
    this.cursors = new DocCursors(ctx, (ws, payload, email, clock) => {
      const { level, peer } = ws.deserializeAttachment()
      // Throne stamps the authenticated address for the owner's editors itself.
      // Guests see addresses only among invited people, never on a public Doc.
      const shown =
        this.guests.config()?.visibility === "people"
          ? payload
          : stampGuestAwareness(payload, guestName(peer), peer, clock)
      this.broadcast(frame(1, shown), ws)
      const cursor = frame(1, payload)
      this.link()?.send(
        JSON.stringify({
          type: "doc",
          id: crypto.randomUUID(),
          email,
          level,
          peer,
          clock,
          data: encode(cursor),
        }),
      )
    })
    this.sql
      .exec(`CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY,email TEXT,size INTEGER,origin TEXT);
      CREATE TABLE IF NOT EXISTS chunks(id TEXT,part INTEGER,bytes BLOB,PRIMARY KEY(id,part));
      CREATE TABLE IF NOT EXISTS doc_deltas(bytes BLOB);
      CREATE TABLE IF NOT EXISTS clients(client INTEGER PRIMARY KEY,email TEXT)`)
    if (
      !this.sql
        .exec("PRAGMA table_info(edits)")
        .toArray()
        .some((c) => c.name === "origin")
    )
      this.sql.exec("ALTER TABLE edits ADD COLUMN origin TEXT")
    const state = this.read("")
    if (state.length) {
      this.confirmed = replica(state)
      for (const { bytes } of this.sql.exec<{ bytes: ArrayBuffer }>(
        "SELECT bytes FROM doc_deltas ORDER BY rowid",
      ))
        Y.applyUpdate(this.confirmed, new Uint8Array(bytes))
      // SQLite contains only accepted frames. Waking does not change the base
      // or permissions, so replay once without projecting each intermediate Doc.
      this.restore()
    }
  }
  private restore() {
    this.current = replica(Y.encodeStateAsUpdate(this.confirmed!))
    for (const { id } of this.pending()) Y.applyUpdate(this.current, this.read(id))
  }
  private checkpoint(state: Uint8Array) {
    this.save("", state)
    this.sql.exec("DELETE FROM doc_deltas")
  }
  private confirm(delta: Uint8Array) {
    Y.applyUpdate(this.confirmed!, delta)
    const { n, size } = this.sql
      .exec("SELECT count(*) n,coalesce(sum(length(bytes)),0) size FROM doc_deltas")
      .one()
    // Compact before a large delta would hit the per-row SQLite limit.
    if (Number(n) >= 127 || Number(size) + delta.length >= chunk)
      this.checkpoint(Y.encodeStateAsUpdate(this.confirmed!))
    else this.sql.exec("INSERT INTO doc_deltas(bytes) VALUES(?)", delta.slice().buffer)
  }
  // Each Yjs client ID belongs to the guest who first wrote under it. Every
  // other ID present in the state belongs to throne: the owner or an agent.
  private accept(doc: Y.Doc, update: Uint8Array, email: string) {
    const fresh = claimGuestClients(
      doc,
      update,
      email,
      (client) =>
        this.sql
          .exec<{ email: string }>("SELECT email FROM clients WHERE client=?", client)
          .toArray()[0]?.email,
    )
    applyGuestUpdate(doc, update)
    for (const client of fresh)
      this.sql.exec("INSERT OR IGNORE INTO clients VALUES(?,?)", client, email)
  }
  private edits = new Map<string, { at: number; left: number }>()
  private admit(email: string) {
    const at = Date.now()
    const previous = this.edits.get(email)
    // Allow one reconnect burst, then forty edits per second across all
    // connections for the same invite. Exhaustion preserves client retries.
    const available = previous
      ? Math.min(backlog, previous.left + Math.max(0, at - previous.at) / 25)
      : backlog
    if (available < 1) return false
    this.edits.set(email, { at, left: available - 1 })
    return true
  }
  private read(id: string) {
    const parts = this.sql
      .exec<{ bytes: ArrayBuffer }>("SELECT bytes FROM chunks WHERE id=? ORDER BY part", id)
      .toArray()
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.bytes.byteLength, 0))
    parts.forEach((part, i) => bytes.set(new Uint8Array(part.bytes), i * chunk))
    return bytes
  }
  private save(id: string, bytes: Uint8Array) {
    this.sql.exec("DELETE FROM chunks WHERE id=?", id)
    for (let i = 0; i < bytes.length; i += chunk)
      this.sql.exec(
        "INSERT INTO chunks VALUES(?,?,?)",
        id,
        i / chunk,
        bytes.slice(i, i + chunk).buffer,
      )
  }
  private forget(id: string) {
    this.sql.exec("DELETE FROM edits WHERE id=?", id)
    this.sql.exec("DELETE FROM chunks WHERE id=?", id)
  }
  private pending() {
    return this.sql
      .exec<{
        id: string
        email: string
        origin: string | null
      }>("SELECT id,email,origin FROM edits ORDER BY rowid")
      .toArray()
  }
  private link() {
    return this.ctx
      .getWebSockets("link")
      .find((s) => s.readyState === 1 && s.deserializeAttachment().synced)
  }
  private paused() {
    const { n, size } = this.sql.exec("SELECT count(*) n,sum(size) size FROM edits").one()
    return !this.current || Number(n) >= backlog || Number(size) >= maxUpdate
  }
  private status() {
    const message = JSON.stringify({ type: "status", paused: this.paused(), offline: !this.link() })
    this.each((s) => s.send(message))
  }
  private level(email: string, c = this.guests.config()) {
    return c?.visibility === "people" && c.people[email] === "edit" ? "edit" : "view"
  }
  private each(fn: (ws: WebSocket, who: string) => void) {
    const config = this.guests.config()
    for (const ws of this.ctx.getWebSockets("guest")) {
      if (ws.readyState !== 1) continue
      const a = ws.deserializeAttachment()
      const viewer = this.guests.viewer(a.session, config)
      if (!viewer || this.level(viewer.who, config) !== a.level) ws.close(4403, "Access changed")
      else fn(ws, viewer.who)
    }
  }
  private broadcast(bytes: Uint8Array, except?: WebSocket) {
    this.each((s) => {
      if (s !== except) s.send(bytes)
    })
  }
  // An edit queued without a tab still forces the resync, and tells no tab.
  private static refuse(refused: Refused, origin: string | null, id: string) {
    const tab = origin ?? ""
    refused.set(tab, [...(refused.get(tab) ?? []), id])
  }
  /** Every guest gets a fresh replica, once. A tab whose receipted edit was
   * refused is told which and discards its unreceipted frames, which may
   * depend on it. Every other tab, including the same guest's other tabs,
   * keeps its queue and retries. */
  private resync(refused: Refused) {
    this.each((s) => {
      const ids = refused.get(s.deserializeAttachment().origin)
      if (!ids) return s.close(1013, "Resyncing. Retry pending edits.")
      s.send(JSON.stringify({ type: "refused", ids }))
      s.close(4400, "Edits refused. Reload the confirmed document.")
    })
  }
  /** Replay the queue on a fresh replica and collect every edit that no longer
   * applies, including receipted edits that depended on a refused one. */
  private rebase(state: Uint8Array, refused: Refused = new Map()) {
    this.confirmed = replica(state)
    this.current = replica(state)
    const accepted: Uint8Array[] = []
    const config = this.guests.config()
    for (const { id, email, origin } of this.pending()) {
      try {
        if (this.level(email, config) !== "edit") throw Error("Access changed")
        const delta = this.read(id)
        this.accept(this.current, delta, email)
        accepted.push(delta)
      } catch {
        this.forget(id)
        DocRoom.refuse(refused, origin, id)
        this.current = replica(state)
        for (const delta of accepted) Y.applyUpdate(this.current, delta)
      }
    }
    return refused
  }
  access() {
    this.each(() => {})
    if (this.confirmed && this.pending().some((p) => this.level(p.email) !== "edit")) {
      // Revoked sockets have already closed. The rest resync after the replay.
      this.resync(this.rebase(Y.encodeStateAsUpdate(this.confirmed)))
      this.status()
    }
  }
  open(ws: WebSocket) {
    const a = ws.deserializeAttachment()
    if (a.kind === "link") return this.status()
    const viewer = this.guests.viewer(a.session)
    if (!viewer) return ws.close(4403)
    const level = this.level(viewer.who)
    ws.serializeAttachment({
      ...a,
      level,
      peer: crypto.getRandomValues(new Uint32Array(1))[0],
      origin: a.origin ?? crypto.randomUUID(),
      clock: 0,
      email: viewer.who,
    })
    ws.send(
      JSON.stringify({
        type: "hello",
        level,
        revision: 0,
        title: this.guests.config()!.title,
        name: viewer.who,
      }),
    )
    ws.send(JSON.stringify({ type: "status", paused: this.paused(), offline: !this.link() }))
    if (this.current) ws.send(frame(0, Y.encodeStateAsUpdate(this.current)))
  }
  close(ws: WebSocket) {
    if (ws.deserializeAttachment()?.kind === "link") this.status()
    else this.cursors.close(ws)
  }
  guest(ws: WebSocket, raw: string | ArrayBuffer) {
    const a = ws.deserializeAttachment()
    if (typeof raw === "string" || raw.byteLength < 2 || raw.byteLength > maxUpdate + 1)
      return ws.close(4400, "Invalid frame")
    const bytes = new Uint8Array(raw),
      payload = bytes.subarray(1)
    if (bytes[0] === 1) {
      if (a.email === "anonymous") return
      if (payload.length > maxCursor) return ws.close(4400, "Cursor too large")
      return this.cursors.queue(ws, payload, () => {
        const current = this.guests.viewer(a.session)
        if (!current || current.who !== a.email || this.level(current.who) !== a.level) {
          ws.close(4403, "Access changed")
          return false
        }
        return true
      })
    }
    const viewer = this.guests.viewer(a.session)
    if (!viewer || a.level !== this.level(viewer.who)) return ws.close(4403, "Access changed")
    const email = viewer.who
    if (bytes[0] !== 0) return ws.close(4400, "Unknown frame")
    if (a.level !== "edit") return ws.close(4403, "View only")
    // An edit can cross the pause notification in flight. A transient close
    // preserves it in the client's unreceipted queue until the room drains.
    if (this.paused() || !this.current) return ws.close(1013, "Reconnecting. Retry this edit.")
    if (!this.admit(email)) return ws.close(1013, "Typing too quickly. Retry this edit.")
    try {
      this.accept(this.current, payload, email)
    } catch {
      this.restore()
      return ws.close(4400, "Invalid document update")
    }
    const id = crypto.randomUUID()
    this.save(id, payload)
    this.sql.exec(
      "INSERT INTO edits(id,email,size,origin) VALUES(?,?,?,?)",
      id,
      email,
      payload.length,
      a.origin,
    )
    ws.send(JSON.stringify({ type: "received", id }))
    this.broadcast(bytes, ws)
    if (this.paused()) this.status()
    this.flush()
  }
  // Only one unconfirmed update travels upstream. An explicit refusal fences
  // dependent edits until throne supplies a fresh authoritative snapshot.
  private flush() {
    const ws = this.link()
    if (!ws) return
    const a = ws.deserializeAttachment()
    if (a.inflight) return
    const edit = this.pending()[0]
    if (!edit) return
    ws.serializeAttachment({ ...a, inflight: edit.id })
    ws.send(
      JSON.stringify({
        type: "doc",
        id: edit.id,
        email: edit.email,
        level: "edit",
        data: encode(frame(0, this.read(edit.id))),
      }),
    )
  }
  owner(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 6 * 1024 * 1024) return ws.close(1009)
    const a = ws.deserializeAttachment()
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return ws.close(1007)
    }
    if (m?.type === "docAck" && a.inflight && m.id === a.inflight) {
      const paused = this.paused()
      const refused = m.ok !== true ? this.pending().find((row) => row.id === m.id) : undefined
      const edit = this.read(m.id)
      this.forget(m.id)
      ws.serializeAttachment({ ...a, inflight: null, synced: m.ok === true })
      if (m.ok !== true) {
        // Finish the replay first: edits that built on the refused one fail
        // too, and each affected tab is closed once with what it lost.
        const lost: Refused = new Map()
        if (refused) DocRoom.refuse(lost, refused.origin, refused.id)
        if (this.confirmed) this.rebase(Y.encodeStateAsUpdate(this.confirmed), lost)
        this.resync(lost)
        return
      }
      if (edit.length && this.confirmed) this.confirm(edit)
      if (paused) this.status()
      return this.flush()
    }
    if (m?.type !== "doc" || typeof m.data !== "string") return
    let bytes
    try {
      bytes = decode(m.data)
    } catch {
      return ws.close(1007)
    }
    if (bytes[0] === 1 && bytes.length <= maxCursor + 1) return this.broadcast(bytes)
    if (bytes[0] !== 0 || bytes.length > maxUpdate + 1) return ws.close(1007)
    const payload = bytes.subarray(1)
    if (m.snapshot === true) {
      // Guests already hold everything confirmed. If throne lost some of it (an
      // owner edit relayed before a crash), merging would keep it for them
      // and not for anyone who joins later, so they all take fresh replicas.
      const regressed = !!this.confirmed && behind(payload, this.confirmed)
      const lost = this.rebase(payload)
      this.checkpoint(payload)
      ws.serializeAttachment({ ...a, synced: true, inflight: null })
      if (regressed || lost.size) this.resync(lost)
      else this.broadcast(bytes)
      this.status()
      this.flush()
    } else if (this.confirmed && this.current) {
      this.confirm(payload)
      applyOwnerUpdate(this.current, payload)
      this.broadcast(bytes)
    }
  }
}
