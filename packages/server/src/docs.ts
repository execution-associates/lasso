import type { Db } from "@throne/chat-server/pg"
import { validateBlocks, markdownOf, claimGuestClients } from "@throne/docs"
import { randomBytes } from "node:crypto"
import * as Y from "yjs"
import {
  overlaps,
  parseSubmission,
  prepareCreation,
  prepareRevision,
  project,
} from "./docs-merge.ts"

export const docLimit = 512 * 1024
export const docStateLimit = 4 * 1024 * 1024
const recentMs = 30 * 60_000
const projectionMs = 5000
const excerptOf = (text: string) => text.slice(0, 700).split("\n", 14).join("\n").trimEnd()
const checkBinary = (bytes: Uint8Array) => {
  if (bytes.byteLength > docStateLimit) throw new DocError("Yjs update or state exceeds 4 MiB", 413)
  return bytes
}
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
class ForeignWrite extends DocError {
  constructor() {
    super("Another writer changed the Doc. Reconnect and read again", 409)
  }
}
export interface DocChange {
  by: string
  origin: "socket" | "api" | "restore" | "delete" | "create" | "invalidate"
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
  if (Buffer.byteLength(text) > docLimit) throw new DocError("the text is larger than 512 KiB", 413)
  if (text.includes("\0")) throw new DocError("the text contains a null character")
  return text
}
async function parse<T>(text: string, run: (md: string) => Promise<T>) {
  sized(text)
  try {
    return await run(text)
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
  session: symbol
  pins: number
  failures: number
  retryAt: number
  tail: Change[]
  generation: number
  last_by: string
  projected: number
  cached: number
  projectedAt: number
  stateBytes: number
  textBudget: number
  saved: number
  peers: number
  editors: number
  /** The guest who introduced each Yjs client ID, and those not yet saved. */
  clients: Map<number, string>
  unsavedClients: Map<number, string>
  meta: DocMeta
  timer?: ReturnType<typeof setTimeout> | undefined
  /** When the pending timer fires. A later edit never postpones it. */
  due?: number
}
function fork(live: Live, revision: number) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, live.checkpoint)
  for (let i = 0; i < revision - live.checkpoint_revision; i++)
    Y.applyUpdate(doc, live.tail[i]!.data)
  return doc
}
export function checkedReplica(doc: Y.Doc, update: Uint8Array) {
  const copy = new Y.Doc()
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
    Y.applyUpdate(copy, checkBinary(update))
    if (copy.store.pendingStructs || copy.store.pendingDs)
      throw new DocError("Unresolved Doc dependencies. Read again and retry", 409)
    return copy
  } catch (error) {
    copy.destroy()
    throw error
  }
}
function bodyOf(live: Live) {
  return {
    ...live.meta,
    text: live.text,
    revision: live.cached,
    ...(live.cached === live.revision
      ? {}
      : { projectionStale: true, currentRevision: live.revision }),
  }
}
function conflict(live: Live): never {
  throw new DocError(
    "the requested revision is unavailable or the edits overlap. Read again and retry",
    409,
    { text: live.text, revision: live.cached },
  )
}

/** The server holds the database's writer lock. Serialize work per Doc so a
 * flush, a socket edit and a Markdown replacement see one revision order. */
