/**
 * The Admin API: what the `parley` CLI does, for another program on the same
 * host. It has a listener of its own (`PARLEY_ADMIN_PORT`), never the one
 * people and bots use, and one credential: the admin token (`pa_…`), made by
 * `parley admin-token` and kept as its hash.
 *
 * A request is looked at in this order, and each check refuses the same way
 * whatever the path: its Host must be a loopback name (a page that reached
 * this port by DNS rebinding sends another), it must carry no Origin (no
 * browser page is a client of this API), and its bearer must be the admin
 * token. A token is in the response that makes it and nowhere afterwards.
 */
import {
  AdminCreateBot,
  AdminCreateDevice,
  AdminCreatePerson,
  AdminGrant,
  AdminUpdateBot,
  CreateJobRequest,
  decode,
  UpdateJobRequest,
} from "@parley/protocol"
import type { Schema } from "effect"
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
  async function route(req: Request, path: string[]): Promise<Response> {
    const [a, b, c, d, e] = path.map((p) => decodeURIComponent(p))
    const method = req.method
    if (path.length > 5) throw notFound()
    if (a === "bots" && b !== undefined && c === "jobs") {
      // A bot's jobs, watches included, as its owner's API has them.
      const bot = store.botByName(b)
      if (d === undefined && method === "GET") return json(200, { jobs: store.jobs.list(bot.id) })
      if (d === undefined && method === "POST") {
        const r = await body(req, CreateJobRequest)
        return json(201, { job: store.jobs.create(bot.id, r, "owner") })
      }
      if (d !== undefined && e === undefined && method === "PATCH") {
        const r = await body(req, UpdateJobRequest)
        return json(200, { job: store.jobs.update(bot.id, d, r) })
      }
      if (d !== undefined && e === undefined && method === "DELETE") {
        store.jobs.delete(bot.id, d)
        return json(200, { deleted: true })
      }
      if (d !== undefined && e === "run" && method === "POST") {
        return json(202, store.jobs.runNow(bot.id, d))
      }
      throw notFound()
    }
    if (path.length > 3) throw notFound()
    if (a === "overview" && b === undefined && method === "GET") return json(200, store.overview())

    if (a === "people" && b === undefined) {
      if (method === "GET") return json(200, { people: store.overview().people })
      if (method === "POST") {
        const r = await body(req, AdminCreatePerson)
        return json(201, { person: store.addPerson(r.name) })
      }
    }
    if (a === "people" && b !== undefined && d === undefined && method === "POST") {
      if (c === "disable" || c === "enable") {
        store.setPersonDisabled(b, c === "disable")
        return json(200, { disabled: c === "disable" })
      }
      if (c === "devices") {
        const r = await body(req, AdminCreateDevice)
        // The device token is in this response and nowhere afterwards.
        return json(201, { device: store.addDevice(b, r.label) })
      }
    }
    if (a === "devices" && b !== undefined && c === undefined && method === "DELETE") {
      store.revokeDevice(b)
      return json(200, { revoked: true })
    }

    if (a === "bots" && b === undefined) {
      if (method === "GET") return json(200, { bots: store.overview().bots })
      if (method === "POST") {
        const r = await body(req, AdminCreateBot)
        // The bot token is in this response and nowhere afterwards.
        return json(201, { bot: store.addBot(r.name) })
      }
    }
    if (a === "bots" && b !== undefined && c === undefined) {
      if (method === "PATCH") {
        const r = await body(req, AdminUpdateBot)
        store.setPermissionRelay(b, r.permission_relay)
        return json(200, { bot: store.overview().bots.find((x) => x.name === b) })
      }
      if (method === "DELETE") {
        store.deleteBot(b)
        return json(200, { deleted: true })
      }
    }
    if (a === "bots" && b !== undefined && c === "token" && d === undefined && method === "POST") {
      return json(200, store.rotateBotToken(b))
    }

    if (a === "grants" && b === undefined && method === "GET") {
      return json(200, { grants: store.overview().grants })
    }
    if (a === "grants" && b !== undefined && c !== undefined && d === undefined) {
      if (method === "PUT") {
        const r = await body(req, AdminGrant)
        store.grant(b, c, r.owner ?? false)
        return json(200, { granted: true, owner: r.owner ?? false })
      }
      if (method === "DELETE") {
        store.revokeGrant(b, c)
        return json(200, { revoked: true })
      }
    }
    throw notFound()
  }

  return {
    async fetch(req) {
      try {
        if (!LOOPBACK_HOST.test(req.headers.get("host") ?? "")) throw forbidden()
        if (req.headers.get("origin") !== null) throw forbidden()
        if (req.headers.get("sec-fetch-site") === "cross-site") throw forbidden()
        // Authentication before routing: without the token, no route exists.
        const h = req.headers.get("authorization") ?? ""
        if (!h.startsWith("Bearer ") || !store.authAdmin(h.slice(7).trim())) throw unauthorized()
        const path = new URL(req.url).pathname.split("/").filter(Boolean)
        if (path[0] !== "admin" || path[1] !== "v1") throw notFound()
        return await route(req, path.slice(2))
      } catch (err) {
        if (err instanceof ApiError) return json(err.status, err.body())
        if (err instanceof URIError) return json(404, notFound().body())
        return json(500, { error: { code: "internal", message: "Internal error." } })
      }
    },
  }
}
