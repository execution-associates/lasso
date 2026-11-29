// Panes other Claude Code mods draw, mirrored by the lasso mod (mod/hooks/panes.ts)
// so an agent's Chat can show them. Kept in memory, per session: the latest tree
// of each pane, gone when its mod closes it or after a day without a word.
// The tree is the mod's plain-data render tree, drawn read only by the UI.

export interface ModPane {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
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

  constructor(private readonly now: () => number = Date.now) {}

  /** A pane drawn (its tree) or closed (a null tree), as the mod sent it. */
  put(input: {
    session: string
    plugin: string
    requestId: string
    title: string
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
        tree: input.tree,
        at: this.now(),
      })
      // The oldest goes past the cap, so a mod opening panes in a loop is bounded.
      while (panes.size > MAX_PER_SESSION) {
        const oldest = [...panes.entries()].toSorted((a, b) => a[1].at - b[1].at)[0]
        if (oldest) panes.delete(oldest[0])
      }
    }
    if (panes.size === 0) this.sessions.delete(input.session)
    else this.sessions.set(input.session, panes)
  }

  /** A session's open panes, the most recently drawn first. */
  of(session: string): ReadonlyArray<ModPane> {
    this.sweep()
    return [...(this.sessions.get(session)?.values() ?? [])].toSorted((a, b) => b.at - a.at)
  }

  private sweep(): void {
    const before = this.now() - STALE_MS
    for (const [session, panes] of this.sessions) {
      for (const [key, pane] of panes) if (pane.at < before) panes.delete(key)
      if (panes.size === 0) this.sessions.delete(session)
    }
  }
}
