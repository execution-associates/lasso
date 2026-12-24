// Other mods' panes, and what they draw at the prompt (a companion, a meter),
// mirrored to throne, so its Chat shows them beside the conversation. The throne mod is loaded first, so its `ui.render` hook on
// every plugin's Pane sits above the pane's own and sees the tree that plugin
// drew (`await next(e)`), as plain data. Each tree goes to throne at most every
// 400 ms and only when it changed; a closed pane is sent as a removal. Throne
// draws it read only: a mod has no way to press another plugin's Button.
/** Past this a tree is sent as its text alone, so one pane never floods throne. */
export const MAX_TREE = 256 * 1024
const QUIET_MS = 400

export interface PaneMirror {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
  /** Where it was drawn; a pane when absent. */
  readonly slot?: "pane" | "prompt"
  /** The drawn tree, or null for a closed pane. */
  readonly tree: unknown
}

/** The places at the prompt a mod can draw in, by the component it hooks. */
export const PROMPT_SLOTS = ["BesidePrompt", "AbovePrompt"] as const

/**
 * What a mod drew at the prompt, to mirror: null for throne's own row (its asks
 * are in the Chat already) and Claude Code's own mods, which the Chat has no
 * use for. A mod that passes leaves the engine's empty answer, a removal here:
 * one narrow or wide enough moves from one slot to the other.
 */
export function promptPane(e: any, tree: any): PaneMirror | null {
  const plugin = e?.plugin
  if (typeof plugin !== "string" || plugin === "throne" || plugin.startsWith("cc-plugin-"))
    return null
  // A desktop or a phone attached to the session draws its own, without pictures.
  if (e.surface !== undefined && e.surface !== "terminal") return null
  const drew = tree && typeof tree === "object" && tree.type !== "engine"
  return {
    plugin,
    requestId: `prompt:${e.component}`,
    title: plugin,
    slot: "prompt",
    tree: drew ? tree : null,
  }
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

/** Takes a pane's latest for sending: its body, or null when throne has it already. */
export function takePane(queue: PaneQueue, key: string, session: string): string | null {
  const pane = queue.waiting.get(key)
  queue.waiting.delete(key)
  if (!pane) return null
  const body = paneBody(session, pane)
  if (queue.sent.get(key) === body) return null
  // Nothing to take away: a mod that passes at every draw is never sent.
  if (pane.slot === "prompt" && pane.tree === null && !queue.sent.has(key)) return null
  if (pane.tree === null) queue.sent.delete(key)
  else queue.sent.set(key, body)
  return body
}

export const QUIET = QUIET_MS
/** What is drawn at the prompt goes almost at once: an animation's frames follow its drawing. */
export const PROMPT_QUIET = 20

export interface PaneFrame {
  readonly plugin: string
  readonly requestId: string
  readonly key: string
  readonly png: string
}

/**
 * The next picture a mod swapped into one it drew (`$.ui.blit`), as its mirror
 * is named, or null for anything a browser cannot draw: cells, or a name only
 * the terminal reads. `drawn` is where each site's drawings are mirrored.
 */
export function blitFrame(
  drawn: ReadonlyMap<string, string>,
  plugin: unknown,
  e: any,
): PaneFrame | null {
  const png = e?.source?.png
  if (typeof plugin !== "string" || typeof png !== "string" || typeof e.key !== "string")
    return null
  // Past this throne refuses it: the picture stays as last drawn.
  if (png.length > MAX_TREE) return null
  const requestId = drawn.get(`${plugin}\u0000${e.requestId}`)
  return requestId === undefined ? null : { plugin, requestId, key: e.key, png }
}
