import {
  initProseMirrorDoc,
  markdownOf,
  parseMarkdown,
  type RichNode,
  schema,
  updateYFragment,
  validateFragment,
} from "@lasso/docs"
import * as Y from "yjs"

/** Only the checked ProseMirror JSON crosses the worker boundary. */
export async function parseDoc(markdown: string): Promise<RichNode> {
  if (Buffer.byteLength(markdown) < 32 * 1024) return parseMarkdown(markdown)
  const worker = new Worker(new URL("./docs-worker.ts", import.meta.url))
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const json = await new Promise<unknown>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Markdown parsing timed out")), 60_000)
      worker.addEventListener("error", () => reject(new Error("Markdown parser failed")))
      worker.addEventListener("message", ({ data }) => {
        if (data.error) reject(new Error(data.error))
        else resolve(data.doc)
      })
      worker.postMessage(markdown, [])
    })
    return schema.nodeFromJSON(json)
  } finally {
    clearTimeout(timeout)
    worker.terminate()
  }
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

/** Only mutate the caller's disposable fork. The transaction event carries
 * precisely these changes, without the old delete set of a state-vector diff. */
export function reconcile(
  base: Y.Doc,
  live: Y.Doc,
  parsed: RichNode,
): Uint8Array | "conflict" | null {
  const fragment = base.getXmlFragment("rich")
  const current = live.getXmlFragment("rich")
  const { doc, meta } = initProseMirrorDoc(fragment, schema)
  const { nodes, anchors } = align(doc, parsed)
  const original = fragment.toArray()
  const liveDoc = validateFragment(current)
  const byId = new Map(current.toArray().map((el, i) => [identity(el), liveDoc.child(i)]))
  let old = 0
  for (const anchor of anchors) {
    for (; old < anchor.old; old++) {
      if (!byId.get(identity(original[old]!))?.eq(doc.child(old))) return "conflict"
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
