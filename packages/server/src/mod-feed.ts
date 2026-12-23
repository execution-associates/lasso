// /ws/mods?t=<address>: what mods draw in one terminal's session, pushed to an open
// Chat (mod-panes.ts): its panes, an animation's frames, and the slash commands it
// takes. A terminal's session changes under it (/clear, a resume), so it is looked
// up again as the socket stays open.
import type { ModNews, ModPanes } from "./mod-panes.ts"

const RESOLVE_MS = 2000
/** Past this much unsent, a slow viewer is told nothing more until it has caught up, then all of it as it stands. */
const BEHIND = 512 * 1024

export interface ModFeedData {
  readonly modsOf: string
  stop?: (() => void) | undefined
  /** Tells a viewer that fell behind how things stand now. */
  caughtUp?: (() => void) | undefined
}

interface FeedSocket {
  readonly data: ModFeedData
  readonly readyState: number
  send(text: string): unknown
  getBufferedAmount(): number
}

export const modFeed = (
  panes: ModPanes,
  sessionOf: (address: string) => Promise<{ readonly id: string } | undefined>,
) => ({
  open(ws: FeedSocket): void {
    let session: string | undefined
    let unwatch: (() => void) | undefined
    let stopped = false
    let behind = false
    let looking = false
    const send = (news: ModNews) => {
      if (ws.readyState !== 1) return
      if (behind || ws.getBufferedAmount() > BEHIND) {
        behind = true
        return
      }
      ws.send(JSON.stringify(news))
    }
    const resolve = async () => {
      // One look at a time: a slow machine's older answer never lands over a newer one.
      if (looking) return
      looking = true
      const found = await sessionOf(ws.data.modsOf).catch(() => undefined)
      looking = false
      if (stopped || !found || found.id === session) return
      session = found.id
      unwatch?.()
      unwatch = panes.watch(session, send)
    }
    const timer = setInterval(() => void resolve(), RESOLVE_MS)
    ws.data.stop = () => {
      stopped = true
      clearInterval(timer)
      unwatch?.()
    }
    ws.data.caughtUp = () => {
      if (!behind || stopped || session === undefined) return
      behind = false
      send({ type: "panes", panes: panes.of(session) })
      send({ type: "commands", commands: panes.commandsOf(session) })
    }
    void resolve()
  },
  drain(ws: FeedSocket): void {
    ws.data.caughtUp?.()
  },
  close(ws: FeedSocket): void {
    ws.data.stop?.()
  },
})
