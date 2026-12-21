import { RpcError, type Fields } from "../protocol.ts"
import type { Caller } from "../registry.ts"
import { readSecret, writeSecret } from "../../secrets.ts"
import type {
  SubscribeEventsRequestParams,
  UnsubscribeEventsRequestParams,
  WebhookBody,
} from "./beta/schema.ts"
import type { Offer } from "./catalog.ts"
import { post, verify, TooLarge, Throttled } from "./egress.ts"
import { hash, secretKey, subject, type Item, type Runtime, type Subscription } from "./model.ts"
import { authorized, permitted, policy, sourceGeneration } from "./policy.ts"
import { validateArguments } from "./protocol.ts"
import { validSecret } from "./signature.ts"
import { delay } from "./source.ts"
import { drain, get, insert, remove, retire } from "./store.ts"

const minute = 60_000
const iso = (ms: number) => new Date(ms).toISOString()
const forbidden = () => new RpcError(-32024, "Forbidden")
const unavailable = () => new RpcError(-32000, "Event source unavailable")
const exhausted = (limit: string, max: number) =>
  new RpcError(-32025, "Resource exhausted", { limit, max })
const queues = new Map<string, Promise<void>>()

// Serialize across verification and bootstrap without holding a database connection.
async function serial<T>(key: string, run: () => Promise<T>) {
  const last = queues.get(key)
  const { promise, resolve } = Promise.withResolvers<void>()
  queues.set(key, promise)
  try {
    await last
    return await run()
  } finally {
    if (queues.get(key) === promise) queues.delete(key)
    resolve()
  }
}

const windows = new WeakMap<Runtime, Map<string, number[]>>()
function rateLimit(rt: Runtime, owner: string, url: string) {
  let buckets = windows.get(rt)
  if (!buckets) windows.set(rt, (buckets = new Map()))
  const now = Date.now()
  for (const [key, times] of buckets) {
    while (times.length && times[0]! <= now - minute) times.shift()
    if (!times.length) buckets.delete(key)
  }
  const keys = [`principal:${owner}`, `destination:${new URL(url).hostname.replace(/\.$/, "")}`]
  for (const key of keys)
    if ((buckets.get(key)?.length ?? 0) >= 60) throw exhausted("registrationsPerMinute", 60)
  for (const key of keys) {
    const times = buckets.get(key)
    if (times) times.push(now)
    else buckets.set(key, [now])
  }
}

async function identity(
  rt: Runtime,
  caller: Caller,
  offer: Offer,
  params: UnsubscribeEventsRequestParams,
) {
  const { server, type } = offer
  if (!(await permitted(rt, caller, server, type.name, true))) throw forbidden()
  const { url } = params.delivery
  if (!(await policy(rt)).allowedUrls.includes(url))
    throw new RpcError(-32602, "Invalid callback URL")
  const args = await validateArguments(type, params.arguments)
  const owner = subject(caller)
  const id = `sub_${hash([owner, url, server, type.name, args])}`
  return { id, owner, url, args }
}

function lock(rt: Runtime, id: string) {
  return rt.db.get<Subscription>("SELECT * FROM mcp_event_subscriptions WHERE id=? FOR UPDATE", id)
}

async function rotate(rt: Runtime, row: Subscription, secret: string) {
  const { id, rotation } = row
  if ((await readSecret(rt.db, secretKey(id, "out", rotation))) === secret) return
  if (rotation) await writeSecret(rt.db, secretKey(id, "out", rotation - 1), "")
  await writeSecret(rt.db, secretKey(id, "out", rotation + 1), secret)
  await rt.db.run(
    "UPDATE mcp_event_subscriptions SET rotation=rotation+1, previous_until=? WHERE id=?",
    Date.now() + 5 * minute,
    id,
  )
}

