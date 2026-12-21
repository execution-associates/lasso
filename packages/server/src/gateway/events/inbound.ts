import { randomBytes } from "node:crypto"
import { readSecret, writeSecret } from "../../secrets.ts"
import { RpcError } from "../protocol.ts"
import { NeedsAuth } from "../registry.ts"
import type { DeliveryStatus, SubscribeEventsResult, WebhookBody } from "./beta/schema.ts"
import { hash, nonce, secretKey, type Runtime, type Subscription } from "./model.ts"
import { authorized, policy, sourceGeneration } from "./policy.ts"
import { validateArguments, validateOccurrence, wire } from "./protocol.ts"
import { verify } from "./signature.ts"
import { Backlog, checkpoint, remove, retire, Stale } from "./store.ts"

// Only serialize received watermarks, not the subscribe RPC: the server can
// require a synchronous verification POST before it returns the first grant.
const pending = new Map<string, Promise<void>>()
async function ordered<T>(route: string, run: () => Promise<T>): Promise<T> {
  const previous = pending.get(route)
  const { promise, resolve } = Promise.withResolvers<void>()
  pending.set(route, promise)
  try {
    if (previous) await previous
    return await run()
  } finally {
    resolve()
    if (pending.get(route) === promise) pending.delete(route)
  }
}

async function prepare(rt: Runtime, sub: Subscription) {
  const { db } = rt
  const key = secretKey(sub.id, "in")
  return db.tx(async () => {
    const row = await db.get<Subscription>(
      "SELECT * FROM mcp_event_subscriptions WHERE id=? AND generation=? FOR UPDATE",
      sub.id,
      sub.generation,
    )
    if (!row || (row.state !== "active" && row.state !== "starting")) throw new Stale()
    if (row.route && row.callback) {
      const secret = await readSecret(db, key)
      if (!secret) throw new Error("Missing webhook secret")
      return { row, route: row.route, url: row.callback, secret }
    }
    const { callbackOrigin } = await policy(rt)
    if (!callbackOrigin) throw new RpcError(-32024, "Forbidden")
    const route = nonce()
    const url = `${callbackOrigin}/hooks/mcp-events/${route}`
    const secret = `whsec_${randomBytes(32).toString("base64")}`
    await writeSecret(db, key, secret)
    await db.run(
      "UPDATE mcp_event_subscriptions SET route=?, callback=? WHERE id=?",
      route,
      url,
      row.id,
    )
    return { row: { ...row, route, callback: url }, route, url, secret }
  })
}

function statusJson(status?: DeliveryStatus) {
  if (!status) return null
  const { active, lastDeliveryAt, lastError, failedSince, throttled, retryAfterMs } = status
  return JSON.stringify({ active, lastDeliveryAt, lastError, failedSince, throttled, retryAfterMs })
}

export async function subscribe(
  rt: Runtime,
  sub: Subscription,
  signal: AbortSignal,
): Promise<number> {
  const { row, route, url, secret } = await prepare(rt, sub)
  const result = await rt.gateway.eventRequest(
    row.caller,
    row.server!,
    row.name,
    row.args,
    async (client, type, headers) => {
      if (!type.delivery.includes("webhook")) throw new RpcError(-32026, "Webhook unavailable")
      if (!(await authorized(rt, row))) throw new RpcError(-32024, "Forbidden")
      return wire<SubscribeEventsResult>(
        "SubscribeEventsResult",
        await client.call(
          "events/subscribe",
          {
            name: row.name,
            arguments: row.args,
            cursor: row.cursor,
            ...(row.max_age === null ? {} : { maxAgeMs: row.max_age }),
            delivery: { mode: "webhook", url, secret },
            ttlMs: 3_600_000,
          },
          signal,
          headers,
        ),
      )
    },
  )
  const now = Date.now()
  const { id, cursor, truncated, refreshBefore, deliveryStatus: status } = result
  const expiry = refreshBefore === null ? null : Date.parse(refreshBefore)
  if (
    !id ||
    (row.upstream_id !== null && row.upstream_id !== id) ||
    (expiry !== null && !(expiry > now))
  )
    throw new RpcError(-32602, "Invalid webhook grant")
  const renew = expiry === null ? 86_400_000 : Math.floor((expiry - now) * 0.8)
  const delay = status?.throttled ? (status.retryAfterMs ?? 0) : 0
  // A throttle hint cannot extend the grant. Preserve time for at least one refresh.
  const due =
    now +
    Math.max(
      renew,
      Math.min(delay, expiry === null ? 86_400_000 : Math.floor((expiry - now) * 0.95)),
    )
  return ordered(route, async () => {
    if (!(await authorized(rt, row))) throw new RpcError(-32024, "Forbidden")
    signal.throwIfAborted()
    if (!rt.held()) throw new Stale()
    await rt.db.tx(async () => {
      await checkpoint(rt, row, [], cursor, truncated && cursor !== null)
      await rt.db.run(
        `UPDATE mcp_event_subscriptions SET upstream_id=?, upstream_expiry=?, upstream_status=?::jsonb,
           due=?, last_error=? WHERE id=? AND generation=?`,
        id,
        expiry,
        statusJson(status),
        due,
        status?.active === false ? "suspended" : null,
        row.id,
        row.generation,
      )
    })
    return due
  })
}

