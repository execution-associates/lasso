import { randomInt } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import { readable } from "../../push/match.ts"
import { writeSecret } from "../../secrets.ts"
import type { EventOccurrence } from "./beta/schema.ts"
import { hash, nonce, secretKey, type Runtime, type Subscription } from "./model.ts"

// Every producer and delivery completion locks the subscription before its items.
// Db.tx retries serialization conflicts, so side effects belong in afterCommit.
type Journal = Pick<Runtime, "db" | "poke" | "abort" | "log" | "push">
type Registration = Pick<
  Subscription,
  | "id"
  | "owner"
  | "caller"
  | "server"
  | "source_generation"
  | "name"
  | "args"
  | "mode"
  | "requested"
  | "max_age"
  | "target"
  | "cursor"
  | "expires"
>

export class Stale extends Error {}
export class Backlog extends Error {}

export function get(rt: Journal, id: string): Promise<Subscription | undefined> {
  return rt.db.get<Subscription>("SELECT * FROM mcp_event_subscriptions WHERE id = ?", id)
}

function lock(db: Db, sub: Subscription) {
  return db.get<Subscription>(
    "SELECT * FROM mcp_event_subscriptions WHERE id = ? AND generation = ? FOR UPDATE",
    sub.id,
    sub.generation,
  )
}

export async function insert(rt: Journal, sub: Registration): Promise<Subscription> {
  // IDs are deterministic. A late completion must not match a new registration
  // of the same tuple after unsubscribe, even if the previous row was deleted.
  const generation = randomInt(1, 2 ** 48)
  const { signal: _signal, ...caller } = sub.caller
  const row = await rt.db.get<Subscription>(
    `INSERT INTO mcp_event_subscriptions
       (id,key_hash,owner,caller,server,source_generation,name,args,mode,requested,max_age,
        target,cursor,ack_cursor,expires,generation)
     VALUES (?,?,?,?::jsonb,?,?,?,?::jsonb,?,?,?,?::jsonb,?,?,?,?) RETURNING *`,
    sub.id,
    sub.id,
    sub.owner,
    JSON.stringify(caller),
    sub.server,
    sub.source_generation,
    sub.name,
    JSON.stringify(sub.args),
    sub.mode,
    sub.requested,
    sub.max_age,
    JSON.stringify(sub.target),
    sub.cursor,
    sub.cursor,
    sub.expires,
    generation,
  )
  return row!
}

/** A push source takes each event once; its routes and the log are its own. */
async function toSource(
  { db, push }: Journal,
  sub: Subscription,
  source: string,
  events: EventOccurrence[],
) {
  for (const event of events) {
    const fresh = await db.run(
      "INSERT INTO mcp_event_receipts(subscription,kind,id) VALUES (?,'event',?) ON CONFLICT DO NOTHING",
      sub.id,
      event.eventId,
    )
    if (fresh.changes)
      await push?.(source, {
        id: event.eventId,
        at: Date.parse(event.timestamp) || Date.now(),
        from: sub.server ?? "throne",
        title: sub.name,
        text: readable(event.data),
        data: event.data,
      })
  }
}

async function enqueue(rt: Journal, sub: Subscription, events: EventOccurrence[]) {
  const { db, log } = rt
  const target = sub.target
  if (target.kind === "source") {
    await toSource(rt, sub, target.id, events)
    return 0
  }
  const batch = []
  for (const event of events) {
    if (
      target.kind === "agent" &&
      sub.server === null &&
      sub.name === "lasso.agent.status" &&
      event.data.address === target.address &&
      event.data.createdMs === target.createdMs
    )
      continue
    batch.push({ event, message: `msg_${nonce()}` })
  }
  if (!batch.length) return 0
  // In this transaction: an event acknowledged upstream is in the log.
  if (log)
    for (const { event } of batch)
      await log.record({
        at: Date.parse(event.timestamp) || Date.now(),
        kind: "push",
        source: sub.server === null ? "throne" : `mcp:${sub.server}`,
        externalId: hash([sub.id, event.eventId]),
        from: sub.server === null ? "throne" : `server:${sub.server}`,
        to:
          target.kind === "agent"
            ? `agent:${target.address}`
            : target.kind === "bot"
              ? `bot:${target.name}`
              : `webhook:${new URL(target.url).host}`,
        title: sub.name,
        text: readable(event.data),
        data: { eventId: event.eventId, event: event.data },
      })
  // One round trip for the batch. Choose the first occurrence of each ID in
  // this page, then restore wire order before allocating queue positions.
  const { changes } = await db.run(
    `WITH page AS (
       SELECT DISTINCT ON (value->'event'->>'eventId') value->'event'->>'eventId' AS id,
              value->'event' AS occurrence, value->>'message' AS message, ordinality
       FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY
       ORDER BY value->'event'->>'eventId', ordinality
     ), fresh AS (
       INSERT INTO mcp_event_receipts(subscription,kind,id)
       SELECT ?, 'event', id FROM page ON CONFLICT DO NOTHING RETURNING id
     )
     INSERT INTO mcp_event_items(subscription,kind,event_id,occurrence,message_id)
     SELECT ?, 'event', id, occurrence, message FROM page JOIN fresh USING(id) ORDER BY ordinality`,
    JSON.stringify(batch),
    sub.id,
    sub.id,
  )
  return changes
}

