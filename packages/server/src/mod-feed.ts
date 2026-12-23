// /ws/mods?t=<address>: what mods draw in one terminal's session, pushed to an open
// Chat (mod-panes.ts): its panes, an animation's frames, and the slash commands it
// takes. A terminal's session changes under it (/clear, a resume), so it is looked
// up again as the socket stays open.
import type { ModNews, ModPanes } from "./mod-panes.ts"

const RESOLVE_MS = 2000
/** Past this much unsent, a slow viewer misses frames: the next drawing sets it right. */
const BEHIND = 512 * 1024

export interface ModFeedData {
  readonly modsOf: string
  stop?: (() => void) | undefined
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
    const send = (news: ModNews) => {
      if (ws.readyState !== 1) return
      if (news.type === "frame" && ws.getBufferedAmount() > BEHIND) return
      ws.send(JSON.stringify(news))
    }
    const resolve = async () => {
      const found = await sessionOf(ws.data.modsOf).catch(() => undefined)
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
    void resolve()
  },
  close(ws: FeedSocket): void {
    ws.data.stop?.()
  },
})
