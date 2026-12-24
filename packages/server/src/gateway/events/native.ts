import { terminalKind, type Fleet } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import { RpcError, type Fields } from "../protocol.ts"
import { hash, type Runtime } from "./model.ts"
import type { EventType, PollEventsRequestParams, PollEventsResult } from "./beta/schema.ts"

const job = "lasso.job.run_status",
  agent = "lasso.agent.status"
const text = { type: "string" }
function descriptor(
  name: string,
  description: string,
  filter: string,
  properties: Fields,
): EventType {
  return {
    name,
    description,
    delivery: ["poll", "push", "webhook"],
    inputSchema: { type: "object", properties: { [filter]: text }, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  }
}
export const nativeTypes = [
  descriptor(job, "A job run changed status", "jobId", { jobId: text, runId: text, status: text }),
  descriptor(agent, "An agent changed state", "address", {
    address: text,
    createdMs: { type: "integer" },
    state: text,
  }),
]
interface Position {
  head: number
  floor: number
}
interface Row {
  seq: number
  occurred_at: number
  data: Fields | null
}
const invalid = () => new RpcError(-32602, "Invalid native event cursor")
function decode(cursor: string, scope: string, head: number) {
  if (!/^[\w-]{1,512}$/.test(cursor)) throw invalid()
  const parts = Buffer.from(cursor, "base64url").toString().split(":")
  const seq = Number(parts[2])
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > head || encode(scope, seq) !== cursor)
    throw invalid()
  return seq
}
const encode = (scope: string, seq: number) =>
  Buffer.from(`1:${scope}:${seq}`).toString("base64url")

// Read position and matches in the same snapshot. A marker is a boundary,
// never a data event; don't scan past the first match we cannot return.
export function nativePoll(
  { db }: Pick<Runtime, "db">,
  params: Omit<PollEventsRequestParams, "_meta">,
): Promise<PollEventsResult> {
  const { name, arguments: args = {}, cursor, maxAgeMs } = params
  if (name !== job && name !== agent) throw new RpcError(-32023, "Unknown event", { kind: "event" })
  const filter = name === job ? "jobId" : "address",
    value = args[filter]
  if (
    Object.keys(args).some((k) => k !== filter) ||
    (value !== undefined && typeof value !== "string")
  )
    throw new RpcError(-32602, "Invalid native filter")
  const scope = hash(["native", name, args]),
    limit = Math.min(params.maxEvents ?? 50, 200)
  return db.tx(async () => {
    const { head, floor } = (await db.get<Position>(
      "SELECT head,floor FROM mcp_native_position WHERE id=1",
    ))!
    const page = (
      seq: number,
      truncated = false,
      events: PollEventsResult["events"] = [],
      hasMore = seq < head,
    ): PollEventsResult => ({
      resultType: "complete",
      events,
      cursor: encode(scope, seq),
      truncated,
      hasMore,
      nextPollMs: 1000,
    })
    if (cursor == null) return page(head)
    const start = decode(cursor, scope, head)
    if (start < floor) return page(floor, true)
    if (start === head) return page(head)
    if (maxAgeMs !== undefined) {
      const stale = await db.get<{ seq: number }>(
        `SELECT seq FROM mcp_native_events WHERE seq>? AND name=? AND occurred_at<? ORDER BY seq DESC LIMIT 1`,
        start,
        name,
        Math.max(0, Date.now() - maxAgeMs),
      )
      if (stale) return page(stale.seq, true)
    }
    const rows = await db.all<Row>(
      `SELECT seq,occurred_at,data FROM mcp_native_events WHERE seq>? AND name=? AND (data IS NULL OR ?::text IS NULL OR data->>?=?) ORDER BY seq LIMIT ?`,
      start,
      name,
      value,
      filter,
      value,
      limit + 1,
    )
    const events: PollEventsResult["events"] = []
    for (const row of rows) {
      if (events.length === limit || (!row.data && events.length))
        return page(row.seq - 1, false, events)
      if (!row.data) return page(row.seq, true)
      events.push({
        name,
        eventId: `native:${row.seq}`,
        timestamp: new Date(row.occurred_at).toISOString(),
        data: row.data,
      })
    }
    return page(head, false, events)
  })
}
export async function pruneNative(db: Db, now = Date.now()) {
  await db.tx(async () => {
    const removed = await db.get<{ seq: number | null }>(
      `WITH gone AS (DELETE FROM mcp_native_events WHERE occurred_at<? RETURNING seq) SELECT max(seq) AS seq FROM gone`,
      now - 7 * 86400000,
    )
    if (removed?.seq)
      await db.run("UPDATE mcp_native_position SET floor=greatest(floor,?) WHERE id=1", removed.seq)
  })
}
export class AgentHistory {
  private previous: Map<string, string> | undefined
  private chain = Promise.resolve()
  constructor(
    private db: Db,
    private held: () => boolean,
  ) {}
  observe(snapshot: Fleet) {
    const active = this.held() && snapshot.connected
    this.chain = this.chain
      .then(async () => {
        if (!active || !this.held()) {
          this.previous = undefined
          return
        }
        const current = new Map<string, string>(),
          changes: Fields[] = []
        for (const t of snapshot.terminals) {
          if (!t.live || terminalKind(t) !== "agent" || !t.status) continue
          const key = JSON.stringify([t.address, t.createdMs]),
            state = t.status.state
          current.set(key, state)
          if (this.previous?.has(key) && this.previous.get(key) !== state)
            changes.push({ address: t.address, createdMs: t.createdMs, state })
        }
        if (!this.previous || changes.length)
          await this.db.tx(async () => {
            if (!this.previous) {
              const row = await this.db.get<{ observed: number }>(
                "SELECT observed FROM mcp_native_position WHERE id=1 FOR UPDATE",
              )
              if (row?.observed) await this.db.run("SELECT mcp_emit(?,NULL)", agent)
              else await this.db.run("UPDATE mcp_native_position SET observed=true WHERE id=1")
            }
            for (const change of changes)
              await this.db.run("SELECT mcp_emit(?,?)", agent, JSON.stringify(change))
          })
        this.previous = current
      })
      .catch(() => {
        this.previous = undefined
        console.warn("Agent event history interrupted")
      })
    return this.chain
  }
}