export class DocStore {
  private readonly live = new Map<string, Live>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly listeners = new Set<Listener>()
  private closing = false
  readonly writer: boolean
  constructor(
    private readonly db: Db,
    private readonly options: {
      now?: () => Date
      writer?: boolean
      flushMs?: number
      maxUpdates?: number
      historyLimit?: number
      project?: typeof project
    } = {},
  ) {
    this.writer = options.writer ?? true
  }
  private requireWriter() {
    if (!this.writer)
      throw new DocError("Docs are read-only on this server. Use the database owner to edit", 403)
  }
  private async refresh(live: Live) {
    if (live.cached === live.revision) return true
    const now = Date.parse(this.stamp())
    if (now < live.retryAt) return false
    try {
      live.text = sized(await (this.options.project ?? project)(live.doc))
      live.cached = live.revision
      live.textBudget = Buffer.byteLength(live.text)
      live.failures = 0
      live.retryAt = 0
      return true
    } catch {
      const delay = Math.min(300000, projectionMs * 2 ** Math.min(live.failures++, 6))
      live.retryAt = Date.parse(this.stamp()) + delay
      console.warn("Doc projection unavailable", live.meta.id, "retry in ms", delay)
      return false
    }
  }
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
    } catch (error) {
      if (error instanceof ForeignWrite) {
        const stale = this.live.get(id)
        if (stale) {
          clearTimeout(stale.timer)
          this.live.delete(id)
          this.emit(id, {
            origin: "invalidate",
            by: "owner",
            revision: stale.saved,
            fragment: stale.doc.getXmlFragment("rich"),
          })
          stale.doc.destroy()
        }
      }
      throw error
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
    if (live && !live.pins && !live.peers && !live.timer && live.saved === live.revision) {
      live.doc.destroy()
      this.live.delete(id)
    }
  }
  private async load(id: string): Promise<Live> {
    const existing = this.live.get(id)
    if (existing) return existing
    const {
      row: stored,
      batches: updates,
      clients,
    } = await this.db.tx(async () => {
      const row = await this.db.get<
        MetaRow &
          Checkpoint & {
            text: string
            revision: number
            projected: number
            generation: number
            last_by: string
          }
      >(
        `SELECT ${columns},checkpoint,checkpoint_revision,text,revision,projected,generation,last_by FROM docs WHERE id=? AND deleted=0`,
        id,
      )
      if (!row) throw new DocError("no such doc", 404)
      const batches = await this.db.all<Change & { lengths: number[] }>(
        "SELECT data,lengths,by,at FROM doc_updates WHERE doc_id=? ORDER BY seq",
        id,
      )
      const clients = await this.db.all<{ client: string | number; email: string }>(
        "SELECT client,email FROM doc_clients WHERE doc_id=?",
        id,
      )
      return { row, batches, clients }
    })
    const {
      checkpoint,
      checkpoint_revision,
      text,
      projected,
      generation,
      last_by,
      revision,
      ...meta
    } = metaOf(stored)
    const tail: Change[] = []
    for (const { data, lengths, by, at } of updates) {
      let offset = 0
      for (const length of lengths) {
        tail.push({ data: data.subarray(offset, offset + length), by, at })
        offset += length
      }
    }
    if (revision !== checkpoint_revision + tail.length) throw new ForeignWrite()
    const doc = new Y.Doc()
    Y.applyUpdate(doc, checkpoint)
    for (const change of tail) Y.applyUpdate(doc, change.data)
    const live: Live = {
      session: Symbol(id),
      pins: 0,
      failures: 0,
      retryAt: 0,
      generation,
      last_by,
      projected,
      cached: projected,
      projectedAt: Date.parse(meta.updatedAt),
      stateBytes: checkBinary(Y.encodeStateAsUpdate(doc)).length,
      textBudget: projected === revision ? Buffer.byteLength(text) : docLimit,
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
      clients: new Map(clients.map((c) => [Number(c.client), c.email])),
      unsavedClients: new Map(),
    }
    this.live.set(id, live)
    if (this.writer && projected !== revision) this.schedule(live, projectionMs)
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
  async list({ archived = false, query = "" }: { archived?: boolean; query?: string } = {}) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const filter = words.map(() => " AND strpos(lower(title || chr(10) || text), ?) > 0").join("")
    const rows = await this.db.all<MetaRow & { excerpt: string; dirty: number }>(
      `SELECT ${columns},excerpt,revision<>projected AS dirty FROM docs WHERE deleted=0 AND archived=? AND (revision<>projected OR (TRUE${filter})) ORDER BY updated_at DESC,id`,
      archived,
      ...words,
    )
    const result = new Map<string, DocMeta & { excerpt: string; projectionStale?: boolean }>()
    const dirtyIds = new Set<string>()
    for (const { dirty, ...row } of rows) {
      if (dirty) dirtyIds.add(row.id)
      result.set(row.id, { ...metaOf(row), excerpt: excerptOf(row.excerpt) })
    }
    // Include socket edits that have not reached SQL and edits persisted
    // before a crash or restart interrupted a scheduled projection refresh.
    for (const [id, live] of this.live)
      if (live.meta.archived === archived && live.projected !== live.revision) dirtyIds.add(id)
    for (const id of dirtyIds) {
      try {
        const { text, revision: _revision, ...meta } = await this.read(id)
        const haystack = (meta.title + "\n" + text).toLowerCase()
        if (words.every((w) => haystack.includes(w)))
          result.set(id, { ...meta, excerpt: excerptOf(text) })
        else result.delete(id)
      } catch (error) {
        const stale = result.get(id)
        if (
          !stale ||
          (error instanceof DocError && error.status === 404) ||
          !words.every((word) => (stale.title + "\n" + stale.excerpt).toLowerCase().includes(word))
        )
          result.delete(id)
        else result.set(id, { ...stale, projectionStale: true })
      }
    }
    const shares = await this.db.all<{ page_id: string }>(
      `SELECT page_id FROM shares WHERE page='@docs' AND status<>'deleting' AND config::jsonb->>'visibility' IN ('public','people')`,
    )
    const shared = new Set(shares.map((row) => row.page_id))
    return [...result.values()]
      .map((row) => ({ ...row, shared: shared.has(row.id) }))
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  async create(input: { title: string; by: string; agent?: string | null; text?: string }) {
    this.requireWriter()
    const title = cleanTitle(input.title)
    const id = `doc_${randomBytes(9).toString("base64url")}`
    const prepared = await parse(input.text ?? "", prepareCreation)
    return this.serial(id, async () => {
      const checkpoint = checkBinary(prepared.state)
      const doc = new Y.Doc()
      Y.applyUpdate(doc, checkpoint)
      try {
        const text = sized(prepared.text)
        const at = this.stamp(),
          agent = input.agent ?? null,
          by = input.by
        await this.db.tx(async () => {
          await this.db.run(
            `INSERT INTO docs (id,kind,title,created_by,agent,created_at,updated_at,checkpoint,checkpoint_revision,text,excerpt,last_by) VALUES (?,'doc',?,?,?,?,?,?,1,?,?,?)`,
            id,
            title,
            by,
            agent,
            at,
            at,
            checkpoint,
            text,
            excerptOf(text),
            by,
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
      if (at === undefined) {
        await this.refresh(live)
        return bodyOf(live)
      }
      const snapshot = await this.snapshot(id, at)
      return { ...live.meta, ...snapshot, currentRevision: live.revision }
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
    this.requireWriter()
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
    this.requireWriter()
    return this.serial(id, async () => {
      const live = await this.load(id)
      await this.db.tx(async () => {
        await this.claim(live)
        await this.db.run("DELETE FROM doc_updates WHERE doc_id=?", id)
        await this.db.run("DELETE FROM doc_snapshots WHERE doc_id=?", id)
        await this.db.run("DELETE FROM doc_clients WHERE doc_id=?", id)
        await this.db.run("DELETE FROM share_failures WHERE page='@docs' AND page_id=?", id)
        await this.db.run("DELETE FROM docs WHERE id=?", id)
      })
      clearTimeout(live.timer)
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
      if (!this.writer)
        return {
          session: live.session,
          revision: live.revision,
          state: Y.encodeStateAsUpdate(live.doc),
        }
      live.peers++
      if (editor) live.editors++
      return {
        session: live.session,
        revision: live.revision,
        state: Y.encodeStateAsUpdate(live.doc),
      }
    })
  }
  async leave(id: string, editor = true, session?: symbol) {
    if (!this.writer || this.closing) return
    return this.serial(id, async () => {
      const live = this.live.get(id)
      if (!live || !live.peers || (session !== undefined && session !== live.session)) return
      live.peers--
      if (editor && live.editors > 0 && --live.editors === 0) await this.flush(live, "left")
    })
  }
  private schedule(live: Live, delay = this.options.flushMs ?? 300) {
    if (this.closing) return
    // Keep the earliest deadline. Edits that each commit at once (a guest's)
    // would otherwise push the flush back forever, and with it the Markdown
    // projection and the history snapshots that only a flush writes.
    const due = Date.now() + delay
    if (live.timer) {
      if (live.due !== undefined && live.due <= due) return
      clearTimeout(live.timer)
    }
    const id = live.meta.id
    live.due = due
    live.timer = setTimeout(() => {
      live.timer = undefined
      void this.serial(id, async () => {
        if (this.live.get(id) === live) await this.flush(live, "edited")
      }).catch((error) => {
        console.error("Doc flush failed", id, error)
        if (this.live.get(id) === live) this.schedule(live)
      })
    }, delay)
  }
  async apply(
    id: string,
    update: Uint8Array,
    by: string,
    source?: unknown,
    authorizeGuest?: () => Promise<boolean>,
    /** Client IDs the owner's open editors announce but may not have used yet. */
    reserved?: () => ReadonlySet<number>,
  ) {
    this.requireWriter()
    checkBinary(update)
    return this.serial(id, async () => {
      const live = await this.load(id)
      const prior = {
        stateBytes: live.stateBytes,
        textBudget: live.textBudget,
        text: live.text,
        cached: live.cached,
        last_by: live.last_by,
        meta: live.meta,
      }
      let fresh: number[] = []
      if (authorizeGuest) {
        if (!(await authorizeGuest())) throw new DocError("Guest access changed", 403)
        // A guest writes only under client IDs it introduced. Every other ID
        // in the state, and every ID a local editor holds, belongs to throne.
        const local = reserved?.()
        try {
          fresh = claimGuestClients(
            live.doc,
            update,
            by,
            (client) => live.clients.get(client) ?? (local?.has(client) ? "" : undefined),
          )
        } catch (error) {
          throw new DocError(error instanceof Error ? error.message : "Invalid guest update")
        }
      }
      const changes: Uint8Array[] = []
      const capture = (data: Uint8Array) => changes.push(data)
      const doc = live.doc
      const fragment = doc.getXmlFragment("rich")
      const touched = new Set<Y.XmlElement>()
      let plainGrowth: number | undefined = 0
      const observe = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
        for (const event of events) {
          // A plain text insertion in a simple paragraph grows by its UTF-8
          // content, independent of the Yjs envelope and client clock sizes.
          if (plainGrowth !== undefined && event instanceof Y.YTextEvent) {
            for (const part of event.delta) {
              if (
                part.attributes ||
                part.delete ||
                (part.insert !== undefined && typeof part.insert !== "string")
              ) {
                plainGrowth = undefined
                break
              }
              if (typeof part.insert === "string") plainGrowth += Buffer.byteLength(part.insert)
            }
          } else plainGrowth = undefined
          if (event.target === fragment) {
            for (const added of event.changes.added)
              for (const item of added.content.getContent()) {
                if (!(item instanceof Y.XmlElement)) throw new DocError("expected rich block")
                touched.add(item)
              }
          } else {
            const block = fragment.get(Number(event.path[0]))
            if (block instanceof Y.XmlElement) touched.add(block)
          }
        }
      }
      fragment.observeDeep(observe)
      doc.on("update", capture)
      try {
        Y.applyUpdate(doc, update)
        if (doc.store.pendingStructs || doc.store.pendingDs)
          throw new DocError("missing Yjs dependencies, reconnect")
        if (!changes.length) return
        if (doc.share.size !== 1 || !doc.share.has("rich"))
          throw new DocError("only the rich fragment may be edited")
        if (!fragment.length) throw new DocError("a Doc must contain a block")
        let bound = 0
        if (touched.size) {
          const blocks = validateBlocks([...touched])
          blocks.forEach((block) => {
            if (block.textContent.includes("\0"))
              throw new DocError("the text contains a null character")
            if (
              plainGrowth === undefined ||
              block.type.name !== "paragraph" ||
              block.childCount !== 1 ||
              !block.firstChild?.isText ||
              block.firstChild.marks.length ||
              !/^[\p{L}\p{N} !?,.]+$/u.test(block.textContent)
            )
              plainGrowth = undefined
          })
          if (plainGrowth === undefined)
            blocks.forEach((block) => {
              const md = markdownOf(block)
              sized(md)
              bound += Buffer.byteLength(md) + 16
            })
        } else plainGrowth = undefined
        // A delta bounds ordinary state growth. Recount near either cap and on
        // large insertions, where escaping can expand the Markdown projection.
        let bytes = live.stateBytes + update.length + 64
        if (bytes > docStateLimit) bytes = checkBinary(Y.encodeStateAsUpdate(doc)).length
        let budget = live.textBudget + (plainGrowth ?? bound + update.length * 8)
        if (budget > docLimit) {
          try {
            live.text = sized(await project(doc))
          } catch (error) {
            if (error instanceof DocError) throw error
            throw new DocError("Unable to validate Doc size. Reconnect and retry", 503)
          }
          live.cached = live.revision + 1
          budget = Buffer.byteLength(live.text)
        }
        live.stateBytes = bytes
        live.textBudget = budget
      } catch (error) {
        // Invalid and oversized updates can have already mutated the Y.Doc.
        live.doc = fork(live, live.revision)
        doc.destroy()
        throw error instanceof DocError ? error : new DocError("invalid rich Yjs update")
      } finally {
        fragment.unobserveDeep(observe)
        doc.off("update", capture)
      }
      for (const client of fresh) {
        live.clients.set(client, by)
        live.unsavedClients.set(client, by)
      }
      const data = changes.length === 1 ? changes[0]! : Y.mergeUpdates(changes)
      const at = this.stamp()
      live.tail.push({ data, by, at })
      live.last_by = by
      live.meta = { ...live.meta, updatedAt: at }
      live.revision++
      if (authorizeGuest) {
        // A guest's change and the binding of its client IDs commit before any
        // local editor or new reader sees them. Otherwise a crash could leave an
        // owner's browser holding guest items that throne no longer binds, and
        // its next state-vector diff would bring them back unbound.
        try {
          await this.save(live, "binary")
        } catch (error) {
          live.tail.pop()
          live.revision--
          Object.assign(live, prior)
          for (const client of fresh) {
            live.clients.delete(client)
            live.unsavedClients.delete(client)
          }
          live.doc = fork(live, live.revision)
          doc.destroy()
          throw error
        }
      }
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

  // A relay may discard an edit only after its binary revision is durable.
  async persist(id: string) {
    this.requireWriter()
    return this.serial(id, async () => {
      const live = await this.load(id)
      if (live.saved !== live.revision) await this.save(live, "binary")
    })
  }

  /** Check both the checkpoint and tail before any destructive operation. The
   * generation catches a rename or a projection-only save at the same revision. */
  private async claim(live: Live) {
    const { changes } = await this.db.run(
      `UPDATE docs SET generation=generation+1 WHERE id=? AND generation=? AND revision=? AND checkpoint_revision=? AND revision=COALESCE((SELECT MAX(seq) FROM doc_updates WHERE doc_id=docs.id),checkpoint_revision)`,
      live.meta.id,
      live.generation,
      live.saved,
      live.checkpoint_revision,
    )
    if (!changes) throw new ForeignWrite()
  }
  private async prune(id: string, at: string) {
    // Keep the newest snapshot per hour after a day and per day after a week.
    // Bound storage even for a Doc with many rapid API writes.
    await this.db.run(
      `WITH ranked AS (
      SELECT n,row_number() OVER(ORDER BY n DESC) AS position,
        row_number() OVER(PARTITION BY CASE WHEN at>=? THEN 'n'||n::text WHEN at>=? THEN left(at,13) ELSE left(at,10) END ORDER BY n DESC) AS bucket
      FROM doc_snapshots WHERE doc_id=?)
      DELETE FROM doc_snapshots WHERE doc_id=? AND n IN (SELECT n FROM ranked WHERE position>? OR bucket>1)`,
      new Date(Date.parse(at) - 86400000).toISOString(),
      new Date(Date.parse(at) - 7 * 86400000).toISOString(),
      id,
      id,
      this.options.historyLimit ?? 512,
    )
  }
  private async save(live: Live, reason: string, before?: Live, actor?: string) {
    this.requireWriter()
    const { id, title, updatedAt } = live.meta
    const at = this.stamp()
    const now = Date.parse(at)
    let drop = Math.max(0, live.tail.length - (this.options.maxUpdates ?? 50000))
    while (drop < live.tail.length && Date.parse(live.tail[drop]!.at) <= now - recentMs) drop++
    const through = live.checkpoint_revision + drop
    let checkpoint = live.checkpoint
    if (drop) {
      const doc = fork(live, through)
      checkpoint = checkBinary(Y.encodeStateAsUpdate(doc))
      doc.destroy()
    }
    const last = await this.db.get<DocSnapshot>(
      "SELECT n,at,revision FROM doc_snapshots WHERE doc_id=? ORDER BY n DESC LIMIT 1",
      id,
    )
    const snapshot =
      reason !== "binary" &&
      (reason !== "edited" || !last || now - Date.parse(last.at) >= snapshotEvery)
    let publish =
      reason !== "binary" &&
      live.projected !== live.revision &&
      (snapshot ||
        now - live.projectedAt >= projectionMs ||
        now - Date.parse(updatedAt) >= projectionMs)
    if (publish) publish = await this.refresh(live)
    if (reason !== "binary" && !before && live.cached !== live.revision) return
    await this.db.tx(async () => {
      await this.claim(live)
      if (drop) {
        await this.db.run(
          "UPDATE docs SET checkpoint=?,checkpoint_revision=? WHERE id=?",
          checkpoint,
          through,
          id,
        )
        await this.db.run("DELETE FROM doc_updates WHERE doc_id=? AND seq<=?", id, through)
        // Split only the batch straddling the new checkpoint.
        const partial = await this.db.get<{ data: Uint8Array; lengths: number[]; seq: number }>(
          "SELECT data,lengths,seq FROM doc_updates WHERE doc_id=? ORDER BY seq LIMIT 1",
          id,
        )
        if (partial) {
          const cut = partial.lengths.length - (partial.seq - through)
          if (cut > 0)
            await this.db.run(
              "UPDATE doc_updates SET data=?,lengths=? WHERE doc_id=? AND seq=?",
              partial.data.subarray(partial.lengths.slice(0, cut).reduce((a, b) => a + b, 0)),
              `{${partial.lengths.slice(cut).join(",")}}`,
              id,
              partial.seq,
            )
        }
      }
      // Consecutive edits by one writer share a row, preserving every revision.
      for (
        let i = Math.max(live.saved, through) - live.checkpoint_revision;
        i < live.tail.length;
      ) {
        const start = i,
          by = live.tail[i]!.by
        while (i < live.tail.length && live.tail[i]!.by === by) i++
        const batch = live.tail.slice(start, i)
        await this.db.run(
          "INSERT INTO doc_updates(doc_id,seq,data,lengths,by,at) VALUES (?,?,?,?,?,?)",
          id,
          live.checkpoint_revision + i,
          Buffer.concat(batch.map((c) => c.data)),
          `{${batch.map((c) => c.data.length).join(",")}}`,
          by,
          batch.at(-1)!.at,
        )
      }
      for (const [client, email] of live.unsavedClients)
        await this.db.run(
          "INSERT INTO doc_clients(doc_id,client,email) VALUES (?,?,?) ON CONFLICT DO NOTHING",
          id,
          client,
          email,
        )
      await this.db.run(
        "UPDATE docs SET title=?,updated_at=?,revision=?,last_by=? WHERE id=?",
        title,
        updatedAt,
        live.revision,
        live.last_by,
        id,
      )
      if (publish)
        await this.db.run(
          "UPDATE docs SET text=?,excerpt=?,projected=? WHERE id=?",
          live.text,
          excerptOf(live.text),
          live.revision,
          id,
        )
      if (!snapshot || live.cached !== live.revision) return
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
      const restoring = reason.startsWith("restored")
      if (before && before.cached === before.revision && before.revision !== last?.revision)
        await keep(before, restoring ? "before restore" : "before write", before.last_by)
      if (live.revision !== (before ?? last)?.revision || restoring)
        await keep(live, reason, actor ?? live.last_by)
      if (n !== last?.n) await this.prune(id, at)
    })
    live.generation++
    if (publish) {
      live.projected = live.revision
      live.projectedAt = now
    }
    live.unsavedClients.clear()
    live.tail.splice(0, drop)
    live.checkpoint = checkpoint
    live.checkpoint_revision = through
    live.saved = live.revision
  }
  private async flush(live: Live, reason: string) {
    if (reason === "edited" && live.saved === live.revision && live.projected === live.revision)
      return
    // Durability is independent of Markdown rendering. Never wait for a
    // worker or a projection retry before committing the binary tail.
    if (live.saved !== live.revision) await this.save(live, "binary")
    await this.save(live, reason)
    clearTimeout(live.timer)
    live.timer = undefined
    if (live.projected !== live.revision)
      this.schedule(live, Math.max(projectionMs, live.retryAt - Date.parse(this.stamp())))
  }
  async update(
    id: string,
    input: { text?: string; revision?: number; title?: string; by: string },
  ) {
    this.requireWriter()
    if (
      input.text !== undefined &&
      (!Number.isSafeInteger(input.revision) || (input.revision ?? 0) < 1)
    )
      throw new DocError("Read the Doc first and supply its positive integer revision with text")
    return this.write(id, input)
  }
  async restore(id: string, n: number, by: string) {
    this.requireWriter()
    const snapshot = await this.snapshot(id, n)
    return this.write(id, { text: snapshot.text, by }, n)
  }
  private async write(
    id: string,
    input: { text?: string; revision?: number; title?: string; by: string },
    restore?: number,
  ) {
    const title = input.title === undefined ? undefined : cleanTitle(input.title)
    if (input.text === undefined)
      return this.serial(id, async () => {
        const live = await this.load(id)
        if (title !== undefined && title !== live.meta.title) {
          const next = {
            ...live,
            meta: { ...live.meta, title, updatedAt: this.stamp() },
            tail: live.tail.slice(),
          }
          await this.refresh(live)
          next.text = live.text
          next.cached = live.cached
          next.retryAt = live.retryAt
          next.failures = live.failures
          await this.save(next, "write", live, input.by)
          Object.assign(live, next)
          if (live.cached !== live.revision) this.schedule(live, projectionMs)
        } else await this.refresh(live)
        return bodyOf(live)
      })
    const submitted = input.text
    const parsed = await parse(submitted, parseSubmission)
    // Keep this exact replica alive through preparation. Neither a socket edit
    // nor another successful API write replaces its identity.
    const snapshot = await this.serial(id, async () => {
      const live = await this.load(id)
      const revision = input.revision ?? live.revision
      if (revision < live.checkpoint_revision || revision > live.revision) {
        await this.refresh(live)
        conflict(live)
      }
      const task = {
        op: "revision" as const,
        checkpoint: live.checkpoint,
        tail: live.tail.map((change) => change.data),
        baseCount: revision - live.checkpoint_revision,
        current: live.cached === live.revision ? live.text : undefined,
        submitted,
        parsed,
      }
      live.pins++
      return { live, revision: live.revision, vector: Y.snapshot(live.doc), task }
    })
    try {
      const plan = await prepareRevision(snapshot.task)
      return await this.serial(id, async () => {
        const live = await this.load(id)
        if (live !== snapshot.live) {
          await this.refresh(live)
          throw new DocError("The Doc replica changed. Read again and retry", 409, {
            text: live.text,
            revision: live.cached,
          })
        }
        const moved = live.revision !== snapshot.revision
        if (moved) await this.refresh(live)
        else {
          live.text = sized(plan.before)
          live.cached = live.revision
        }
        const update = plan.update
        if (update === "conflict" || (moved && overlaps(snapshot.vector, live.doc, plan.touched)))
          conflict(live)
        if (!update && (title === undefined || title === live.meta.title) && restore === undefined)
          return bodyOf(live)
        const at = this.stamp(),
          by = input.by
        const next = {
          ...live,
          meta: { ...live.meta, title: title ?? live.meta.title, updatedAt: at },
          tail: live.tail.slice(),
        }
        try {
          if (update) {
            // Apply the prepared transaction to the latest state. Never store
            // a delta whose dependencies failed to resolve on this replica.
            next.doc = checkedReplica(live.doc, update)
            next.stateBytes = checkBinary(Y.encodeStateAsUpdate(next.doc)).length
            next.text = sized(moved ? await project(next.doc) : plan.text)
            next.textBudget = Buffer.byteLength(next.text)
            next.failures = 0
            next.retryAt = 0
            next.tail.push({ data: update, by, at })
            next.last_by = by
            next.revision++
            next.cached = next.revision
          }
          await this.save(next, restore === undefined ? "write" : `restored ${restore}`, live, by)
        } catch (error) {
          if (next.doc !== live.doc) next.doc.destroy()
          throw error
        }
        clearTimeout(live.timer)
        next.timer = undefined
        if (update) live.doc.destroy()
        Object.assign(live, next)
        if (update)
          this.emit(id, {
            by,
            origin: restore === undefined ? "api" : "restore",
            revision: live.revision,
            update,
            fragment: live.doc.getXmlFragment("rich"),
          })
        return bodyOf(live)
      })
    } finally {
      snapshot.live.pins--
      if (!this.queues.has(id)) this.release(id)
    }
  }
  async close() {
    this.closing = true
    await Promise.all(this.queues.values())
    const failures: unknown[] = []
    for (const live of this.live.values()) {
      clearTimeout(live.timer)
      try {
        if (this.writer) await this.flush(live, "left")
      } catch (error) {
        failures.push(error)
      } finally {
        live.doc.destroy()
      }
    }
    this.live.clear()
    if (failures.length) throw new AggregateError(failures, "Failed to flush Docs")
  }
}
