import { inject, isDocument, pageHeaders } from "../../server/src/page-document.ts"
import type { PageEventsConfig } from "../../server/src/page-event-types.ts"
import { digest, Signer } from "./auth.ts"
import type { Guests, Config } from "./guests.ts"
import type { Store } from "./store.ts"
declare const CONTENT_TYPES: Record<string, string>
const types = CONTENT_TYPES
interface Asset {
  path: string
  size: number
  sha256: string
}
interface Manifest {
  files: Asset[]
  events?: PageEventsConfig
}
function safe(path: string) {
  return (
    typeof path === "string" &&
    !/[\\\0]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  )
}
export const fail = (status = 404) => new Response(null, { status })
export class Files {
  constructor(
    private sql: SqlStorage,
    private bucket: R2Bucket,
    private signer: Signer,
    private prefix: string,
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS versions(slot TEXT PRIMARY KEY,version TEXT,manifest TEXT);
 CREATE TABLE IF NOT EXISTS capabilities(token TEXT PRIMARY KEY,session TEXT REFERENCES sessions(id) ON DELETE CASCADE); CREATE INDEX IF NOT EXISTS by_session ON capabilities(session)`)
  }
  async remove() {
    for (;;) {
      const page = await this.bucket.list({ prefix: this.prefix, limit: 1000 })
      if (page.objects.length) await this.bucket.delete(page.objects.map((o) => o.key))
      if (!page.truncated) return
    }
  }
  live() {
    const row = this.sql
      .exec(
        "SELECT version,json_extract(manifest,'$.events') events FROM versions WHERE slot='live'",
      )
      .toArray()[0]
    return row
      ? {
          version: String(row.version),
          events: JSON.parse(String(row.events ?? "{}")) as PageEventsConfig,
        }
      : undefined
  }
  async stage(input: Manifest) {
    const paths = new Set(),
      hashes = new Map<string, number>()
    let total = 0
    if (
      !Array.isArray(input.files) ||
      (input.events?.forward && !Array.isArray(input.events.forward))
    )
      return fail(400)
    for (const { path, size, sha256 } of input.files) {
      if (
        !safe(path) ||
        paths.has(path) ||
        typeof sha256 !== "string" ||
        !digest.test(sha256) ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        (hashes.has(sha256) && hashes.get(sha256) !== size)
      )
        return fail(400)
      total += size
      if (size > 25 * 1024 * 1024 || total > 100 * 1024 * 1024) return fail(413)
      hashes.set(sha256, size)
      paths.add(path)
    }
    if (!paths.has("index.html")) return fail(400)
    const version = crypto.randomUUID()
    this.sql.exec(
      "INSERT OR REPLACE INTO versions VALUES('stage',?,?)",
      version,
      JSON.stringify(input),
    )
    const missing: string[] = []
    for (const [sha, size] of hashes)
      if ((await this.bucket.head(this.prefix + sha))?.size !== size) missing.push(sha)
    return Response.json({ version, missing })
  }
  async upload(sha: string, body: ArrayBuffer) {
    if (
      !this.sql
        .exec(
          `SELECT 1 FROM versions,json_each(manifest,'$.files') f WHERE slot='stage' AND json_extract(f.value,'$.sha256')=? AND json_extract(f.value,'$.size')=? LIMIT 1`,
          sha,
          body.byteLength,
        )
        .toArray().length
    )
      return fail(400)
    await this.bucket.put(this.prefix + sha, body, {
      sha256: sha,
      onlyIf: { etagDoesNotMatch: "*" },
    })
    return fail(204)
  }
  async publish(version: string) {
    if (this.live()?.version === version) return false
    const row = this.sql
      .exec("SELECT manifest FROM versions WHERE slot='stage' AND version=?", version)
      .toArray()[0]
    if (!row) throw fail(409)
    const { files } = JSON.parse(String(row.manifest)) as Manifest
    for (const [sha, size] of new Map(files.map((f) => [f.sha256, f.size])))
      if ((await this.bucket.head(this.prefix + sha))?.size !== size) throw fail(409)
    if (
      !this.sql.exec(
        "UPDATE OR REPLACE versions SET slot='live' WHERE slot='stage' AND version=?",
        version,
      ).rowsWritten
    )
      throw fail(409)
    this.sql.exec("DELETE FROM capabilities")
    return true
  }
  async token(base: string, version: string, session: string) {
    return this.signer.sign(JSON.stringify(["asset", base, version, session]))
  }
  remember(token: string, session: string) {
    this.sql.exec("INSERT OR REPLACE INTO capabilities VALUES(?,?)", token, session)
  }
  async serve(req: Request, route: string, c: Config, guests: Guests, store: Store) {
    const match = /^_p\/([0-9a-f]{64})\/(.+)$/.exec(route),
      live = this.live()
    if (!match || !live) return fail()
    const [, token, raw] = match,
      path = decodeURIComponent(raw!)
    if (!safe(path) || /%2f/i.test(raw!)) return fail()
    const pub = c.visibility === "public",
      cookie = await guests.session(req, c),
      device = new URL(req.url).searchParams.get("d")
    const cap = pub ? device : token
    const row = cap
      ? this.sql.exec("SELECT session FROM capabilities WHERE token=?", cap).toArray()[0]
      : undefined
    let session = row ? String(row.session) : undefined
    if (pub && device?.startsWith("d.")) {
      const i = device.lastIndexOf("."),
        id = device.slice(0, i)
      if (
        !(await this.signer.verify(
          JSON.stringify(["asset", c.base, live.version, id]),
          device.slice(i + 1),
        ))
      )
        return fail()
      session = id
    }
    if (((!pub || device !== null) && !session) || (session && cookie && session !== cookie))
      return fail()
    if (
      !(await this.signer.verify(
        JSON.stringify(["asset", c.base, live.version, pub ? "" : session]),
        token!,
      ))
    )
      return fail()
    const file = this.sql
      .exec(
        `SELECT json_extract(f.value,'$.sha256') sha FROM versions,json_each(manifest,'$.files') f WHERE slot='live' AND version=? AND json_extract(f.value,'$.path')=? LIMIT 1`,
        live.version,
        path,
      )
      .toArray()[0]
    if (!file) return fail()
    const object = await this.bucket.get(this.prefix + String(file.sha))
    const viewer = guests.viewer(session ?? "")
    if (
      !object ||
      this.live()?.version !== live.version ||
      guests.config()?.base !== c.base ||
      guests.config()?.visibility !== c.visibility ||
      ((!pub || device) && !viewer)
    )
      return fail()
    const html = /\.html?$/i.test(path),
      ext = path.split(".").pop()!.toLowerCase()
    const headers = new Headers({
      ...pageHeaders,
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "private, no-store, no-transform",
    })
    if (!html)
      headers.set(
        "Content-Type",
        Object.hasOwn(types, ext) ? types[ext]! : "application/octet-stream",
      )
    if (!html || !isDocument(req)) return new Response(object.body, { headers })
    const content = new Uint8Array(await object.arrayBuffer())
    return new Response(
      inject(
        content,
        live.events,
        viewer ? store.entries(viewer.id) : { entries: [], omitted: [] },
      ),
      { headers },
    )
  }
}