async function notice(
  rt: Journal,
  sub: Subscription,
  kind: "gap" | "terminated",
  cursor: string | null,
) {
  const { db } = rt
  const { id } = sub
  if (sub.target.kind === "source") {
    // Told once until an event comes again: it is tried again by itself, and may end each time.
    const { n } = (await db.get<{ n: number }>(
      "SELECT count(*) AS n FROM mcp_event_receipts WHERE subscription=? AND kind='event'",
      id,
    ))!
    await rt.push?.(sub.target.id, {
      ...(kind === "terminated" ? { id: `ended:${n}` } : {}),
      title: `${sub.name}: ${kind === "gap" ? "some events may be missing" : "no more events"}`,
      from: sub.server ?? "throne",
      text:
        kind === "gap"
          ? "Delivery was interrupted. Read the source again if every event matters."
          : `The subscription stopped${sub.last_error ? ` (${sub.last_error})` : ""}. Throne subscribes again once it may; list_pushes shows how it stands.`,
    })
    return
  }
  await db.run(
    `INSERT INTO mcp_event_items(subscription,kind,checkpoint,message_id) VALUES (?,?,?,?)`,
    id,
    kind,
    cursor,
    `msg_${kind}_${nonce()}`,
  )
}

// A barrier stands for the whole preceding batch, never an individual poll
// occurrence. A gap on a barrier is latent until the preceding work drains.
async function barrier(db: Db, id: string, cursor: string | null, gap: boolean, quiet: boolean) {
  if (quiet) {
    // Coalesce quiet checkpoints with the last undrained batch. If there
    // isn't one, the checkpoint is already safe; don't write a queue row.
    const { changes } = await db.run(
      `UPDATE mcp_event_items SET checkpoint = ?,
         message_id = COALESCE(?,message_id) WHERE seq = (
         SELECT seq FROM mcp_event_items WHERE subscription = ? AND kind = 'barrier'
           AND delivered IS NULL AND abandoned IS NULL ORDER BY seq DESC LIMIT 1)`,
      cursor,
      gap ? `msg_gap_${nonce()}` : null,
      id,
    )
    return changes === 0
  }
  await db.run(
    `INSERT INTO mcp_event_items(subscription,kind,checkpoint,message_id) VALUES (?,'barrier',?,?)`,
    id,
    cursor,
    `msg_${gap ? "gap" : "barrier"}_${nonce()}`,
  )
  return false
}

async function advance(rt: Journal, sub: Subscription) {
  const { db } = rt
  const { id } = sub
  // Only events constrain the safe watermark. Controls report a safe position
  // and may themselves be retried without holding up subsequent checkpoints.
  const prefix = await db.get<{ seq: number; checkpoint: string | null; gap: number }>(
    `WITH crossed AS (
       DELETE FROM mcp_event_items WHERE subscription = ? AND kind = 'barrier'
         AND seq < COALESCE((SELECT min(seq) FROM mcp_event_items WHERE subscription = ?
           AND kind = 'event' AND delivered IS NULL AND abandoned IS NULL), 9223372036854775807)
       RETURNING seq, checkpoint, message_id
     ) SELECT seq, checkpoint, bool_or(starts_with(message_id, 'msg_gap_')) OVER () AS gap
       FROM crossed ORDER BY seq DESC LIMIT 1`,
    id,
    id,
  )
  if (!prefix) return false
  // Consume abandonment only once its entire batch is safe. A later event
  // abandoned before an earlier retry must survive until that retry resolves.
  const abandoned = await db.run(
    `DELETE FROM mcp_event_items WHERE subscription = ? AND kind = 'event'
       AND abandoned IS NOT NULL AND seq < ?`,
    id,
    prefix.seq,
  )
  const gap = !!(prefix.gap || abandoned.changes)
  if (gap) await notice(rt, sub, "gap", prefix.checkpoint)
  await db.run(
    `UPDATE mcp_event_subscriptions SET ack_cursor = ?, last_gap = COALESCE(?,last_gap) WHERE id = ?`,
    prefix.checkpoint,
    gap ? Date.now() : null,
    id,
  )
  return gap
}

/** Join the delivery transaction, after it has marked an item delivered or abandoned. */
export async function drain(rt: Journal, sub: Subscription): Promise<void> {
  await rt.db.tx(async () => {
    if (!(await lock(rt.db, sub))) throw new Stale()
    if (await advance(rt, sub)) rt.db.afterCommit(rt.poke)
  })
}