export async function unsubscribe(
  rt: Runtime,
  sub: Subscription,
  signal: AbortSignal,
): Promise<void> {
  if (sub.state !== "cleanup") throw new Stale()
  if (sub.upstream_expiry === null || sub.upstream_expiry > Date.now()) {
    const server = sub.server!
    // The old source cannot be contacted safely through a replacement. Drop
    // the disabled route locally; ordinary authorization failures still retry.
    if (!sub.source_generation || sub.source_generation !== (await sourceGeneration(rt, server)))
      return remove(rt, sub)
    await rt.gateway
      .eventRequest(sub.caller, server, sub.name, sub.args, async (client, _type, headers) => {
        if (sub.source_generation !== (await sourceGeneration(rt, server)))
          throw new RpcError(-32024, "Source changed")
        try {
          const result = await client.call(
            "events/unsubscribe",
            {
              name: sub.name,
              arguments: sub.args,
              delivery: { url: sub.callback },
            },
            signal,
            headers,
          )
          if (result.resultType !== "complete")
            throw new RpcError(-32602, "Invalid unsubscribe result")
        } catch (error) {
          if (!(error instanceof RpcError && error.code === -32023)) throw error
        }
      })
      .catch((error) => {
        if (!(error instanceof RpcError && error.code === -32023)) throw error
      })
  }
  signal.throwIfAborted()
  if (!rt.held()) throw new Stale()
  await remove(rt, sub)
}

const limit = 256 * 1024
const reply = (status: number) => new Response(null, { status })

async function readBody(request: Request) {
  if (Number(request.headers.get("content-length")) > limit) return reply(413)
  if (!request.body) return reply(400)
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > limit) return reply(413)
    chunks.push(chunk)
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size)
}

// A signed terminal notification can race an in-flight refresh. Fence it even
// when the new descriptor permits an immediate resubscribe from our cursor.
async function terminated(rt: Runtime, sub: Subscription, code: number, id: string) {
  let resume = false
  if (code === -32023 || code === -32026) {
    const types = await rt.gateway.events(sub.caller, sub.server!, true)
    const type = types.find((t) => t.name === sub.name)
    if (type?.delivery.includes("webhook")) {
      try {
        await validateArguments(type, sub.args)
        resume = true
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
      }
    }
  }
  if (!(await authorized(rt, sub))) throw new RpcError(-32024, "Forbidden")
  return rt.db.tx(async () => {
    if (!(await claim(rt, sub, id))) return reply(204)
    if (resume) {
      await rt.db.run(
        `UPDATE mcp_event_subscriptions SET upstream_id=NULL, upstream_expiry=NULL,
           generation=generation+1, due=0, lease_until=0 WHERE id=?`,
        sub.id,
      )
      rt.db.afterCommit(() => {
        rt.abort(sub.id)
        rt.poke()
      })
    } else if (code === -32024) await retire(rt, sub, "blocked", "forbidden")
    else if (code === -32602) await retire(rt, sub, "paused", "invalid_arguments")
    else await retire(rt, sub, "terminated", "terminated")
    return reply(204)
  })
}

