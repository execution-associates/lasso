import type { Db } from "@lasso/chat-server/pg"
import { fromParsed, toMarkdown } from "@lasso/docs"
import { randomBytes } from "node:crypto"
import * as Y from "yjs"
import { parseDoc, reconcile } from "./docs-merge.ts"

export const docLimit = 4 * 1024 * 1024
export const snapshotEvery = 5 * 60_000
export interface DocMeta {
  id: string
  kind: "doc"
  title: string
  createdBy: string
  agent: string | null
  createdAt: string
  updatedAt: string
  archived: boolean
}
interface Body {
  text: string
  revision: number
}
export interface DocSnapshot {
  n: number
  revision: number
  by: string
  at: string
  reason: string
}
export class DocError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly current?: Body,
  ) {
    super(message)
  }
}
export interface DocChange {
  by: string
  origin: "socket" | "api" | "restore" | "delete" | "create"
  revision: number
  update?: Uint8Array
  source?: unknown
  /** Read synchronously with blocksOf. Only the store writes this fragment. */
  fragment: Y.XmlFragment
}
type Listener = (id: string, event: DocChange) => void
type MetaRow = Omit<DocMeta, "archived"> & { archived: number }
const metaOf = <T extends MetaRow>(row: T) =>
  ({ ...row, archived: row.archived === 1 }) as Omit<T, "archived"> & { archived: boolean }
const columns = `id,kind,title,created_by AS "createdBy",agent,created_at AS "createdAt",updated_at AS "updatedAt",archived`
function cleanTitle(title: string) {
  const value = title.replace(/\s+/g, " ").trim()
  if (!value) throw new DocError("a doc needs a title")
  if (value.length > 200) throw new DocError("a title is at most 200 characters")
  return value
}
function sized(text: string) {
  if (Buffer.byteLength(text) > docLimit) throw new DocError("the text is larger than 4 MB", 413)
  if (text.includes("\0")) throw new DocError("the text contains a null character")
  return text
}
async function parse(text: string) {
  sized(text)
  try {
    return await parseDoc(text)
  } catch (error) {
    throw new DocError(error instanceof Error ? error.message : "invalid Markdown")
  }
}
interface Change {
  data: Uint8Array
  by: string
  at: string
}
interface Checkpoint {
  checkpoint: Uint8Array
  checkpoint_revision: number
}
interface Live extends Checkpoint, Body {
  doc: Y.Doc
  tail: Change[]
  saved: number
  peers: number
  editors: number
  meta: DocMeta
  timer?: ReturnType<typeof setTimeout> | undefined
}
function fork(live: Live, revision: number) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, live.checkpoint)
  for (let i = 0; i < revision - live.checkpoint_revision; i++)
    Y.applyUpdate(doc, live.tail[i]!.data)
  return doc
}
function bodyOf(live: Live) {
  return { ...live.meta, text: live.text, revision: live.revision }
}
function conflict(live: Live): never {
  throw new DocError(
    "the requested revision is unavailable or the edits overlap. Read again and retry",
    409,
    { text: live.text, revision: live.revision },
  )
}

/** The server holds the database's writer lock. Serialize work per Doc so a
 * flush, a socket edit and a Markdown replacement see one revision order. */