async function bootstrap(rt: Runtime, id: string, signal: AbortSignal) {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const row = await get(rt, id)
    if (!row || row.state === "cleanup") throw unavailable()
    if (row.state === "active") return
    if (row.state === "blocked") throw forbidden()
    if (row.state === "paused") throw new RpcError(-32602, "Invalid event subscription")
    if (row.state === "terminated")
      throw new RpcError(-32026, "Event contract changed", {
        feature: "payloadSchema",
        reason: "schema_changed",
      })
    await Bun.sleep(100)
  }
  throw unavailable()
}

export async function register(
  rt: Runtime,
  caller: Caller,
  offer: Offer,
  params: SubscribeEventsRequestParams,
): Promise<Fields> {
  const { id, owner, url, args } = await identity(rt, caller, offer, params)
  const { mode, secret } = params.delivery
  const sourceMode = offer.sourceModes[0]
  if (!sourceMode || mode !== "webhook" || !offer.delivery.includes("webhook"))
    throw new RpcError(-32026, "Unsupported delivery mode", {
      feature: "deliveryMode",
      value: "webhook",
    })
  if (!validSecret(secret)) throw new RpcError(-32602, "Invalid callback secret")
  rateLimit(rt, owner, url)
  const { db } = rt
  const { server, type } = offer
  const signal = caller.signal ?? new AbortController().signal
  const ttl =
    params.ttlMs === null
      ? 24 * 60 * minute
      : Math.ceil(Math.max(minute, Math.min(24 * 60 * minute, params.ttlMs ?? 60 * minute)))
  return serial(id, async () => {
    signal.throwIfAborted()
    const generation = await sourceGeneration(rt, server)
    const check = async () => {
      if (
        !(await permitted(rt, caller, server, type.name, true)) ||
        !(await policy(rt)).allowedUrls.includes(url) ||
        (server !== null && (!generation || generation !== (await sourceGeneration(rt, server))))
      )
        throw forbidden()
    }
    await check()
    const expires = Date.now() + ttl
    await verify(url, owner, id, secret, expires, signal)
    signal.throwIfAborted()
    await check()
    // The supervisor owns source generations. A provisional grant expires even
    // if this process crashes before publishing the first safe watermark.
    const fresh = await db.tx(async () => {
      let row = await lock(rt, id)
      if (row && row.state !== "cleanup" && row.expires !== null && row.expires <= Date.now()) {
        await remove(rt, row)
        row = await get(rt, id)
      }
      if (row) {
        if (row.state === "cleanup") return null
        if (row.source_generation !== generation || row.caller.credential !== caller.credential)
          throw forbidden()
        return false
      }
      if (
        await db.get(
          `SELECT 1 FROM mcp_event_subscriptions WHERE owner=? AND target->>'kind'='webhook'
        AND expires>? AND state<>'cleanup' OFFSET 99 LIMIT 1`,
          owner,
          Date.now(),
        )
      )
        throw exhausted("subscriptions", 100)
      await insert(rt, {
        id,
        owner,
        caller,
        server,
        source_generation: generation,
        name: type.name,
        args,
        mode: sourceMode,
        requested: "bootstrap",
        max_age: params.maxAgeMs ?? null,
        target: { kind: "webhook", url, name: offer.name },
        cursor: params.cursor ?? null,
        expires: Date.now() + 30_000,
      })
      await writeSecret(db, secretKey(id, "out"), secret)
      db.afterCommit(rt.poke)
      return true
    })
    if (fresh === null) throw unavailable()
    try {
      await bootstrap(rt, id, signal)
      await check()
      signal.throwIfAborted()
      return await db.tx(async () => {
        const row = await lock(rt, id)
        if (!row || row.state !== "active" || !row.expires || row.expires <= Date.now())
          throw unavailable()
        if (!fresh) await rotate(rt, row, secret)
        await db.run(
          "UPDATE mcp_event_subscriptions SET expires=?, requested='auto' WHERE id=?",
          expires,
          id,
        )
        db.afterCommit(rt.poke)
        return {
          resultType: "complete",
          id,
          refreshBefore: iso(expires),
          cursor: row.ack_cursor,
          truncated:
            row.ack_cursor !== null &&
            row.last_gap !== null &&
            (fresh ||
              !!(await db.get(
                "SELECT 1 FROM mcp_event_items WHERE subscription=? AND kind='gap' AND delivered IS NULL AND abandoned IS NULL LIMIT 1",
                id,
              ))),
          deliveryStatus: {
            active: true,
            lastDeliveryAt: row.last_delivery === null ? null : iso(row.last_delivery),
            lastError: row.delivery_error,
            ...(row.failed_since === null ? {} : { failedSince: iso(row.failed_since) }),
          },
        }
      })
    } catch (error) {
      if (fresh)
        await db.tx(async () => {
          const row = await lock(rt, id)
          if (row && row.requested === "bootstrap" && row.state !== "cleanup") await remove(rt, row)
        })
      throw error
    }
  })
}

