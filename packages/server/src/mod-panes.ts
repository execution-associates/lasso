// Panes other Claude Code mods draw, and what they draw at the prompt (a companion, a
// meter), mirrored by the lasso mod (mod/hooks/panes.ts) so an agent's Chat can show them. Kept in memory, per session: the latest tree
// of each pane, gone when its mod closes it or after a day without a word.
// The tree is the mod's plain-data render tree, drawn read only by the UI.

/** Where a mod drew it: a pane of its own, or beside or above the prompt. */
export type ModSlot = "pane" | "prompt"

export interface ModPane {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
  readonly slot: ModSlot
  readonly tree: unknown
  readonly at: number
}

const MAX_BODY = 300 * 1024
const MAX_PER_SESSION = 20
const STALE_MS = 24 * 60 * 60 * 1000
const word = /^[\w.:@/-]{1,200}$/

export class ModPaneError extends Error {}

export class ModPanes {
  private readonly sessions = new Map<string, Map<string, ModPane>>()
  /** When each session's panes last changed, never the same twice: what a poll names to be told nothing new. */
  private readonly changed = new Map<string, number>()
  private last = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** A pane drawn (its tree) or closed (a null tree), as the mod sent it. */
  put(input: {
    session: string
    plugin: string
    requestId: string
    title: string
    slot?: ModSlot | undefined
    tree: unknown
  }): void {
    for (const [name, value] of [
      ["session", input.session],
      ["plugin", input.plugin],
      ["requestId", input.requestId],
    ] as const) {
      if (!word.test(value)) throw new ModPaneError(`${name} is not a name lasso keeps`)
    }
    if (JSON.stringify(input.tree ?? null).length > MAX_BODY) {
      throw new ModPaneError("the pane's tree is too large")
    }
    this.sweep()
    const key = `${input.plugin}\u0000${input.requestId}`
    const panes = this.sessions.get(input.session) ?? new Map<string, ModPane>()
    if (input.tree === null || input.tree === undefined) panes.delete(key)
    else {
      panes.set(key, {
        plugin: input.plugin,
        requestId: input.requestId,
        title: input.title.slice(0, 200),
        slot: input.slot ?? "pane",
        tree: input.tree,
        at: this.now(),
      })
      // The oldest goes past the cap, so a mod opening panes in a loop is bounded.
      while (panes.size > MAX_PER_SESSION) {
        const oldest = [...panes.entries()].toSorted((a, b) => a[1].at - b[1].at)[0]
        if (oldest) panes.delete(oldest[0])
      }
    }
    this.keep(input.session, panes)
  }

  /** The session's revision: 0 while it has no panes. */
  revision(session: string): number {
    this.sweep()
    return this.changed.get(session) ?? 0
  }

  /** A session's open panes, the most recently drawn first. */
  of(session: string): ReadonlyArray<ModPane> {
    this.sweep()
    return [...(this.sessions.get(session)?.values() ?? [])].toSorted((a, b) => b.at - a.at)
  }

  private keep(session: string, panes: Map<string, ModPane>): void {
    if (panes.size === 0) {
      this.sessions.delete(session)
      this.changed.delete(session)
      return
    }
    this.last = Math.max(this.now(), this.last + 1)
    this.sessions.set(session, panes)
    this.changed.set(session, this.last)
  }

  private sweep(): void {
    const before = this.now() - STALE_MS
    for (const [session, panes] of this.sessions) {
      const stale = [...panes].filter(([, pane]) => pane.at < before)
      if (stale.length === 0) continue
      for (const [key] of stale) panes.delete(key)
      this.keep(session, panes)
    }
  }
}