export async function checkpoint(
  rt: Journal,
  sub: Subscription,
  events: EventOccurrence[],
  cursor: string | null,
  gap: boolean,
  messageId?: string,
): Promise<void> {
  const { db } = rt
  await db.tx(async () => {
    const row = await lock(db, sub)
    const now = Date.now()
    if (
      !row ||
      (row.state !== "active" && row.state !== "starting") ||
      (row.expires !== null && row.expires <= now)
    )
      throw new Stale()
    if (messageId !== undefined) {
      const receipt = await db.run(
        `INSERT INTO mcp_event_receipts(subscription,kind,id) VALUES (?,'webhook',?) ON CONFLICT DO NOTHING`,
        row.id,
        messageId,
      )
      if (!receipt.changes) return
    }
    const outbound = row.target.kind === "webhook"
    if (gap && !outbound) await notice(rt, row, "gap", cursor)
    const count = await enqueue(rt, row, events)
    const safe = outbound && (await barrier(db, row.id, cursor, gap, !count))
    if (safe && gap) await notice(rt, row, "gap", cursor)
    const visibleGap = gap && (!outbound || safe)
    if (count || visibleGap) {
      const unread = row.target.kind === "bot" ? "OR (kind = 'event' AND read_at IS NULL)" : ""
      if (
        await db.get(
          `SELECT 1 FROM mcp_event_items WHERE subscription = ? AND kind <> 'barrier'
           AND abandoned IS NULL AND (delivered IS NULL ${unread}) OFFSET 1000 LIMIT 1`,
          row.id,
        )
      )
        throw new Backlog()
      db.afterCommit(rt.poke)
    }
    await db.run(
      `UPDATE mcp_event_subscriptions SET state = 'active', started = COALESCE(started,?),
         cursor = ?, ack_cursor = ?, last_gap = COALESCE(?,last_gap), failures = 0, last_error = NULL WHERE id = ?`,
      now,
      cursor,
      safe ? cursor : row.ack_cursor,
      visibleGap ? now : null,
      row.id,
    )
  })
}

function fence(rt: Journal, id: string) {
  rt.db.afterCommit(() => {
    rt.abort(id)
    rt.poke()
  })
}

/** A second remove, with the cleanup generation, finishes upstream cleanup. */
export async function remove(rt: Journal, sub: Subscription): Promise<void> {
  const { db } = rt
  await db.tx(async () => {
    const row = await lock(db, sub)
    if (!row) return
    const { id, rotation } = row
    if (row.target.kind === "webhook") {
      await writeSecret(db, secretKey(id, "out", rotation), "")
      if (rotation > 0) await writeSecret(db, secretKey(id, "out", rotation - 1), "")
    }
    if (
      row.state !== "cleanup" &&
      row.callback &&
      (row.upstream_expiry === null || row.upstream_expiry > Date.now())
    ) {
      await db.run(
        `UPDATE mcp_event_subscriptions SET state = 'cleanup', generation = generation + 1,
           lease_until = 0, due = 0, failures = 0, expires = NULL WHERE id = ?`,
        id,
      )
      await db.run("DELETE FROM mcp_event_items WHERE subscription = ?", id)
      await db.run("DELETE FROM mcp_event_receipts WHERE subscription = ?", id)
    } else {
      if (row.mode === "webhook") await writeSecret(db, secretKey(id, "in"), "")
      await db.run("DELETE FROM mcp_event_subscriptions WHERE id = ?", id)
    }
    fence(rt, id)
  })
}

export async function retire(
  rt: Journal,
  sub: Subscription,
  state: "blocked" | "paused" | "terminated",
  error: string,
): Promise<void> {
  const { db } = rt
  await db.tx(async () => {
    const row = await lock(db, sub)
    if (!row || (row.state !== "starting" && row.state !== "active")) return
    await db.run(
      `UPDATE mcp_event_subscriptions SET generation = generation + 1, state = ?,
         last_error = ?, lease_until = 0 WHERE id = ?`,
      state,
      error,
      row.id,
    )
    if (state !== "paused" && row.started !== null) {
      await notice(rt, { ...row, last_error: error }, "terminated", null)
    }
    fence(rt, row.id)
  })
}

export async function purge(rt: Journal): Promise<void> {
  const now = Date.now()
  const cutoff = now - 86_400_000
  await rt.db.tx(async () => {
    const expired = await rt.db.all<{ id: string; rotation: number }>(
      `UPDATE mcp_event_subscriptions SET previous_until = NULL
       WHERE previous_until <= ? RETURNING id, rotation`,
      now,
    )
    for (const { id, rotation } of expired) {
      await writeSecret(rt.db, secretKey(id, "out", rotation - 1), "")
    }
  })
  // Never purge a pending wake, or a bot's unread body. Receipts live until
  // unsubscribe. Abandoned outbound events belong to advance, not the clock.
  await rt.db.run(
    `DELETE FROM mcp_event_items i USING mcp_event_subscriptions s
     WHERE s.id = i.subscription AND (
       (i.delivered < ? AND (s.target->>'kind' <> 'bot' OR i.kind <> 'event' OR i.read_at < ?))
       OR (i.abandoned < ? AND (i.kind <> 'event' OR s.target->>'kind' <> 'webhook'))
     )`,
    cutoff,
    cutoff,
    cutoff,
  )
}
