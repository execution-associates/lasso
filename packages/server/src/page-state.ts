import type { Db } from "@throne/chat-server/pg"
import { ActionError } from "./actions.ts"
import { FORMER_NAME } from "@throne/protocol"

// Both throne listeners admit the same owner. Guests at the edge have their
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
  constructor(private readonly db: Db) {}

  async get(at: StateAddress, key: string) {
    checkKey(key)
    const row = await this.db.get<{ value: string; rev: number }>(
      `SELECT value, rev FROM page_state WHERE ${where} AND key = ?`,
      ...address(at),
      key,
    )
    return row ? { value: JSON.parse(row.value) as unknown, rev: row.rev } : { rev: 0 }
  }

  async set(at: StateAddress, key: string, value: unknown, by: string) {
    return this.store(at, key, value, by)
  }
  private async store(
    at: StateAddress,
    key: string,
    value: unknown,
    by: string,
    incoming?: number,
  ) {
    checkKey(key)
    const text = JSON.stringify(value)
    if (text === undefined) throw new ActionError("Give a JSON value to store.")
    const bytes = Buffer.byteLength(text)
    if (bytes > 256 * 1024) throw new ActionError("A state value can use at most 256 KiB.", 413)
    const args = address(at)
    return this.db.tx(async () => {
      const shared = !!(await this.db.get(
        "SELECT 1 FROM shares WHERE page=? AND page_id=? AND status<>'deleting'",
        at.page,
        at.id,
      ))
      const keyBytes = shared && at.scope === "shared" ? "+octet_length(key)" : ""
      const totals = (await this.db.get<{
        previous: number | null
        n: number
        used: number
        pane: number
        storage: number
      }>(
        `SELECT max(octet_length(value)) FILTER (WHERE ${where} AND key = ?) AS previous,
          count(*) FILTER (WHERE page_id = ?) AS n,
          coalesce(sum(octet_length(value)${keyBytes}) FILTER (WHERE page_id = ?),0) AS used,
          coalesce(sum(octet_length(value)),0) AS pane,
          coalesce(sum(octet_length(value)) FILTER (WHERE ${where} AND starts_with(key,'ls:')),0) AS storage
         FROM page_state WHERE page = ? ${shared ? (at.scope === "shared" ? "AND scope='shared'" : "AND (scope='mine' OR NOT EXISTS(SELECT 1 FROM shares WHERE shares.page=page_state.page AND shares.page_id=page_state.page_id AND status<>'deleting'))") : ""}`,
        ...args,
        key,
        at.id,
        at.id,
        ...args,
        at.page,
      ))!
      const delta =
        bytes -
        (totals.previous ?? 0) +
        (keyBytes && totals.previous === null ? Buffer.byteLength(key) : 0)
      if (shared && at.scope === "shared" && totals.previous === null)
        await this.checkSlots(at, key, totals.n)
      if (totals.previous === null && totals.n >= 5000)
        throw new ActionError("A page can keep at most 5,000 state keys.", 413)
      if (totals.used + delta > 10 * 1024 * 1024)
        throw new ActionError("A page can keep at most 10 MiB of state.", 413)
      if (!(shared && at.scope === "shared") && totals.pane + delta > 50 * 1024 * 1024)
        throw new ActionError("A pane can keep at most 50 MiB across its pages.", 413)
      if (at.scope === "mine" && key.startsWith("ls:") && totals.storage + delta > storageLimit)
        throw new ActionError("localStorage can keep at most 2 MiB per viewer.", 413)
      // merge() already advanced the page clock. Store that peer's exact revision.
      const rev =
        incoming ??
        (await this.db.get<{ rev: number }>(
          `INSERT INTO page_state_revisions (page,page_id,rev) VALUES (?,?,1)
         ON CONFLICT (page,page_id) DO UPDATE SET rev=page_state_revisions.rev+1 RETURNING rev`,
          at.page,
          at.id,
        ))!.rev
      await this.db.run(
        `INSERT INTO page_state (page,page_id,scope,viewer,key,value,rev,at,"by",source)
        VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (page,page_id,scope,viewer,key) DO UPDATE SET source=excluded.source,value=excluded.value, rev=excluded.rev, at=excluded.at, "by"=excluded."by"`,
        ...args,
        key,
        text,
        rev,
        Date.now(),
        by,
        incoming === undefined ? FORMER_NAME : "edge",
      )
      if (shared && at.scope === "shared")
        await this.db.run(
          "DELETE FROM page_deletes WHERE page=? AND page_id=? AND key=?",
          at.page,
          at.id,
          key,
        )
      return rev
    })
  }

  // Keep the counter even when the last key goes away.
  async delete(at: StateAddress, key: string) {
    checkKey(key)
    return this.db.tx(async () => {
      const row = await this.db.get<{ rev: number }>(
        `WITH removed AS (
      DELETE FROM page_state WHERE ${where} AND key = ? RETURNING page,page_id)
      UPDATE page_state_revisions r SET rev=r.rev+1 FROM removed d
      WHERE r.page=d.page AND r.page_id=d.page_id RETURNING r.rev`,
        ...address(at),
        key,
      )
      if (row && at.scope === "shared") await this.tombstone(at, key, row.rev, FORMER_NAME)
      return row?.rev ?? 0
    })
  }
  private async checkSlots(at: StateAddress, key: string, n: number) {
    const deleted = await this.db.get<{ n: number }>(
      "SELECT count(*) AS n FROM page_deletes WHERE page=? AND page_id=? AND key<>?",
      at.page,
      at.id,
      key,
    )
    if (n + deleted!.n >= 5000)
      throw new ActionError("Shared state can keep at most 5,000 keys including deletions.", 413)
  }
  async acknowledge(page: string, id: string, key: string, rev: number) {
    await this.db.run(
      "DELETE FROM page_deletes WHERE page=? AND page_id=? AND key=? AND rev=?",
      page,
      id,
      key,
      rev,
    )
  }
  private async tombstone(at: StateAddress, key: string, rev: number, source: string) {
    await this.db.run(
      "INSERT INTO page_deletes(page,page_id,key,rev,source) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM shares WHERE page=? AND page_id=? AND status<>'deleting') ON CONFLICT(page,page_id,key) DO UPDATE SET rev=excluded.rev,source=excluded.source",
      at.page,
      at.id,
      key,
      rev,
      source,
      at.page,
      at.id,
    )
  }
  async merge(at: StateAddress, key: string, value: unknown, rev: number, by: string) {
    checkKey(key)
    if (
      at.scope !== "shared" ||
      !Number.isSafeInteger(rev) ||
      rev < 1 ||
      rev >= Number.MAX_SAFE_INTEGER ||
      typeof by !== "string" ||
      by.includes("\0") ||
      by.length > 320
    )
      throw Error("Invalid shared change")
    return this.db.tx(async () => {
      const args = [at.page, at.id, key]
      await this.db.run(
        "INSERT INTO page_state_revisions VALUES (?,?,?) ON CONFLICT(page,page_id) DO UPDATE SET rev=greatest(page_state_revisions.rev,excluded.rev)",
        at.page,
        at.id,
        rev,
      )
      const old = await this.db.get<{ rev: number }>(
        `SELECT rev FROM page_state WHERE page=? AND page_id=? AND key=? AND scope='shared' UNION ALL SELECT rev FROM page_deletes WHERE page=? AND page_id=? AND key=?`,
        ...args,
        ...args,
      )
      if (old && old.rev >= rev) return false
      if (value === undefined) {
        if (!old)
          await this.checkSlots(
            at,
            key,
            (await this.db.get<{ n: number }>(
              "SELECT count(*) AS n FROM page_state WHERE page=? AND page_id=? AND scope='shared'",
              at.page,
              at.id,
            ))!.n,
          )
        await this.db.run(
          `DELETE FROM page_state WHERE page=? AND page_id=? AND key=? AND scope='shared'`,
          ...args,
        )
        await this.tombstone(at, key, rev, "edge")
      } else {
        await this.store(at, key, value, by, rev)
      }
      return true
    })
  }

  async keys(at: StateAddress, prefix = "") {
    const rows = await this.db.all<{ key: string }>(
      `SELECT key FROM page_state WHERE ${where} AND starts_with(key,?) ORDER BY key COLLATE "C"`,
      ...address(at),
      prefix,
    )
    return rows.map((row) => row.key)
  }

  /** Count the stored JSON bytes, independent of HTML escaping. For an
   * oversized existing store, keep enough metadata to clear every key. */
  async entries(at: StateAddress, prefix: string, maxBytes: number) {
    const entries: Array<[string, unknown, number]> = []
    const omitted: Array<[string, number, number]> = []
    let bytes = 0
    const rows = await this.db.all<{ key: string; value: string; rev: number }>(
      `SELECT key,value,rev FROM page_state WHERE ${where} AND starts_with(key,?) ORDER BY key COLLATE "C"`,
      ...address(at),
      prefix,
    )
    for (const row of rows) {
      const size = Buffer.byteLength(row.value)
      if (bytes + size > maxBytes) omitted.push([row.key, size, row.rev])
      else {
        bytes += size
        entries.push([row.key, JSON.parse(row.value), row.rev])
      }
    }
    return { entries, omitted }
  }

  async forget(page: string, id?: string, ref?: string) {
    await this.db.tx(async () => {
      for (const table of ["page_deletes", "page_state", "page_state_revisions", "page_owners"])
        await this.db.run(
          `DELETE FROM ${table} p WHERE page=? AND (?::text IS NULL OR page_id=?) AND (?::text IS NULL OR (NOT EXISTS(SELECT 1 FROM page_owners o WHERE o.page=p.page AND o.page_id=p.page_id AND o.owner_ref<>?) AND NOT EXISTS(SELECT 1 FROM shares s WHERE s.page=p.page AND s.page_id=p.page_id AND s.owner_ref<>?)))`,
          page,
          id,
          id,
          ref,
          ref,
          ref,
        )
    })
  }
}
