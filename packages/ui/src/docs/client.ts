import { Effect, Queue, Schema, Stream } from "effect"
import { request } from "../api.ts"

export const DocKind = Schema.Literal("doc")
export type DocKind = typeof DocKind.Type

export const DocLevel = Schema.Literals(["view", "edit", "manage"])
export type DocLevel = typeof DocLevel.Type

/** One doc as a list shows it. */
export const DocSummary = Schema.Struct({
  id: Schema.String,
  kind: DocKind,
  title: Schema.String,
  owner: Schema.String,
  level: DocLevel,
  createdBy: Schema.String,
  agent: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** Out of the list, among the archived. */
  archived: Schema.Boolean,
  shared: Schema.optionalKey(Schema.Boolean),
  projectionStale: Schema.optionalKey(Schema.Boolean),
  excerpt: Schema.optionalKey(Schema.String),
})
export type DocSummary = typeof DocSummary.Type

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const DocRead = Schema.Struct({
  ...DocSummary.fields,
  text: Schema.String,
  currentRevision: Schema.optionalKey(Revision),
  revision: Revision,
})
export type DocRead = typeof DocRead.Type

export const DocHistoryItem = Schema.Struct({
  n: Schema.Number,
  at: Schema.String,
  by: Schema.String,
  revision: Revision,
  reason: Schema.String,
})
export type DocHistoryItem = typeof DocHistoryItem.Type

export type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly status: number; readonly reason: string }

const decoded = async <A>(
  answer: ReturnType<typeof request>,
  read: (body: unknown) => A,
): Promise<Reply<A>> => {
  const got = await answer
  if (!got.ok) return { ok: false, status: got.status, reason: got.reason }
  try {
    return { ok: true, value: read(got.body) }
  } catch {
    return { ok: false, status: 0, reason: "throne's answer made no sense" }
  }
}

const one = (body: unknown) => Schema.decodeUnknownSync(Schema.Struct({ doc: DocRead }))(body).doc

const path = (id: string) => `/api/docs/${encodeURIComponent(id)}`

export const listDocs = (query = "", archived = false) => {
  const params = new URLSearchParams()
  if (query.trim() !== "") params.set("query", query.trim())
  if (archived) params.set("archived", "true")
  const search = params.toString()
  return decoded(
    request("GET", search === "" ? "/api/docs" : `/api/docs?${search}`),
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ docs: Schema.Array(DocSummary) }))(body).docs,
  )
}

export const createDoc = (title: string) =>
  decoded(
    request("POST", "/api/docs", {
      kind: "doc",
      title,
      text: "",
    }),
    one,
  )

export const readDoc = (id: string, at?: number) =>
  decoded(request("GET", at === undefined ? path(id) : `${path(id)}?at=${at}`), one)

export const renameDoc = (id: string, title: string) =>
  decoded(request("PATCH", path(id), { title }), one)

export const archiveDoc = (id: string) => decoded(request("POST", `${path(id)}/archive`), one)

export const unarchiveDoc = (id: string) => decoded(request("POST", `${path(id)}/unarchive`), one)

export const deleteDoc = (id: string) => decoded(request("DELETE", path(id)), () => undefined)

export const docHistory = (id: string) =>
  decoded(request("GET", `${path(id)}/history`), (body) => {
    return Schema.decodeUnknownSync(Schema.Struct({ snapshots: Schema.Array(DocHistoryItem) }))(
      body,
    ).snapshots
  })

export const restoreDoc = (id: string, at: number) =>
  decoded(request("POST", `${path(id)}/restore`, { at }), one)

/** A Doc's live socket. */
export const docSocketUrl = (id: string) => {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws"
  return `${scheme}://${window.location.host}/ws/docs/${encodeURIComponent(id)}`
}

// ---- something changed the list: every Docs view reads it again ----------------

const listeners = new Set<() => void>()

/** Says the docs changed here (made, renamed, archived, deleted), so every list reads them again. */
export const docsChanged = () => {
  for (const listener of listeners) listener()
}

/** Each time the docs changed here, for as long as it is read. */
export const docsChanges: Stream.Stream<void> = Stream.callback<void>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(changes, undefined)
        }
        listeners.add(listener)
        return listener
      }),
      (listener) => Effect.sync(() => listeners.delete(listener)),
    )
  }),
)

/** A page the Library keeps: one an agent or bot opened, kept after its tab closes (library.ts). */
export const StoredPage = Schema.Struct({
  /** Its pane's key: an agent's id, or `bot:<name>`. */
  page: Schema.String,
  id: Schema.String,
  title: Schema.String,
  path: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  /** Who opened it, by title then. */
  owner: Schema.optionalKey(Schema.String),
  openedAt: Schema.Number,
})
export type StoredPage = typeof StoredPage.Type

const libraryPath = (page: string, id: string) =>
  `/api/library/pages/${encodeURIComponent(page)}/${encodeURIComponent(id)}`

export const listLibraryPages = () =>
  decoded(
    request("GET", "/api/library/pages"),
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ pages: Schema.Array(StoredPage) }))(body).pages,
  )

export const removeLibraryPage = (page: string, id: string) =>
  decoded(request("DELETE", libraryPath(page, id)), () => undefined)

export const reopenLibraryPage = (page: string, id: string) =>
  decoded(request("POST", `${libraryPath(page, id)}/reopen`), () => undefined)
