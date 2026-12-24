/**
 * The Admin API: what the `chat` CLI does, for another program on the same
 * host. It has a listener of its own (`THRONE_CHAT_ADMIN_PORT`), never the one
 * people and bots use, and one credential: the admin token (`pa_…`), made by
 * `chat admin-token` and kept as its hash.
 *
 * A request is looked at in this order, and each check refuses the same way
 * whatever the path: its Host must be a loopback name (a page that reached
 * this port by DNS rebinding sends another), it must carry no Origin (no
 * browser page is a client of this API), and its bearer must be the admin
 * token. A token is in the response that makes it and nowhere afterwards.
 * The routes are `adminActions`, served here and nowhere else over HTTP.
 */
import { decode } from "@throne/chat-protocol"
import type { Schema } from "effect"
import { adminActions, match, statusOf } from "./actions.ts"
import { ApiError, invalid, notFound, unauthorized } from "./errors.ts"
import type { Store } from "./store.ts"

const MAX_BODY = 64 * 1024
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
}
const json = (status: number, payload: unknown): Response =>
  new Response(JSON.stringify(payload), { status, headers: HEADERS })

const forbidden = () => new ApiError(403, "forbidden", "Forbidden.")

/** `127.0.0.1`, `localhost` or `[::1]`, with or without a port. */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i

async function body<S extends Schema.Top>(req: Request, schema: S): Promise<S["Type"]> {
  if (Number(req.headers.get("content-length") ?? "0") > MAX_BODY) throw invalid()
  const raw = await req.text()
  if (raw.length > MAX_BODY) throw invalid()
  let parsed: unknown
  try {
    parsed = raw === "" ? {} : JSON.parse(raw)
  } catch {
    throw invalid()
  }
  const out = decode(schema, parsed)
  if (out === undefined) throw invalid()
  return out
}

export function createAdmin(store: Store): { fetch(req: Request): Promise<Response> } {
  async function route(req: Request, url: URL, path: string[]): Promise<Response> {
    if (path.length > 5) throw notFound()
    const found = match(
      adminActions,
      req.method,
      path.map((p) => decodeURIComponent(p)),
    )
    if (!found) throw notFound()
    const { action, params } = found
    const input = action.input ? await body(req, action.input) : undefined
    const out = await action.run({ store }, { params, query: url.searchParams, input })
    return json(statusOf(action, out), out)
  }

  return {
    async fetch(req) {
      try {
        if (!LOOPBACK_HOST.test(req.headers.get("host") ?? "")) throw forbidden()
        if (req.headers.get("origin") !== null) throw forbidden()
        if (req.headers.get("sec-fetch-site") === "cross-site") throw forbidden()
        // Authentication before routing: without the token, no route exists.
        const h = req.headers.get("authorization") ?? ""
        if (!h.startsWith("Bearer ") || !(await store.authAdmin(h.slice(7).trim())))
          throw unauthorized()
        const url = new URL(req.url)
        const path = url.pathname.split("/").filter(Boolean)
        if (path[0] !== "admin" || path[1] !== "v1") throw notFound()
        return await route(req, url, path.slice(2))
      } catch (err) {
        if (err instanceof ApiError) return json(err.status, err.body())
        if (err instanceof URIError) return json(404, notFound().body())
        return json(500, { error: { code: "internal", message: "Internal error." } })
      }
    },
  }
}
