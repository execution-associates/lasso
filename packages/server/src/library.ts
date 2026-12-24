// The Library's pages: every page an agent opened (open_page), kept after its
// tab closes or its agent ends, until the person removes it. A pane holds a
// page only while its tab is open (api-settings.ts keptPages); this table is
// where the page outlives it, so the Library can list it and /api/pages can
// still serve its file (pages.ts servePage). Its events and state stay with
// the pane: a page kept here only shows.
import type { Db } from "@throne/chat-server/pg"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { keepOpenedPage, readUiState, type PaneKeptPage } from "./api-settings.ts"

const seededKey = "library_seeded"

/** How many pages the Library keeps; the least recently opened go first. */
export const libraryLimit = 500

interface Row {
  readonly page: string
  readonly page_id: string
  readonly title: string
  readonly path: string | null
  readonly host: string | null
  readonly url: string | null
  readonly folder: boolean
  readonly nonce: string | null
  /** The terminal that opened it, where its events go. */
  readonly address: string | null
  readonly owner: string | null
  readonly opened_at: string | number
}

/** A page as the Library lists it. */
export interface LibraryPage {
  /** Its pane's key: an agent's id, or `bot:<name>`. */
  readonly page: string
  readonly id: string
  readonly title: string
  readonly path?: string
  readonly host?: string
  readonly url?: string
  /** The agent or bot that opened it, by its title then. */
  readonly owner?: string
  readonly openedAt: number
}

const listed = (row: Row): LibraryPage => ({
  page: row.page,
  id: row.page_id,
  title: row.title,
  ...(row.url !== null ? { url: row.url } : {}),
  ...(row.path !== null ? { path: row.path } : {}),
  ...(row.host !== null ? { host: row.host } : {}),
  ...(row.owner !== null ? { owner: row.owner } : {}),
  openedAt: Number(row.opened_at),
})

/** The page as its pane would keep it, for serving its file. */
const kept = (row: Row): PaneKeptPage =>
  row.url !== null
    ? { url: row.url, title: row.title, ...(row.address !== null ? { address: row.address } : {}) }
    : {
        path: row.path ?? "",
        title: row.title,
        ...(row.address !== null ? { address: row.address } : {}),
        ...(row.host !== null ? { host: row.host } : {}),
        ...(row.folder ? { folder: true } : {}),
        ...(row.nonce !== null ? { nonce: row.nonce } : {}),
      }

/**
 * Keeps a page in the Library as it was just opened: its source, title and
 * time, and who opened it when that is known (a move keeps the one it had).
 */
export async function keepLibraryPage(
  store: Db,
  page: string,
  id: string,
  opened: PaneKeptPage,
  owner?: string,
): Promise<void> {
  const file = "path" in opened ? opened : undefined
  await store.run(
    `INSERT INTO library_pages(page,page_id,title,path,host,url,folder,nonce,address,owner,opened_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(page,page_id) DO UPDATE SET title=excluded.title,path=excluded.path,
       host=excluded.host,url=excluded.url,folder=excluded.folder,nonce=excluded.nonce,
       address=COALESCE(excluded.address,library_pages.address),
       owner=COALESCE(excluded.owner,library_pages.owner),opened_at=excluded.opened_at`,
    page,
    id,
    opened.title,
    file?.path ?? null,
    file?.host ?? null,
    "url" in opened ? opened.url : null,
    file?.folder === true,
    file?.nonce ?? null,
    opened.address ?? null,
    owner?.trim() ? owner.trim().slice(0, 120) : null,
    opened.openedAt ?? Date.now(),
  )
  await store.run(
    `DELETE FROM library_pages WHERE (page,page_id) IN (
       SELECT page,page_id FROM library_pages ORDER BY opened_at DESC OFFSET ?)`,
    libraryLimit,
  )
}

/** A page that moved to another pane (a share's takeover) is listed under it. */
export async function moveLibraryPage(store: Db, from: string, page: string, id: string) {
  if (from === page) return
  await store.run("DELETE FROM library_pages WHERE page=? AND page_id=?", page, id)
  await store.run("UPDATE library_pages SET page=? WHERE page=? AND page_id=?", page, from, id)
}

