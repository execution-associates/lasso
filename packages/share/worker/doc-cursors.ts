import { stampGuestAwareness } from "@throne/docs"

// A single Y-protocols awareness entry with a null state. Stamping replaces
// both placeholder numbers with the connection's server-side peer and clock.
const removed = new Uint8Array([1, 0, 0, 4, 110, 117, 108, 108])

export class DocCursors {
  private pending = new Map<WebSocket, Uint8Array>()
  constructor(
    private ctx: DurableObjectState,
    private publish: (ws: WebSocket, payload: Uint8Array, email: string, clock: number) => void,
  ) {}
  queue(ws: WebSocket, payload: Uint8Array, active: () => boolean) {
    const scheduled = this.pending.has(ws)
    this.pending.set(ws, payload)
    if (scheduled) return
    this.ctx.waitUntil(
      new Promise<void>((resolve) => setTimeout(resolve, 40)).then(() => {
        const latest = this.pending.get(ws)
        this.pending.delete(ws)
        if (!latest || ws.readyState !== 1 || !active()) return
        const a = ws.deserializeAttachment(),
          clock = a.clock + 1
        let cursor
        try {
          cursor = stampGuestAwareness(latest, a.email, a.peer, clock)
        } catch {
          return ws.close(4400, "Invalid cursor")
        }
        ws.serializeAttachment({ ...a, clock })
        this.publish(ws, cursor, a.email, clock)
      }),
    )
  }
  close(ws: WebSocket) {
    this.pending.delete(ws)
    const a = ws.deserializeAttachment()
    if (!a?.clock || !a.email) return
    const clock = a.clock + 1
    this.publish(ws, stampGuestAwareness(removed, a.email, a.peer, clock), a.email, clock)
  }
}
