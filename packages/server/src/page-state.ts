import type { Database } from "bun:sqlite"
import { ActionError } from "./actions.ts"

// Both lasso listeners admit the same owner. Guests at the edge have their
// own identities, supplied by the share rather than by this server.
export const stateViewer = "owner"
export const storageLimit = 2 * 1024 * 1024
export type StateScope = "shared" | "mine"
export interface StateAddress {
  page: string
  id: string
  scope: StateScope
  viewer: string
}

const where = "page = ? AND page_id = ? AND scope = ? AND viewer = ?"
const address = ({ page, id, scope, viewer }: StateAddress): [string, string, string, string] => [
  page,
  id,
  scope,
  scope === "mine" ? viewer : "",
]
function checkKey(key: string) {
  if (typeof key !== "string" || !key.length || Array.from(key).length > 200 || key.includes("\0"))
    throw new ActionError("State keys must be 1 to 200 characters without NUL.")
}

/** State belongs to the page even while its tab is closed. All its viewers
 * share a quota, so checking the total and writing must be one transaction. */
export class PageState {
  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS page_state (
      page TEXT NOT NULL, page_id TEXT NOT NULL, scope TEXT NOT NULL, viewer TEXT NOT NULL,
      key TEXT NOT NULL, value TEXT NOT NULL, rev BIGINT NOT NULL, at BIGINT NOT NULL, "by" TEXT NOT NULL,
      PRIMARY KEY (page,page_id,scope,viewer,key)
    );
    CREATE TABLE IF NOT EXISTS page_state_revisions (
      page TEXT NOT NULL, page_id TEXT NOT NULL, rev BIGINT NOT NULL,
      PRIMARY KEY (page,page_id)
    );
    INSERT INTO page_state_revisions (page,page_id,rev)
      SELECT page,page_id,MAX(rev) FROM page_state GROUP BY page,page_id
      ON CONFLICT (page,page_id) DO NOTHING`)
  }

  // Keep the counter when the last key goes away. A recreated key must be
  // newer than the deletion a different shell may still be processing.
  private next(at: StateAddress) {
    return this.db
      .query<
        { rev: number },
        [string, string]
      >(`INSERT INTO page_state_revisions (page,page_id,rev) VALUES (?,?,1)
      ON CONFLICT (page,page_id) DO UPDATE SET rev=page_state_revisions.rev+1 RETURNING rev`)
      .get(at.page, at.id)!.rev
  }

  async get(at: StateAddress, key: string) {
    checkKey(key)
    const row = this.db
      .query<{ value: string; rev: number }, string[]>(
        `SELECT value, rev FROM page_state WHERE ${where} AND key = ?`,
      )
      .get(...address(at), key)
    return row ? { value: JSON.parse(row.value) as unknown, rev: row.rev } : { rev: 0 }
  }

  async set(at: StateAddress, key: string, value: unknown, by: string) {
    checkKey(key)
    const text = JSON.stringify(value)
    if (text === undefined) throw new ActionError("Give a JSON value to store.")
    const bytes = Buffer.byteLength(text)
    if (bytes > 256 * 1024) throw new ActionError("A state value can use at most 256 KiB.", 413)
    const args = address(at)
    return this.db
      .transaction(() => {
        const previous = this.db
          .query<{ rev: number; bytes: number }, string[]>(
            `SELECT rev, octet_length(value) AS bytes FROM page_state WHERE ${where} AND key = ?`,
          )
          .get(...args, key)
        const totals = this.db
          .query<{ page_id: string; n: number; bytes: number }, [string]>(
            `SELECT page_id, COUNT(*) AS n, SUM(octet_length(value)) AS bytes FROM page_state WHERE page = ? GROUP BY page_id`,
          )
          .all(at.page)
        const current = totals.find((row) => row.page_id === at.id)
        const delta = bytes - (previous?.bytes ?? 0)
        if (!previous && (current?.n ?? 0) >= 5000)
          throw new ActionError("A page can keep at most 5,000 state keys.", 413)
        if ((current?.bytes ?? 0) + delta > 10 * 1024 * 1024)
          throw new ActionError("A page can keep at most 10 MiB of state.", 413)
        if (totals.reduce((sum, row) => sum + row.bytes, delta) > 50 * 1024 * 1024)
          throw new ActionError("A pane can keep at most 50 MiB across its pages.", 413)
        if (at.scope === "mine" && key.startsWith("ls:")) {
          const used = this.db
            .query<{ bytes: number }, string[]>(
              `SELECT COALESCE(SUM(octet_length(value)),0) AS bytes FROM page_state WHERE ${where} AND substr(key,1,3)='ls:'`,
            )
            .get(...args)!.bytes
          if (used + delta > storageLimit)
            throw new ActionError("localStorage can keep at most 2 MiB per viewer.", 413)
        }
        const rev = this.next(at)
        this.db
          .query(`INSERT INTO page_state (page,page_id,scope,viewer,key,value,rev,at,"by") VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT (page,page_id,scope,viewer,key) DO UPDATE SET value=excluded.value, rev=excluded.rev, at=excluded.at, "by"=excluded."by"`)
          .run(...args, key, text, rev, Date.now(), by)
        return rev
      })
      .immediate()
  }

  async delete(at: StateAddress, key: string) {
    checkKey(key)
    return this.db
      .transaction(() => {
        const removed = this.db
          .query(`DELETE FROM page_state WHERE ${where} AND key = ?`)
          .run(...address(at), key)
        return removed.changes ? this.next(at) : 0
      })
      .immediate()
  }

  async keys(at: StateAddress, prefix = "") {
    return this.db
      .query<{ key: string }, string[]>(`SELECT key FROM page_state WHERE ${where} ORDER BY key`)
      .all(...address(at))
      .map((row) => row.key)
      .filter((key) => key.startsWith(prefix))
  }

  /** Count the stored JSON bytes, independent of HTML escaping. For an
   * oversized existing store, keep enough metadata to clear every key. */
  async entries(at: StateAddress, prefix: string, maxBytes: number) {
    const entries: Array<[string, unknown, number]> = []
    const omitted: Array<[string, number, number]> = []
    let bytes = 0
    for (const row of this.db
      .query<
        { key: string; value: string; rev: number },
        [...ReturnType<typeof address>, number, string]
      >(`SELECT key,value,rev FROM page_state WHERE ${where} AND substr(key,1,?) = ? ORDER BY key`)
      .iterate(...address(at), Array.from(prefix).length, prefix)) {
      const size = Buffer.byteLength(row.value)
      if (bytes + size > maxBytes) omitted.push([row.key, size, row.rev])
      else {
        bytes += size
        entries.push([row.key, JSON.parse(row.value), row.rev])
      }
    }
    return { entries, omitted }
  }

  async forget(page: string, id?: string) {
    this.db
      .transaction(() => {
        for (const table of ["page_state", "page_state_revisions"]) {
          if (id === undefined) this.db.query(`DELETE FROM ${table} WHERE page = ?`).run(page)
          else this.db.query(`DELETE FROM ${table} WHERE page = ? AND page_id = ?`).run(page, id)
        }
      })
      .immediate()
  }
}
