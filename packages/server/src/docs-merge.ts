import {
  fromParsed,
  initProseMirrorDoc,
  markdownOf,
  parseMarkdown,
  type RichNode,
  schema,
  toMarkdown,
  updateYFragment,
  validateFragment,
} from "@throne/docs"
import * as Y from "yjs"

type Delta = Uint8Array | "conflict" | null
interface RevisionTask {
  op: "revision"
  checkpoint: Uint8Array
  tail: Uint8Array[]
  baseCount: number
  parsed: unknown
  submitted: string
  current?: string | undefined
}
export type DocTask =
  | RevisionTask
  | { op: "create"; markdown: string }
  | { op: "parse"; markdown: string }
  | { op: "project"; state: Uint8Array }

const workerThreshold = 32 * 1024
let running = 0
const waiting: Array<() => void> = []

// Bound the combined cost of all three operations. Projections also run during
// shutdown, so let internal tasks wait for a slot instead of dropping them.
async function offload<T>(task: DocTask): Promise<T> {
  if (running < 4) running++
  else if (task.op === "parse" || task.op === "create")
    throw new Error("Doc workers busy, retry shortly")
  else await new Promise<void>((resolve) => waiting.push(resolve))
  let timeout: ReturnType<typeof setTimeout> | undefined
  let worker: Worker | undefined
  try {
    const thread = (worker = new Worker(new URL("./docs-worker.ts", import.meta.url)))
    return await new Promise<T>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`Doc ${task.op} timed out`)), 60_000)
      thread.addEventListener("error", () => reject(new Error(`Doc ${task.op} failed`)))
      thread.addEventListener("close", () => reject(new Error(`Doc ${task.op} worker stopped`)))
      thread.addEventListener("message", ({ data }) => {
        if (data.error) reject(new Error(data.error))
        else resolve(data.result)
      })
      thread.postMessage(task, [])
    })
  } finally {
    clearTimeout(timeout)
    worker?.terminate()
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

// Workers own ProseMirror construction, replay, reconciliation and both
// projections. Only the immutable update bytes cross back to the live store.
export function createReplica(markdown: string) {
  const doc = fromParsed(parseMarkdown(markdown))
  try {
    return { state: Y.encodeStateAsUpdate(doc), text: toMarkdown(doc.getXmlFragment("rich")) }
  } finally {
    doc.destroy()
  }
}
export async function prepareCreation(markdown: string) {
  return Buffer.byteLength(markdown) < workerThreshold
    ? createReplica(markdown)
    : offload<ReturnType<typeof createReplica>>({ op: "create", markdown })
}
export async function parseSubmission(markdown: string): Promise<unknown> {
  return Buffer.byteLength(markdown) < workerThreshold
    ? parseMarkdown(markdown).toJSON()
    : offload({ op: "parse", markdown })
}
export function computeRevision(task: RevisionTask) {
  const { checkpoint, tail, baseCount, submitted } = task
  const live = new Y.Doc(),
    base = new Y.Doc()
  try {
    Y.applyUpdate(live, checkpoint)
    for (let i = 0; i < baseCount; i++) Y.applyUpdate(live, tail[i]!)
    Y.applyUpdate(base, Y.encodeStateAsUpdate(live))
    for (let i = baseCount; i < tail.length; i++) Y.applyUpdate(live, tail[i]!)
    const before = task.current ?? toMarkdown(live.getXmlFragment("rich"))
    const original = baseCount === tail.length ? before : toMarkdown(base.getXmlFragment("rich"))
    const touched: string[] = []
    const update =
      original === submitted
        ? null
        : reconcile(base, live, schema.nodeFromJSON(task.parsed), touched)
    if (update instanceof Uint8Array) Y.applyUpdate(live, update)
    return {
      before,
      touched,
      update,
      text: update instanceof Uint8Array ? toMarkdown(live.getXmlFragment("rich")) : before,
      stateBytes: Y.encodeStateAsUpdate(live).length,
    }
  } finally {
    live.destroy()
    base.destroy()
  }
}
export async function prepareRevision(task: RevisionTask) {
  const size =
    task.checkpoint.length +
    task.tail.reduce((n, b) => n + b.length, 0) +
    Buffer.byteLength(task.submitted)
  return size < workerThreshold && task.tail.length < 256
    ? computeRevision(task)
    : offload<ReturnType<typeof computeRevision>>(task)
}

export async function project(doc: Y.Doc): Promise<string> {
  const state = Y.encodeStateAsUpdate(doc)
  return state.length < workerThreshold
    ? toMarkdown(doc.getXmlFragment("rich"))
    : offload<string>({ op: "project", state })
}

/** Match equal projections in occurrence order, retaining the original PM nodes
 * even for moved blocks. The longest increasing subsequence of old indices is
 * the set we can leave in place in Yjs. O(n log n) even on a full rewrite. */
function align(before: RichNode, after: RichNode) {
  const positions = new Map<string, number[]>()
  const submitted = after.content.content.map(markdownOf)
  // Reserve in-place matches first. In [A, A] -> [B, A], the second A keeps
  // its own attributes and a concurrent edit to the first must conflict.
  const fixed = new Set<number>()
  for (let i = before.childCount - 1; i >= 0; i--) {
    const key = markdownOf(before.child(i))
    if (key === submitted[i]) {
      fixed.add(i)
      continue
    }
    const indices = positions.get(key) ?? []
    indices.push(i)
    positions.set(key, indices)
  }
  type Match = { old: number; next: number; prev: Match | undefined }
  const tails: Match[] = []
  const nodes = submitted.map((key, next) => {
    const old = fixed.has(next) ? next : positions.get(key)?.pop()
    if (old === undefined) return after.child(next)
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (tails[mid]!.old < old) lo = mid + 1
      else hi = mid
    }
    tails[lo] = { old, next, prev: tails[lo - 1] }
    return before.child(old)
  })
  const anchors = [{ old: before.childCount, next: after.childCount }]
  for (let match = tails.at(-1); match; match = match.prev) anchors.push(match)
  return { nodes, anchors: anchors.toReversed() }
}