export async function unregister(
  rt: Runtime,
  caller: Caller,
  offer: Offer,
  params: UnsubscribeEventsRequestParams,
): Promise<Fields> {
  const { id } = await identity(rt, caller, offer, params)
  return serial(id, () =>
    rt.db.tx(async () => {
      const row = await lock(rt, id)
      if (!row || row.state === "cleanup" || !row.expires || row.expires <= Date.now())
        throw new RpcError(-32023, "Unknown subscription", { kind: "subscription" })
      await remove(rt, row)
      return { resultType: "complete" }
    }),
  )
}

function body(item: Item, name: string, row: Subscription): WebhookBody {
  if (item.kind === "terminated")
    return {
      type: "terminated",
      error:
        row.state === "blocked"
          ? { code: -32024, message: "Forbidden" }
          : {
              code: -32026,
              message: "Event contract changed",
              data: { feature: "payloadSchema", reason: "schema_changed" },
            },
    }
  if (item.kind === "gap") return { type: "gap", cursor: item.checkpoint }
  const { eventId, timestamp, data } = item.occurrence!
  return { name, eventId, timestamp, data, cursor: row.ack_cursor }
}

function category(error: unknown) {
  const reason =
    error instanceof RpcError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined
  switch (reason) {
    case "timeout":
    case "tls_error":
    case "http_4xx":
    case "http_5xx":
    case "challenge_failed":
      return reason
    default:
      return "connection_refused"
  }
}

// Poll claims can advance source generation while a POST is in flight. Fence
// delivery by the immutable item sequence and lease, not that source generation.
async function finish(
  rt: Runtime,
  item: Item,
  result: "delivered" | "abandoned" | "retry" | "throttled",
  reason: string | null,
) {
  const { db } = rt
  const id = item.subscription
  await serial(`ack:${id}`, () =>
    db.tx(async () => {
      const row = await lock(rt, id)
      const now = Date.now()
      if (
        !row ||
        !rt.held() ||
        !row.expires ||
        row.expires <= now ||
        (item.kind === "terminated"
          ? !["blocked", "terminated"].includes(row.state)
          : row.state !== "active")
      )
        return
      const { changes } = await db.run(
        `UPDATE mcp_event_items SET delivered=?,abandoned=?,due=?,lease_until=0,attempts=attempts+?
      WHERE subscription=? AND seq=? AND lease_until=? AND delivered IS NULL AND abandoned IS NULL`,
        result === "delivered" ? now : null,
        result === "abandoned" ? now : null,
        result === "retry" ? now + delay(item.attempts) : now + 1000,
        result === "throttled" ? 0 : 1,
        id,
        item.seq,
        item.lease_until,
      )
      if (!changes || result === "throttled") return
      if (result === "delivered") {
        // A later event succeeding does not repair an earlier failed delivery.
        const retrying =
          row.failed_since !== null &&
          (await db.get(
            `SELECT 1 FROM mcp_event_items
        WHERE subscription=? AND delivered IS NULL AND abandoned IS NULL AND attempts>0 LIMIT 1`,
            id,
          ))
        await db.run(
          "UPDATE mcp_event_subscriptions SET last_delivery=?, delivery_error=?, failed_since=? WHERE id=?",
          now,
          retrying ? row.delivery_error : null,
          retrying ? row.failed_since : null,
          id,
        )
      } else {
        await db.run(
          "UPDATE mcp_event_subscriptions SET delivery_error=?, failed_since=COALESCE(failed_since,?) WHERE id=?",
          reason,
          now,
          id,
        )
      }
      if (result === "retry") return
      if (item.kind === "terminated") await remove(rt, row)
      else if (item.kind === "event") await drain(rt, row)
    }),
  )
}

