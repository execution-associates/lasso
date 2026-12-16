import { inject, isDocument, pageHeaders } from "../../server/src/page-document.ts"
import { eventName, type PageEventsConfig } from "../../server/src/page-event-types.ts"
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
    path.length <= 1024 &&
    !/[\\?#\p{Cc}]/u.test(path) &&
    !/%(?:2e|2f|5c)/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  )
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
function validEvents(events: unknown) {
  if (
    !record(events) ||
    Object.keys(events).some((k) => !["fields", "deliver", "forward"].includes(k))
  )
    return false
  const { forward = [], deliver = {}, fields = {} } = events
  return (
    Array.isArray(forward) &&
    forward.length <= 32 &&
    forward.every(
      (r) =>
        record(r) &&
        typeof r.on === "string" &&
        ["click", "submit", "change", "input"].includes(r.on) &&
        typeof r.selector === "string" &&
        r.selector.length <= 256 &&
        typeof r.name === "string" &&
        eventName.test(r.name) &&
        (r.pick === undefined ||
          (Array.isArray(r.pick) && r.pick.every((k: unknown) => typeof k === "string"))),
    ) &&
    record(deliver) &&
    Object.entries(deliver).every(
      ([k, v]) =>
        (k === "*" || eventName.test(k)) &&
        typeof v === "string" &&
        ["now", "idle", "hold"].includes(v),
    ) &&
    record(fields) &&
    Object.entries(fields).every(
      ([k, v]) =>
        eventName.test(k) &&
        record(v) &&
        Object.values(v).every(
          (n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 4000,
        ),
    )
  )
}
function byteRange(header: string, size: number) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (!m[1] && !m[2]) || (m[1] && m[2] && Number(m[2]) < Number(m[1]))) return null
  const offset = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])),
    end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  if (offset <= end) return { offset, length: end - offset + 1 }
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
  private collecting: Promise<void> = Promise.resolve()
  private async collect() {
    let cursor: string | undefined
    do {
      const page = await this.bucket.list({ prefix: this.prefix, ...(cursor ? { cursor } : {}) })
      const keep = new Set<string>()
      for (const row of this.sql.exec("SELECT manifest FROM versions"))
        for (const f of (JSON.parse(String(row.manifest)) as Manifest).files)
          keep.add(this.prefix + f.sha256)
      const stale = page.objects.map((o) => o.key).filter((k) => !keep.has(k))
      if (stale.length) await this.bucket.delete(stale)
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor)
  }
  async stage(input: Manifest) {
    await this.collecting
    const paths = new Set(),
      hashes = new Map<string, number>()
    let total = 0
    if (
      !Array.isArray(input.files) ||
      input.files.length > 500 ||
      !input.files.every(record) ||
      (input.events !== undefined && !validEvents(input.events))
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
      if (size > 25 * 1024 * 1024)
        return new Response("Each file, including an HTML document, must fit in 25 MiB.", {
          status: 413,
        })
      if (total > 100 * 1024 * 1024)
        return new Response("A Page must fit in 100 MiB.", { status: 413 })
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
  async publish(version: string, notify: () => Promise<unknown>) {
    if (this.live()?.version === version) return false
    const row = this.sql
      .exec("SELECT manifest FROM versions WHERE slot='stage' AND version=?", version)
      .toArray()[0]
    if (!row) throw fail(409)
    const { files } = JSON.parse(String(row.manifest)) as Manifest
    for (const [sha, size] of new Map(files.map((f) => [f.sha256, f.size])))
      if ((await this.bucket.head(this.prefix + sha))?.size !== size) throw fail(409)
    if (
      !this.sql.exec("SELECT 1 FROM versions WHERE slot='stage' AND version=?", version).toArray()
        .length
    )
      throw fail(409)
    this.sql.exec("UPDATE OR REPLACE versions SET slot='previous' WHERE slot='live'")
    if (
      !this.sql.exec(
        "UPDATE OR REPLACE versions SET slot='live' WHERE slot='stage' AND version=?",
        version,
      ).rowsWritten
    )
      throw fail(409)
    this.sql.exec("DELETE FROM capabilities")
    this.collecting = notify()
      .then(() => this.collect())
      .catch(() => console.warn("Page blob cleanup will retry on publication."))
    await this.collecting
    return true
  }
  bridgeSecret(token: string, session: string) {
    return this.signer.sign(JSON.stringify(["bridge", token, session]))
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
    const [, token, raw] = match
    let path: string
    try {
      path = decodeURIComponent(raw!)
    } catch {
      return fail()
    }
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
        `SELECT json_extract(f.value,'$.sha256') sha,json_extract(f.value,'$.size') size FROM versions,json_each(manifest,'$.files') f WHERE slot='live' AND version=? AND json_extract(f.value,'$.path')=? LIMIT 1`,
        live.version,
        path,
      )
      .toArray()[0]
    if (!file) return fail()
    const html = /\.html?$/i.test(path),
      doc = html && isDocument(req),
      size = Number(file.size)
    const header = doc ? null : req.headers.get("range"),
      range = header ? byteRange(header, size) : undefined
    if (header && range === undefined)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}`, "Access-Control-Allow-Origin": "*" },
      })
    const object = await this.bucket.get(this.prefix + String(file.sha), range ? { range } : {})
    const viewer = guests.viewer(session ?? "")
    if (
      !object ||
      this.live()?.version !== live.version ||
      guests.config()?.base !== c.base ||
      guests.config()?.visibility !== c.visibility ||
      ((!pub || device) && !viewer)
    )
      return fail()
    const ext = path.split(".").pop()!.toLowerCase()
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
    if (!doc) {
      headers.set("Accept-Ranges", "bytes")
      if (range)
        headers.set(
          "Content-Range",
          `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`,
        )
      return new Response(object.body, { headers, status: range ? 206 : 200 })
    }
    const secret = await this.bridgeSecret(token!, pub ? "" : (session ?? ""))
    return new Response(
      injectStream(
        object.body,
        live.events,
        viewer ? store.entries(viewer.id) : { entries: [], omitted: [] },
        secret,
      ),
      { headers },
    )
  }
}

// Read through the opening tags only. Leave incomplete UTF-8 at the cut in the raw tail.
function injectStream(
  body: ReadableStream<Uint8Array>,
  ...args: Parameters<typeof inject> extends [unknown, ...infer T] ? T : never
) {
  const reader = body.getReader()
  let first = true
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!first) {
        const part = await reader.read()
        if (part.done) controller.close()
        else controller.enqueue(part.value)
        return
      }
      first = false
      const head = new Uint8Array(65536)
      let n = 0,
        tail: Uint8Array | undefined
      while (n < head.length) {
        const part = await reader.read()
        if (part.done) break
        const take = Math.min(head.length - n, part.value.length)
        head.set(part.value.subarray(0, take), n)
        n += take
        if (take < part.value.length) tail = part.value.subarray(take)
      }
      let end = n
      if (n === head.length) {
        do {
          end--
        } while (end > 0 && (head[end]! & 192) === 128)
      }
      controller.enqueue(new TextEncoder().encode(inject(head.subarray(0, end), ...args)))
      if (end < n) controller.enqueue(head.subarray(end, n))
      if (tail) controller.enqueue(tail)
    },
    cancel: (reason) => reader.cancel(reason),
  })
}
