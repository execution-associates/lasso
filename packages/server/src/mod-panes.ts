// Panes other Claude Code mods draw, and what they draw at the prompt (a companion, a
// meter), mirrored by the throne mod (mod/hooks/panes.ts) so an agent's Chat can show them. Kept in memory, per session: the latest tree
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

/** A keyed picture's next source, in the drawing `plugin` and `requestId` name. */
export interface ModFrame {
  readonly plugin: string
  readonly requestId: string
  readonly key: string
  readonly png: string
}

export interface ModCommand {
  readonly name: string
  readonly description: string
  readonly source: string
}

export type ModNews =
  | { readonly type: "panes"; readonly panes: ReadonlyArray<ModPane> }
  | ({ readonly type: "frame" } & ModFrame)
  | { readonly type: "commands"; readonly commands: ReadonlyArray<ModCommand> }

const MAX_COMMANDS = 1000
const MAX_SESSIONS = 200
const PNG = /^iVBORw0KGgo[\w+/]+=*$/
const MAX_BODY = 300 * 1024
const MAX_PER_SESSION = 20
const STALE_MS = 24 * 60 * 60 * 1000
const word = /^[\w.:@/-]{1,200}$/

/** Puts a frame in the image it is for; false when the tree has none by its key. */
function swapPicture(node: unknown, frame: ModFrame): boolean {
  if (!node || typeof node !== "object") return false
  const element = node as {
    type?: unknown
    props?: Record<string, unknown>
    children?: ReadonlyArray<unknown>
  }
  if (element.type === "Image" && element.props?.key === frame.key) {
    element.props.source = { png: frame.png }
    return true
  }
  return (
    Array.isArray(element.children) && element.children.some((child) => swapPicture(child, frame))
  )
}

export class ModPaneError extends Error {}

export class ModPanes {
  private readonly sessions = new Map<string, Map<string, ModPane>>()
  /** This throne's run: what it was told is gone in the next, so a mod that sees another tells it all again. */
  readonly run = crypto.randomUUID()
  private readonly offered = new Map<string, ReadonlyArray<ModCommand>>()
  private readonly watchers = new Map<string, Set<(news: ModNews) => void>>()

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
      if (!word.test(value)) throw new ModPaneError(`${name} is not a name throne keeps`)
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
    this.tell(input.session, { type: "panes", panes: this.of(input.session) })
  }

  /**
   * The next picture of an image already drawn: kept in its drawing, so who looks
   * later or redraws sees where the animation is, and passed on. One whose image
   * is not in the drawing is late, and dropped.
   */
  frame(session: string, frame: ModFrame): void {
    if (!PNG.test(frame.png) || frame.png.length > MAX_BODY)
      throw new ModPaneError("a frame is a PNG's bytes")
    const pane = this.sessions.get(session)?.get(`${frame.plugin}\u0000${frame.requestId}`)
    if (pane && swapPicture(pane.tree, frame)) this.tell(session, { type: "frame", ...frame })
  }

  /** The slash commands a session takes, as its own menu lists them. */
  setCommands(session: string, commands: ReadonlyArray<ModCommand>): void {
    if (!word.test(session)) throw new ModPaneError("session is not a name throne keeps")
    // The latest told goes last, so the cap drops who has been quiet longest.
    this.offered.delete(session)
    this.offered.set(
      session,
      commands.slice(0, MAX_COMMANDS).map(({ name, description, source }) => ({
        name: name.slice(0, 200),
        description: description.slice(0, 200),
        source,
      })),
    )
    while (this.offered.size > MAX_SESSIONS) {
      const oldest = this.offered.keys().next().value
      if (oldest === undefined) break
      this.offered.delete(oldest)
    }
    this.tell(session, { type: "commands", commands: this.offered.get(session) ?? [] })
  }

  commandsOf(session: string): ReadonlyArray<ModCommand> {
    return this.offered.get(session) ?? []
  }

  /** Follows a session: what it has now, then each change. Answers how to stop. */
  watch(session: string, listener: (news: ModNews) => void): () => void {
    const listeners = this.watchers.get(session) ?? new Set()
    listeners.add(listener)
    this.watchers.set(session, listeners)
    listener({ type: "panes", panes: this.of(session) })
    listener({ type: "commands", commands: this.commandsOf(session) })
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && this.watchers.get(session) === listeners)
        this.watchers.delete(session)
    }
  }

  /** Whether anyone looks at the session: the mod sends an animation's frames only then. */
  watched(session: string): boolean {
    return this.watchers.has(session)
  }

  private tell(session: string, news: ModNews): void {
    for (const listener of this.watchers.get(session) ?? []) listener(news)
  }

  /** A session's open panes, the most recently drawn first. */
  of(session: string): ReadonlyArray<ModPane> {
    this.sweep()
    return [...(this.sessions.get(session)?.values() ?? [])].toSorted((a, b) => b.at - a.at)
  }

  private keep(session: string, panes: Map<string, ModPane>): void {
    if (panes.size === 0) this.sessions.delete(session)
    else this.sessions.set(session, panes)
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
