// Which agents' asks the person has on screen in throne: an agent's page with
// its side area showing the Asks tab, in a browser tab that is visible. Each
// page that shows them says so (`POST /api/agent-asks/viewed`) every
// `VIEW_BEAT_MS` and when it stops; a word lasts `VIEW_TTL_MS`, so a page that
// goes without a word (a closed laptop) stops counting. The throne mod reads it
// for its own terminal (`GET /api/agent-asks/mine/viewed`, a long poll) and
// keeps its ask band to one line while the asks are on screen here.
// Held in memory: it is about now, and a restart forgets it within a beat.

/** How often a page that shows a terminal's asks says so. */
export const VIEW_BEAT_MS = 20_000
/** How long one word counts. */
export const VIEW_TTL_MS = 45_000

/** The shape of a viewer's id: a page makes one up when it loads. */
const viewerRule = /^[A-Za-z0-9_-]{1,64}$/

export class AskViews {
  /** Per viewer: the terminal whose asks it shows, and until when. */
  private readonly seen = new Map<
    string,
    { terminal: string; until: number; timer: ReturnType<typeof setTimeout> }
  >()
  private readonly waiters = new Set<() => void>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A page shows `terminal`'s asks, or none (`null`). */
  mark(viewer: string, terminal: string | null): void {
    if (!viewerRule.test(viewer)) throw new Error("viewer is a page's own id")
    const before = this.seen.get(viewer)
    if (before) clearTimeout(before.timer)
    if (terminal === null) {
      this.seen.delete(viewer)
    } else {
      const timer = setTimeout(() => {
        if (this.seen.get(viewer)?.timer !== timer) return
        this.seen.delete(viewer)
        this.wake()
      }, VIEW_TTL_MS)
      timer.unref?.()
      this.seen.set(viewer, { terminal, until: this.now() + VIEW_TTL_MS, timer })
    }
    if (before?.terminal !== (terminal ?? undefined)) this.wake()
  }

  /** Whether any page shows this terminal's asks. */
  viewed(terminal: string): boolean {
    const now = this.now()
    for (const one of this.seen.values()) {
      if (one.terminal === terminal && one.until > now) return true
    }
    return false
  }

  /**
   * Whether this terminal's asks are on screen, once that differs from `known`
   * or `ms` pass, whichever is first.
   */
  async wait(terminal: string, known: boolean, ms: number, signal?: AbortSignal): Promise<boolean> {
    if (this.viewed(terminal) !== known || ms <= 0 || signal?.aborted) return this.viewed(terminal)
    const { promise, resolve } = Promise.withResolvers<void>()
    const check = () => {
      if (this.viewed(terminal) !== known) done()
    }
    const done = () => {
      clearTimeout(timer)
      this.waiters.delete(check)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    this.waiters.add(check)
    signal?.addEventListener("abort", done, { once: true })
    await promise
    return this.viewed(terminal)
  }

  private wake(): void {
    for (const check of this.waiters) check()
  }
}
