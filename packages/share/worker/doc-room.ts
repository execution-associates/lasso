import { stampGuestAwareness, validateGuestUpdate } from "@lasso/docs"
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

// The empty id is the last confirmed state. Keep each speculative edit separately
// until lasso commits it, so replay preserves attribution even across hibernation.
export class DocRoom {
  private sql: SqlStorage
  private confirmed?: Y.Doc
  private current?: Y.Doc
  constructor(
    private ctx: DurableObjectState,
    private guests: Guests,
  ) {
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS edits(id TEXT PRIMARY KEY,email TEXT,size INTEGER);
      CREATE TABLE IF NOT EXISTS chunks(id TEXT,part INTEGER,bytes BLOB,PRIMARY KEY(id,part))`)
    const state = this.read("")
    if (state.length) this.rebase(state)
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
      .exec<{ id: string; email: string }>("SELECT id,email FROM edits ORDER BY rowid")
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
  private level(email: string) {
    const c = this.guests.config()
    return c?.visibility === "people" && c.people[email] === "edit" ? "edit" : "view"
  }
  private each(fn: (ws: WebSocket) => void) {
    for (const ws of this.ctx.getWebSockets("guest")) {
      if (ws.readyState !== 1) continue
      const a = ws.deserializeAttachment()
      const viewer = this.guests.viewer(a.session)
      if (!viewer || this.level(viewer.who) !== a.level) ws.close(4403, "Access changed")
      else fn(ws)
    }
  }
  private broadcast(bytes: Uint8Array, except?: WebSocket) {
    this.each((s) => {
      if (s !== except) s.send(bytes)
    })
  }
  private reset() {
    this.each((s) => s.close(4400, "Edits refused. Reload the confirmed document."))
  }
  private rebase(state: Uint8Array) {
    const doc = new Y.Doc()
    doc.getXmlFragment("rich")
    Y.applyUpdate(doc, state)
    this.confirmed = doc
    this.current = doc
    let rejected = false
    for (const { id, email } of this.pending()) {
      try {
        if (this.level(email) !== "edit") throw Error("Access changed")
        this.current = validateGuestUpdate(this.current, this.read(id))
      } catch {
        this.forget(id)
        rejected = true
      }
    }
    if (rejected) this.reset()
  }
  access() {
    this.each(() => {})
    if (this.confirmed && this.pending().some((p) => this.level(p.email) !== "edit")) {
      this.rebase(Y.encodeStateAsUpdate(this.confirmed))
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
      clock: 0,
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
  }
  guest(ws: WebSocket, raw: string | ArrayBuffer) {
    const a = ws.deserializeAttachment()
    const viewer = this.guests.viewer(a.session)
    if (!viewer || a.level !== this.level(viewer.who)) return ws.close(4403, "Access changed")
    if (typeof raw === "string" || raw.byteLength < 2 || raw.byteLength > maxUpdate + 1)
      return ws.close(4400, "Invalid frame")
    const bytes = new Uint8Array(raw),
      payload = bytes.subarray(1),
      email = viewer.who
    if (bytes[0] === 1) {
      if (viewer.role === "anonymous") return
      if (payload.length > maxCursor) return ws.close(4400, "Cursor too large")
      const clock = a.clock + 1,
        peer = a.peer
      let cursor
      try {
        cursor = frame(1, stampGuestAwareness(payload, email, peer, clock))
      } catch {
        return ws.close(4400, "Invalid cursor")
      }
      if (cursor.length > maxCursor + 1) return ws.close(4400, "Cursor too large")
      ws.serializeAttachment({ ...a, clock })
      this.broadcast(cursor, ws)
      this.link()?.send(
        JSON.stringify({
          type: "doc",
          id: crypto.randomUUID(),
          email,
          level: a.level,
          peer,
          clock,
          data: encode(cursor),
        }),
      )
      return
    }
    if (bytes[0] !== 0) return ws.close(4400, "Unknown frame")
    if (a.level !== "edit") return ws.close(4403, "View only")
    // An edit can cross the pause notification in flight. A transient close
    // preserves it in the client's unreceipted queue until the room drains.
    if (this.paused() || !this.current) return ws.close(1013, "Reconnecting. Retry this edit.")
    let next
    try {
      next = validateGuestUpdate(this.current, payload)
    } catch {
      return ws.close(4400, "Invalid document update")
    }
    const id = crypto.randomUUID()
    this.save(id, payload)
    this.sql.exec("INSERT INTO edits VALUES(?,?,?)", id, email, payload.length)
    this.current = next
    ws.send(JSON.stringify({ type: "received" }))
    this.broadcast(bytes, ws)
    if (this.paused()) this.status()
    this.flush()
  }
  // Only one unconfirmed update travels upstream. An explicit refusal fences
  // dependent edits until lasso supplies a fresh authoritative snapshot.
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
        ...edit,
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
      const edit = this.read(m.id)
      this.forget(m.id)
      ws.serializeAttachment({ ...a, inflight: null, synced: m.ok === true })
      if (m.ok !== true) {
        this.reset()
        this.rebase(this.read(""))
        return
      }
      if (edit.length && this.confirmed) {
        Y.applyUpdate(this.confirmed, edit)
        this.save("", Y.encodeStateAsUpdate(this.confirmed))
      }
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
      this.rebase(payload)
      this.save("", payload)
      ws.serializeAttachment({ ...a, synced: true, inflight: null })
      this.broadcast(bytes)
      this.status()
      this.flush()
    } else if (this.confirmed && this.current) {
      Y.applyUpdate(this.confirmed, payload)
      if (this.current !== this.confirmed) Y.applyUpdate(this.current, payload)
      this.save("", Y.encodeStateAsUpdate(this.confirmed))
      this.broadcast(bytes)
    }
  }
}