export class DocStore {
  private readonly live = new Map<string, Live>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly listeners = new Set<Listener>()
  private closing = false
  constructor(
    private readonly db: Db,
    private readonly options: { now?: () => Date; compactAfter?: number; flushMs?: number } = {},
  ) {}
  private stamp() {
    return (this.options.now?.() ?? new Date()).toISOString()
  }
  onChange(fn: Listener) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private emit(id: string, event: DocChange) {
    for (const listener of this.listeners) {
      try {
        listener(id, event)
      } catch (error) {
        console.error("Doc listener failed", error)
      }
    }
  }
  private async serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    if (this.closing) throw new DocError("Docs are shutting down", 503)
    const last = this.queues.get(id)
    const { promise, resolve } = Promise.withResolvers<void>()
    this.queues.set(id, promise)
    try {
      await last
      return await run()
    } finally {
      resolve()
      if (this.queues.get(id) === promise) {
        this.queues.delete(id)
        this.release(id)
      }
    }
  }
  private release(id: string) {
    const live = this.live.get(id)
    if (live && !live.peers && !live.timer && live.saved === live.revision) {
      live.doc.destroy()
      this.live.delete(id)
    }
  }
  private async load(id: string): Promise<Live> {
    const existing = this.live.get(id)
    if (existing) return existing
    const row = await this.db.get<MetaRow & Checkpoint & { text: string }>(
      `SELECT ${columns},checkpoint,checkpoint_revision,text FROM docs WHERE id=? AND deleted=0`,
      id,
    )
    if (!row) throw new DocError("no such doc", 404)
    const { checkpoint, checkpoint_revision, text, ...meta } = metaOf(row)
    const tail: Change[] = []
    const batches = await this.db.all<Change & { lengths: number[] }>(
      "SELECT data,lengths,by,at FROM doc_updates WHERE doc_id=? ORDER BY seq",
      id,
    )
    for (const { data, lengths, by, at } of batches) {
      let offset = 0
      for (const length of lengths) {
        tail.push({ data: data.subarray(offset, offset + length), by, at })
        offset += length
      }
    }
    const revision = checkpoint_revision + tail.length
    const doc = new Y.Doc()
    Y.applyUpdate(doc, checkpoint)
    for (const change of tail) Y.applyUpdate(doc, change.data)
    const live = {
      meta,
      doc,
      tail,
      checkpoint,
      checkpoint_revision,
      text,
      revision,
      saved: revision,
      peers: 0,
      editors: 0,
    }
    this.live.set(id, live)
    return live
  }
  async get(id: string) {
    const live = this.live.get(id)
    if (live) return live.meta
    const row = await this.db.get<MetaRow>(
      `SELECT ${columns} FROM docs WHERE id=? AND deleted=0`,
      id,
    )
    return row && metaOf(row)
  }
  async list({ archived = false }: { archived?: boolean } = {}) {
    const rows = await this.db.all<MetaRow & { text: string }>(
      `SELECT ${columns},text FROM docs WHERE deleted=0 AND archived=? ORDER BY updated_at DESC,id`,
      archived,
    )
    return rows
      .map((row) => {
        const live = this.live.get(row.id)
        return live ? { ...live.meta, text: live.text } : metaOf(row)
      })
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  async create(input: { title: string; by: string; agent?: string | null; text?: string }) {
    const title = cleanTitle(input.title)
    const id = `doc_${randomBytes(9).toString("base64url")}`
    return this.serial(id, async () => {
      const doc = fromParsed(await parse(input.text ?? ""))
      try {
        const text = sized(toMarkdown(doc.getXmlFragment("rich")))
        const at = this.stamp(),
          agent = input.agent ?? null,
          by = input.by
        const checkpoint = Y.encodeStateAsUpdate(doc)
        await this.db.tx(async () => {
          await this.db.run(
            `INSERT INTO docs (id,kind,title,created_by,agent,created_at,updated_at,checkpoint,checkpoint_revision,text) VALUES (?,'doc',?,?,?,?,?,?,1,?)`,
            id,
            title,
            by,
            agent,
            at,
            at,
            checkpoint,
            text,
          )
          await this.db.run(
            `INSERT INTO doc_snapshots (doc_id,n,revision,by,at,reason,text) VALUES (?,1,1,?,?,'created',?)`,
            id,
            by,
            at,
            text,
          )
        })
        this.emit(id, {
          by,
          origin: "create",
          revision: 1,
          update: checkpoint,
          fragment: doc.getXmlFragment("rich"),
        })
        return {
          id,
          title,
          kind: "doc" as const,
          createdBy: by,
          agent,
          createdAt: at,
          updatedAt: at,
          archived: false,
          text,
          revision: 1,
        }
      } finally {
        doc.destroy()
      }
    })
  }
  async read(id: string, at?: number) {
    return this.serial(id, async () => {
      const live = await this.load(id)
      if (at === undefined) return bodyOf(live)
      const snapshot = await this.snapshot(id, at)
      return { ...live.meta, ...snapshot }
    })
  }
  private async snapshot(id: string, n: number) {
    const row = await this.db.get<Body>(
      "SELECT text,revision FROM doc_snapshots WHERE doc_id=? AND n=?",
      id,
      n,
    )
    if (!row) throw new DocError("no such snapshot", 404)
    return row
  }
  async snapshots(id: string) {
    if (!(await this.get(id))) throw new DocError("no such doc", 404)
    return this.db.all<DocSnapshot>(
      "SELECT n,revision,by,at,reason FROM doc_snapshots WHERE doc_id=? ORDER BY n",
      id,
    )
  }
  async setArchived(id: string, archived: boolean) {
    return this.serial(id, async () => {
      const meta = await this.db.get<MetaRow>(
        `UPDATE docs SET archived=? WHERE id=? AND deleted=0 RETURNING ${columns}`,
        archived,
        id,
      )
      if (!meta) throw new DocError("no such doc", 404)
      const live = this.live.get(id)
      if (live) live.meta = { ...live.meta, archived }
      return live?.meta ?? metaOf(meta)
    })
  }
  async remove(id: string, by = "owner") {
    return this.serial(id, async () => {
      const live = await this.load(id)
      await this.flush(live, "left")
      await this.db.run("UPDATE docs SET deleted=1,updated_at=? WHERE id=?", this.stamp(), id)
      this.live.delete(id)
      this.emit(id, {
        by,
        origin: "delete",
        revision: live.revision,
        fragment: live.doc.getXmlFragment("rich"),
      })
      live.doc.destroy()
    })
  }
  async connect(id: string, editor = true) {
    return this.serial(id, async () => {
      const live = await this.load(id)
      live.peers++
      if (editor) live.editors++
      return { revision: live.revision, state: Y.encodeStateAsUpdate(live.doc) }
    })
  }
  async leave(id: string, editor = true) {
    return this.serial(id, async () => {
      const live = this.live.get(id)
      if (!live) return
      live.peers--
      if (editor && --live.editors === 0) await this.flush(live, "left")
    })
  }
  private schedule(live: Live) {
    if (live.timer || this.closing) return
    const id = live.meta.id
    live.timer = setTimeout(() => {
      live.timer = undefined
      void this.serial(id, async () => {
        if (this.live.get(id) === live) await this.flush(live, "edited")
      }).catch((error) => {
        console.error("Doc flush failed", id, error)
        if (this.live.get(id) === live) this.schedule(live)
      })
    }, this.options.flushMs ?? 300)
  }
  async apply(id: string, update: Uint8Array, by: string, source?: unknown) {
    return this.serial(id, async () => {
      const live = await this.load(id)
      const changes: Uint8Array[] = []
      const capture = (data: Uint8Array) => changes.push(data)
      const doc = live.doc
      doc.on("update", capture)
      try {
        Y.applyUpdate(doc, update)
        if (doc.store.pendingStructs || doc.store.pendingDs)
          throw new DocError("missing Yjs dependencies, reconnect")
        if (!changes.length) return
        if (doc.share.size !== 1 || !doc.share.has("rich"))
          throw new DocError("only the rich fragment may be edited")
        const fragment = doc.getXmlFragment("rich")
        live.text = sized(toMarkdown(fragment))
      } catch (error) {
        // Invalid and oversized updates can have already mutated the Y.Doc.
        live.doc = fork(live, live.revision)
        doc.destroy()
        throw error instanceof DocError ? error : new DocError("invalid rich Yjs update")
      } finally {
        doc.off("update", capture)
      }
      const data = changes.length === 1 ? changes[0]! : Y.mergeUpdates(changes)
      const at = this.stamp()
      live.tail.push({ data, by, at })
      live.meta = { ...live.meta, updatedAt: at }
      live.revision++
      this.schedule(live)
      this.emit(id, {
        by,
        origin: "socket",
        source,
        revision: live.revision,
        update: data,
        fragment: doc.getXmlFragment("rich"),
      })
    })
  }

  /** A batch is one row per contiguous writer. Boundaries keep every revision
   * forkable, including a read between two keystrokes in the same batch. */
  private async save(live: Live, reason: string, before?: Body) {
    const { id, title, updatedAt } = live.meta
    const pending = live.tail.slice(live.saved - live.checkpoint_revision)
    const threshold = this.options.compactAfter ?? 256
    const through =
      live.tail.length > threshold
        ? live.revision - Math.ceil(threshold / 2)
        : live.checkpoint_revision
    let checkpoint = live.checkpoint
    if (through > live.checkpoint_revision) {
      const base = fork(live, through)
      checkpoint = Y.encodeStateAsUpdate(base)
      base.destroy()
    }
    const at = this.stamp()
    await this.db.tx(async () => {
      if (through > live.checkpoint_revision) {
        await this.db.run(
          "UPDATE docs SET checkpoint=?,checkpoint_revision=? WHERE id=?",
          checkpoint,
          through,
          id,
        )
        await this.db.run("DELETE FROM doc_updates WHERE doc_id=?", id)
      }
      const start = through > live.checkpoint_revision ? through : live.saved
      const writes =
        through > live.checkpoint_revision
          ? live.tail.slice(through - live.checkpoint_revision)
          : pending
      for (let i = 0; i < writes.length;) {
        const first = i,
          by = writes[i]!.by
        while (i < writes.length && writes[i]!.by === by) i++
        const batch = writes.slice(first, i)
        await this.db.run(
          "INSERT INTO doc_updates(doc_id,seq,data,lengths,by,at) VALUES (?,?,?,?,?,?)",
          id,
          start + i,
          Buffer.concat(batch.map((c) => c.data)),
          `{${batch.map((c) => c.data.length).join(",")}}`,
          by,
          batch.at(-1)!.at,
        )
      }
      if (pending.length || before)
        await this.db.run(
          "UPDATE docs SET title=?,updated_at=?,text=? WHERE id=?",
          title,
          updatedAt,
          live.text,
          id,
        )
      const last = await this.db.get<DocSnapshot & { text: string }>(
        "SELECT n,at,text,revision FROM doc_snapshots WHERE doc_id=? ORDER BY n DESC LIMIT 1",
        id,
      )
      if (reason === "edited" && last && Date.parse(at) - Date.parse(last.at) < snapshotEvery)
        return
      let n = last?.n ?? 0
      const keep = async (body: Body, why: string, by: string) => {
        await this.db.run(
          "INSERT INTO doc_snapshots(doc_id,n,text,revision,by,at,reason) VALUES (?,?,?,?,?,?,?)",
          id,
          ++n,
          body.text,
          body.revision,
          by,
          at,
          why,
        )
      }
      if (before && before.text !== last?.text)
        await keep(
          before,
          reason.startsWith("restored") ? "before restore" : "before write",
          live.tail.at(-2)?.by ?? live.meta.createdBy,
        )
      if (live.text !== (before ?? last)?.text || reason.startsWith("restored"))
        await keep(live, reason, live.tail.at(-1)?.by ?? live.meta.createdBy)
    })
    live.tail.splice(0, through - live.checkpoint_revision)
    live.checkpoint = checkpoint
    live.checkpoint_revision = through
    live.saved = live.revision
  }
  private async flush(live: Live, reason: string) {
    if (reason === "edited" && live.saved === live.revision) return
    await this.save(live, reason)
    clearTimeout(live.timer)
    live.timer = undefined
  }
  async update(
    id: string,
    input: { text?: string; revision?: number; title?: string; by: string },
  ) {
    return this.serial(id, async () => this.write(await this.load(id), input))
  }
  async restore(id: string, n: number, by: string) {
    return this.serial(id, async () => {
      const live = await this.load(id)
      const snapshot = await this.snapshot(id, n)
      return this.write(live, { text: snapshot.text, by }, n)
    })
  }
  private async write(
    live: Live,
    input: { text?: string; revision?: number; title?: string; by: string },
    restore?: number,
  ) {
    const { id } = live.meta
    const title = input.title === undefined ? live.meta.title : cleanTitle(input.title)
    const revision = input.revision ?? live.revision
    let update: Uint8Array | null = null
    if (input.text !== undefined) {
      if (
        !Number.isSafeInteger(revision) ||
        revision < live.checkpoint_revision ||
        revision > live.revision
      )
        conflict(live)
      const base = fork(live, revision)
      try {
        if (input.text !== toMarkdown(base.getXmlFragment("rich"))) {
          const delta = reconcile(base, live.doc, await parse(input.text))
          if (delta === "conflict") conflict(live)
          update = delta
        }
      } finally {
        base.destroy()
      }
    }
    if (!update && title === live.meta.title && restore === undefined) return bodyOf(live)
    const at = this.stamp(),
      by = input.by
    // Publish only after the transaction succeeds. A retry never mutates live state.
    const next = { ...live, meta: { ...live.meta, title, updatedAt: at }, tail: live.tail.slice() }
    if (update) {
      next.doc = fork(live, live.revision)
      Y.applyUpdate(next.doc, update)
      const fragment = next.doc.getXmlFragment("rich")
      next.text = sized(toMarkdown(fragment))
      next.tail.push({ data: update, by, at })
      next.revision++
    }
    await this.save(next, restore === undefined ? "write" : `restored ${restore}`, live)
    clearTimeout(live.timer)
    next.timer = undefined
    if (update) live.doc.destroy()
    this.live.set(id, next)
    if (update)
      this.emit(id, {
        by,
        origin: restore === undefined ? "api" : "restore",
        revision: next.revision,
        update,
        fragment: next.doc.getXmlFragment("rich"),
      })
    return bodyOf(next)
  }
  async close() {
    this.closing = true
    await Promise.all(this.queues.values())
    for (const live of this.live.values()) {
      clearTimeout(live.timer)
      await this.flush(live, "left")
      live.doc.destroy()
    }
    this.live.clear()
  }
}
