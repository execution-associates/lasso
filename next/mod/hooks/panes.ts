// Other mods' panes, mirrored to lasso, so its Chat shows them beside the
// conversation. The lasso mod is loaded first, so its `ui.render` hook on
// every plugin's Pane sits above the pane's own and sees the tree that plugin
// drew (`await next(e)`), as plain data. Each tree goes to lasso at most every
// 400 ms and only when it changed; a closed pane is sent as a removal. Lasso
// draws it read only: a mod has no way to press another plugin's Button.
/** Past this a tree is sent as its text alone, so one pane never floods lasso. */
export const MAX_TREE = 256 * 1024
const QUIET_MS = 400

export interface PaneMirror {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
  /** The drawn tree, or null for a closed pane. */
  readonly tree: unknown
}

/** A tree's visible text, in order: what a tree too large to send becomes. */
export function treeText(node: unknown, out: Array<string> = []): Array<string> {
  if (typeof node === "string") out.push(node)
  else if (node && typeof node === "object") {
    const element = node as { props?: Record<string, unknown>; children?: unknown }
    for (const key of ["label", "text", "source", "alt"]) {
      const value = element.props?.[key]
      if (typeof value === "string") out.push(value)
    }
    if (Array.isArray(element.children)) for (const child of element.children) treeText(child, out)
  }
  return out
}

/** The body sent for a pane: its tree, or its text when the tree is too large. */
export function paneBody(session: string, pane: PaneMirror): string {
  const whole = JSON.stringify({ session, ...pane })
  if (whole.length <= MAX_TREE) return whole
  const text = treeText(pane.tree)
    .join("\n")
    .slice(0, MAX_TREE / 2)
  return JSON.stringify({
    session,
    ...pane,
    tree: { type: "Text", props: {}, children: [text] },
  })
}

/** What is waiting to be sent, and what was last sent, per pane (`plugin` NUL `requestId`). */
export interface PaneQueue {
  readonly waiting: Map<string, PaneMirror>
  readonly sent: Map<string, string>
}

export const paneQueue = (): PaneQueue => ({ waiting: new Map(), sent: new Map() })

export const paneKey = (pane: Pick<PaneMirror, "plugin" | "requestId">) =>
  `${pane.plugin}\u0000${pane.requestId}`

/** Queues a pane; true when a send must be scheduled (none is waiting for it yet). */
export function queuePane(queue: PaneQueue, pane: PaneMirror): boolean {
  const key = paneKey(pane)
  const scheduled = queue.waiting.has(key)
  queue.waiting.set(key, pane)
  return !scheduled
}

/** Takes a pane's latest for sending: its body, or null when it is unchanged. */
export function takePane(queue: PaneQueue, key: string, session: string): string | null {
  const pane = queue.waiting.get(key)
  queue.waiting.delete(key)
  if (!pane) return null
  const body = paneBody(session, pane)
  if (queue.sent.get(key) === body) return null
  if (pane.tree === null) queue.sent.delete(key)
  else queue.sent.set(key, body)
  return body
}

export const QUIET = QUIET_MS