// Control receipts share the same message namespace as event POSTs but do
// not create checkpoint barriers or clear a previously committed watermark.
async function claim(rt: Runtime, sub: Subscription, id: string) {
  if (
    !(await rt.db.get(
      `SELECT 1 FROM mcp_event_subscriptions WHERE id=? AND generation=?
       AND state IN ('active','starting') FOR UPDATE`,
      sub.id,
      sub.generation,
    ))
  )
    throw new Stale()
  return (
    await rt.db.run(
      "INSERT INTO mcp_event_receipts VALUES (?,'webhook',?) ON CONFLICT DO NOTHING",
      sub.id,
      id,
    )
  ).changes
}

async function accept(rt: Runtime, sub: Subscription, id: string, body: WebhookBody) {
  if (
    await rt.db.get(
      "SELECT 1 FROM mcp_event_receipts WHERE subscription=? AND kind='webhook' AND id=?",
      sub.id,
      id,
    )
  )
    return reply(204)
  if (sub.state !== "starting" && sub.state !== "active") return reply(410)
  if (!(await authorized(rt, sub))) throw new RpcError(-32024, "Forbidden")
  if ("type" in body && body.type === "verification") {
    if (!body.challenge) return reply(400)
    return rt.db.tx(async () => {
      if (!(await claim(rt, sub, id))) return reply(204)
      const once = await rt.db.run(
        "INSERT INTO mcp_event_receipts VALUES (?,'challenge',?) ON CONFLICT DO NOTHING",
        sub.id,
        hash(body.challenge),
      )
      return once.changes ? Response.json({ challenge: body.challenge }) : reply(204)
    })
  }
  if (sub.upstream_id === null) return reply(503)
  if ("type" in body && body.type === "terminated") return terminated(rt, sub, body.error.code, id)
  const events = []
  if (!("type" in body)) {
    await rt.gateway.eventRequest(
      sub.caller,
      sub.server!,
      sub.name,
      sub.args,
      async (_client, type) => {
        if (!type.delivery.includes("webhook")) throw new RpcError(-32026, "Webhook unavailable")
        try {
          await validateOccurrence(type, body)
        } catch (error) {
          if (!(error instanceof RpcError) || error.code !== -32602) throw error
          throw new RpcError(-32026, "Invalid occurrence", {
            feature: "payloadSchema",
            reason: "schema_changed",
          })
        }
      },
    )
    const { name, eventId, timestamp, data } = body
    events.push({ name, eventId, timestamp, data })
  }
  if (!(await authorized(rt, sub))) throw new RpcError(-32024, "Forbidden")
  await checkpoint(rt, sub, events, body.cursor ?? null, "type" in body && body.cursor !== null, id)
  return reply(204)
}

export async function receive(rt: Runtime, request: Request, route: string): Promise<Response> {
  const sub = await rt.db.get<Subscription>(
    "SELECT * FROM mcp_event_subscriptions WHERE route=?",
    route,
  )
  if (!sub || sub.state === "cleanup") return reply(404)
  const upstream = request.headers.get("X-MCP-Subscription-Id")
  if (!upstream || (sub.upstream_id !== null && upstream !== sub.upstream_id)) return reply(401)
  const bytes = await readBody(request)
  if (bytes instanceof Response) return bytes
  const secret = await readSecret(rt.db, secretKey(sub.id, "in"))
  const id = secret && verify(secret, request.headers, bytes)
  if (!id) return reply(401)
  let body: WebhookBody
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    if (!value || typeof value !== "object" || Array.isArray(value)) return reply(400)
    // Validate occurrences inside eventRequest so schema mismatches receive
    // one rediscovery, including failures of the base occurrence shape.
    body = "type" in value ? wire<WebhookBody>("WebhookBody", value) : value
  } catch {
    return reply(400)
  }
  try {
    return await ordered(route, () => accept(rt, sub, id, body))
  } catch (error) {
    if (error instanceof Backlog || error instanceof Stale) return reply(503)
    if (error instanceof NeedsAuth || (error instanceof RpcError && error.code === -32024)) {
      await retire(rt, sub, "blocked", "forbidden")
      return reply(403)
    }
    if (error instanceof RpcError && error.code === -32602) {
      await retire(rt, sub, "paused", "invalid_arguments")
      return reply(422)
    }
    if (error instanceof RpcError && [-32023, -32026].includes(error.code)) {
      await retire(rt, sub, "terminated", "schema_changed")
      return reply(422)
    }
    return reply(503)
  }
}