/** A page the Library keeps, as its pane would, or undefined. */
export async function libraryPage(
  store: Db,
  page: string,
  id: string,
): Promise<PaneKeptPage | undefined> {
  const row = await store.get<Row>(
    "SELECT * FROM library_pages WHERE page=? AND page_id=?",
    page,
    id,
  )
  return row ? kept(row) : undefined
}

/**
 * The Library's pages, newest first. The pages panes held before the Library
 * kept pages are kept once, the first time it is read.
 */
export async function listLibraryPages(store: Db): Promise<ReadonlyArray<LibraryPage>> {
  await store.tx(async () => {
    const seeded = await store.run(
      "INSERT INTO kv(key,value) VALUES(?,'1') ON CONFLICT DO NOTHING",
      seededKey,
    )
    if (seeded.changes === 0) return
    const panes = (await readUiState(store)).panes ?? {}
    for (const [page, pane] of Object.entries(panes))
      for (const [id, opened] of Object.entries(pane.pages ?? {}))
        await keepLibraryPage(store, page, id, { ...opened, openedAt: opened.openedAt ?? 0 })
  })
  const rows = await store.all<Row>(
    "SELECT * FROM library_pages ORDER BY opened_at DESC LIMIT ?",
    libraryLimit,
  )
  return rows.map(listed)
}

/** Takes a page out of the Library; a tab still open keeps showing it. */
export async function removeLibraryPage(store: Db, page: string, id: string): Promise<boolean> {
  const { changes } = await store.run(
    "DELETE FROM library_pages WHERE page=? AND page_id=?",
    page,
    id,
  )
  return changes > 0
}

export function libraryActions(
  store: Db,
  /** Retires a page's event queue when a reopen pushes another out of its pane (page-events.ts). */
  forget?: (page: string, id?: string, ownerRef?: string) => Promise<void>,
): ReadonlyArray<ThroneAction> {
  return [
    action({
      name: "list_pages",
      description:
        "List the Library's pages: every page an agent or bot opened with open_page, newest first, kept after its tab closes or its agent ends. Each has page (its agent's id or bot:<name>), id, title, path and host (a file) or url (an address), owner (who opened it) and openedAt (ms).",
      method: "GET",
      path: "library/pages",
      input: Schema.Struct({}),
      run: async () => ({ pages: await listLibraryPages(store) }),
    }),
    action({
      name: "reopen_page",
      description:
        "Show a Library page's tab again on its agent's or bot's page, by page (its agent's id or bot:<name>) and id, as open_page left it.",
      method: "POST",
      path: "library/pages/:page/:id/reopen",
      input: Schema.Struct({ page: Schema.String, id: Schema.String }),
      run: async ({ page, id }) => {
        const row = await store.get<Row>(
          "SELECT * FROM library_pages WHERE page=? AND page_id=?",
          page,
          id,
        )
        if (!row) throw new ActionError("no such page in the Library", 404)
        // A reopen is not a new open: it keeps the time its agent opened it, in
        // its pane and the Library, so no other throne takes it for an open it
        // missed (App.ts, catchUpPages) and moves its pane over it.
        await keepOpenedPage(
          store,
          page,
          id,
          { ...kept(row), openedAt: Number(row.opened_at) },
          forget,
        )
        return { reopened: true, tab: `p:${id}` }
      },
    }),
    action({
      name: "remove_page",
      description:
        "Take a page out of the Library, by page (its agent's id or bot:<name>) and id. Its file is untouched, and a tab still open keeps showing it.",
      method: "DELETE",
      path: "library/pages/:page/:id",
      input: Schema.Struct({ page: Schema.String, id: Schema.String }),
      run: async ({ page, id }) => {
        if (!(await removeLibraryPage(store, page, id)))
          throw new ActionError("no such page in the Library", 404)
        return { removed: true }
      },
    }),
  ]
}
