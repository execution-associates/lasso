// A Renderer.Host over plain objects for Claude Code mods. Every commit hands
// the mod the whole tree as JSON-able data; the mod draws it with the
// surface's own elements and calls `fire` when one of them is used.
import { Renderer } from "@effect/ui"
import type { View } from "@effect/ui"

// The mod runtime has no queueMicrotask; @effect/ui's kernel schedules with it.
const g = globalThis as any
if (typeof g.queueMicrotask !== "function") {
  g.queueMicrotask = (f: () => void) => {
    Promise.resolve().then(f)
  }
}

type Events = {
  handlers: Readonly<Record<string, View.Handler<unknown, any>>>
  dispatch: Renderer.Dispatch
}

interface El {
  readonly kind: "el"
  readonly id: number
  readonly tag: string
  readonly props: Record<string, unknown>
  readonly children: Array<N>
  parent: El | undefined
  events?: Events
}
interface Txt {
  readonly kind: "text"
  text: string
  parent: El | undefined
}
type N = El | Txt

export type Wire =
  | string
  | {
    tag: string
    id: number
    props: Record<string, unknown>
    children: Wire[]
    events: string[]
  }

let nextId = 1
const byId = new Map<number, El>()

const detach = (n: N) => {
  const p = n.parent
  if (!p) return
  p.children.splice(p.children.indexOf(n), 1)
  n.parent = undefined
}

// Props cross to the mod as data: functions and anything else that is not
// plain JSON stay behind.
const jsonable = (v: unknown): boolean => {
  if (v === null) return true
  switch (typeof v) {
    case "string":
    case "number":
    case "boolean":
      return true
    case "object":
      return Array.isArray(v)
        ? v.every(jsonable)
        : Object.getPrototypeOf(v) === Object.prototype && Object.values(v as object).every(jsonable)
    default:
      return false
  }
}

const toWire = (n: N): Wire =>
  n.kind === "text"
    ? n.text
    : {
      tag: n.tag,
      id: n.id,
      props: Object.fromEntries(Object.entries(n.props).filter(([, v]) => jsonable(v))),
      children: n.children.map(toWire),
      events: Object.keys(n.events?.handlers ?? {})
    }

const makeEl = (tag: string): El => {
  const el: El = { kind: "el", id: nextId++, tag, props: {}, children: [], parent: undefined }
  byId.set(el.id, el)
  return el
}

export const makeHost = (root: El, onCommit: (tree: Wire[]) => void): Renderer.Host<N> => ({
  createElement: makeEl,
  createText: (text) => ({ kind: "text", text, parent: undefined }),
  createContainer: () => makeEl("#container"),
  setText(node, text) {
    ;(node as Txt).text = text
  },
  setAttr(node, name, value) {
    const el = node as El
    if (value === undefined) delete el.props[name]
    else el.props[name] = value
  },
  setProp(node, name, value) {
    const el = node as El
    if (value === undefined) delete el.props[name]
    else el.props[name] = value
  },
  insertBefore(parent, node, ref) {
    const into = parent as El
    detach(node)
    const i = ref === undefined ? into.children.length : into.children.indexOf(ref)
    into.children.splice(i < 0 ? into.children.length : i, 0, node)
    node.parent = into
  },
  remove(node) {
    detach(node)
    if (node.kind === "el") byId.delete(node.id)
  },
  parentOf: (n) => n.parent,
  nextOf(n) {
    const p = n.parent
    return p ? p.children[p.children.indexOf(n) + 1] : undefined
  },
  setEvents(node, handlers, dispatch) {
    ;(node as El).events = { handlers, dispatch }
  },
  elements: "any",
  controlled: new Set(["value"]),
  runsMounts: false,
  commit: () => onCommit(root.children.map(toWire))
})

export const makeRoot = (): El => makeEl("#root")

// Fires `event` on the element with that id, or the nearest ancestor that
// handles it, as a DOM host does for a bubbling event.
export const fire = (id: number, event: string, payload: unknown = {}): boolean => {
  for (let at: El | undefined = byId.get(id); at; at = at.parent) {
    const h = at.events?.handlers[event]
    if (at.events && h !== undefined) return at.events.dispatch(event, h, payload)
  }
  return false
}