// A type's relative position identifies the same Yjs block in two replicas,
// including when a concurrent insertion shifts every subsequent block.
function identity(element: Y.XmlElement | Y.XmlText | Y.XmlHook) {
  const id = Y.createRelativePositionFromTypeIndex(element, 0, -1).type!
  return `${id.client}:${id.clock}`
}

// Replacing a word by itself keeps its projection while changing the items
// that a fork will delete. Track inserted and deleted items by their parent
// block. Ignore top-level sibling insertions, which cannot alter that block.
function changedBlocks(base: Y.Snapshot, live: Y.Doc) {
  const root = live.getXmlFragment("rich")
  const { sv, ds } = base
  const changed = new Set<object>()
  for (const [client, structs] of live.store.clients) {
    const frontier = sv.get(client) ?? 0
    const removed = ds.clients.get(client) ?? []
    let index = 0
    for (const item of structs) {
      if (!(item instanceof Y.Item)) continue
      const start = item.id.clock
      const end = start + item.length
      if (end <= frontier) {
        if (!item.deleted) continue
        // Adjacent deletions can coalesce. The entire item must already be
        // covered by a single base deletion interval to be unchanged.
        while (index < removed.length && removed[index]!.clock + removed[index]!.len <= start)
          index++
        const range = removed[index]
        if (range && range.clock <= start && range.clock + range.len >= end) continue
      }
      let type = item.parent
      if (!(type instanceof Y.AbstractType)) continue
      while (type.parent && type.parent !== root) type = type.parent
      if (type.parent === root) changed.add(type)
    }
  }
  return changed
}

/** Only mutate the caller's disposable fork. The transaction event carries
 * precisely these changes, without the old delete set of a state-vector diff. */
export function reconcile(
  base: Y.Doc,
  live: Y.Doc,
  parsed: RichNode,
  touched: string[] = [],
): Delta {
  const fragment = base.getXmlFragment("rich")
  const current = live.getXmlFragment("rich")
  const { doc, meta } = initProseMirrorDoc(fragment, schema)
  const { nodes, anchors } = align(doc, parsed)
  const original = fragment.toArray()
  const liveDoc = validateFragment(current)
  const changed = changedBlocks(Y.snapshot(base), live)
  const byId = new Map(
    current
      .toArray()
      .map((el, i) => [identity(el), changed.has(el) ? undefined : liveDoc.child(i)]),
  )
  let old = 0
  for (const anchor of anchors) {
    for (; old < anchor.old; old++) {
      const id = identity(original[old]!)
      if (!byId.get(id)?.eq(doc.child(old))) return "conflict"
      touched.push(id)
    }
    old++
  }

  let update: Uint8Array | null = null
  const record = (bytes: Uint8Array) => {
    update = bytes
  }
  base.on("update", record)
  try {
    base.transact(() => {
      let start = 0,
        next = 0
      for (const anchor of anchors) {
        // Reconcile each gap independently, never asking Tiptap to rematch
        // unchanged neighbors when both sides of a block have changed.
        let i = start
        for (; next < anchor.next; next++, i++) {
          const node = nodes[next]!
          let el = i < anchor.old ? original[i] : undefined
          if (!(el instanceof Y.XmlElement) || el.nodeName !== node.type.name) {
            if (el) fragment.delete(next, 1)
            el = new Y.XmlElement(node.type.name)
            fragment.insert(next, [el])
          }
          updateYFragment(base, el, node, meta)
        }
        if (i < anchor.old) fragment.delete(next, anchor.old - i)
        start = anchor.old + 1
        next++
      }
    })
  } finally {
    base.off("update", record)
  }
  return update
}

/** Recheck only the plan's edited or deleted blocks. Original item IDs survive
 * sibling insertions. A missing ID means the block was replaced or removed. */
export function overlaps(snapshot: Y.Snapshot, doc: Y.Doc, touched: string[]) {
  if (!touched.length) return false
  const changed = changedBlocks(snapshot, doc)
  const remaining = new Set(touched)
  for (const el of doc.getXmlFragment("rich").toArray())
    if (!changed.has(el)) remaining.delete(identity(el))
  return remaining.size > 0
}