const inflight = new Map<string, Set<AbortController>>()

export function abortOutbound(id: string) {
  for (const controller of inflight.get(id) ?? []) controller.abort()
}

async function send(rt: Runtime, item: Item, signal: AbortSignal) {
  const id = item.subscription
  const controller = new AbortController()
  let active = inflight.get(id)
  if (!active) inflight.set(id, (active = new Set()))
  active.add(controller)
  try {
    await attempt(rt, item, AbortSignal.any([signal, controller.signal]))
  } finally {
    active.delete(controller)
    if (!active.size) inflight.delete(id)
  }
}

async function attempt(rt: Runtime, item: Item, signal: AbortSignal) {
  const id = item.subscription
  const row = await rt.db.get<Subscription>(
    `SELECT s.* FROM mcp_event_subscriptions s
    JOIN mcp_event_items i ON i.subscription=s.id WHERE s.id=? AND i.seq=? AND i.lease_until=?`,
    id,
    item.seq,
    item.lease_until,
  )
  if (!row || row.target.kind !== "webhook" || !row.expires || row.expires <= Date.now()) return
  const { url, name } = row.target
  if (item.kind === "terminated") {
    if (row.state !== "blocked" && row.state !== "terminated") return
    if (!(await policy(rt)).allowedUrls.includes(url)) return remove(rt, row)
  } else {
    if (row.state !== "active") return
    if (!(await authorized(rt, row))) return retire(rt, row, "blocked", "forbidden")
  }
  const secret = await readSecret(rt.db, secretKey(id, "out", row.rotation))
  if (!secret) return
  const keys = [secret]
  if (row.previous_until && row.previous_until > Date.now()) {
    const previous = await readSecret(rt.db, secretKey(id, "out", row.rotation - 1))
    if (previous) keys.push(previous)
  }
  if (!rt.held() || signal.aborted || row.expires <= Date.now() || item.lease_until <= Date.now())
    return
  try {
    await post(url, id, item.message_id, keys, body(item, name, row), signal)
  } catch (error) {
    if (signal.aborted) return
    if (error instanceof Throttled) return finish(rt, item, "throttled", null)
    if (error instanceof TooLarge) return finish(rt, item, "abandoned", "http_4xx")
    return finish(rt, item, "retry", category(error))
  }
  if (!signal.aborted) await finish(rt, item, "delivered", null)
}

export async function deliver(rt: Runtime, signal: AbortSignal): Promise<void> {
  if (!rt.held() || signal.aborted) return
  const now = Date.now()
  const items = await rt.db.all<Item>(
    `UPDATE mcp_event_items SET lease_until=? WHERE seq IN (
      SELECT i.seq FROM mcp_event_items i JOIN mcp_event_subscriptions s ON i.subscription=s.id
      WHERE s.target->>'kind'='webhook' AND s.expires>? AND s.requested<>'bootstrap'
        AND i.delivered IS NULL AND i.abandoned IS NULL AND i.lease_until<=? AND i.due<=?
        AND ((s.state='active' AND i.kind IN ('event','gap')) OR (s.state IN ('blocked','terminated') AND i.kind='terminated'))
      ORDER BY i.seq LIMIT 32 FOR UPDATE OF i SKIP LOCKED) RETURNING *`,
    now + 30_000,
    now,
    now,
    now,
  )
  const done = await Promise.allSettled(items.map((item) => send(rt, item, signal)))
  for (const result of done) if (result.status === "rejected") throw result.reason
}
