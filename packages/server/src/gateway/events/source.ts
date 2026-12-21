import { RetryError } from "../credentials.ts"
import { NeedsAuth } from "../registry.ts"
import { object, RpcError } from "../protocol.ts"
import type { EventOccurrence, EventDeliveryMode, EventType } from "./beta/schema.ts"
import type { Runtime, Subscription, Policy } from "./model.ts"
import { authorized, policy } from "./policy.ts"
import { Backlog, checkpoint, retire, Stale, get } from "./store.ts"
import { subscribe, unsubscribe } from "./inbound.ts"
import { poll, stream } from "./reader.ts"
export { poll, stream }

export async function modes(
  rt: Runtime,
  server: string | null,
  type: EventType,
  settings?: Policy,
) {
  const usable: EventDeliveryMode[] = []
  for (const mode of ["push", "poll"] as const) if (type.delivery.includes(mode)) usable.push(mode)
  if (server && type.delivery.includes("webhook")) {
    const config = rt.gateway.registry.get(server)
    if (
      (config.transport === "stdio" ||
        (config.auth !== "none" && config.url.startsWith("https://"))) &&
      (settings ?? (await policy(rt))).callbackOrigin
    )
      usable.push("webhook")
  }
  return usable
}

export function delay(failures: number) {
  return Math.min(300000, Math.round(1000 * 2 ** Math.min(failures, 9) * (1 + Math.random() * 0.4)))
}
export function pollDelay(floor: number, next: number, more: boolean) {
  return more ? 0 : Math.max(floor, next)
}

// A claim is one push connection, one complete poll drain, or one renewal.
// Only a successful journal transaction changes the replay position.
export async function consume(rt: Runtime, sub: Subscription, signal: AbortSignal) {
  const { id, generation, server, caller, name, args, mode } = sub
  const schedule = async (due: number, error: string | null = null) => {
    await rt.db.run(
      `UPDATE mcp_event_subscriptions SET due=?,last_error=?,failures=CASE WHEN ?::text IS NULL THEN 0 ELSE failures+1 END WHERE id=? AND generation=?`,
      Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(due)),
      error,
      error,
      id,
      generation,
    )
  }
  const commit = async (events: EventOccurrence[], cursor: string | null, gap: boolean) => {
    signal.throwIfAborted()
    if (!rt.held()) throw new Stale()
    // The downstream grant can be refreshed while this push stays connected.
    const current = sub.target.kind === "webhook" ? await get(rt, id) : sub
    if (current?.generation !== generation) throw new Stale()
    if (!(await authorized(rt, current))) throw new RpcError(-32024, "Forbidden")
    signal.throwIfAborted()
    await checkpoint(rt, sub, events, cursor, gap && cursor !== null)
  }
  try {
    if (sub.state === "cleanup") return await unsubscribe(rt, sub, signal)
    if (mode === "webhook") {
      if (!server) throw new RpcError(-32026, "Unsupported delivery mode")
      const config = rt.gateway.registry.get(server)
      if (
        config.transport !== "stdio" &&
        (config.auth === "none" || !config.url.startsWith("https://"))
      )
        throw new RpcError(-32024, "Forbidden")
      const due = await subscribe(rt, sub, signal)
      const row = await get(rt, id)
      return await schedule(due, row?.upstream_status?.active === false ? "suspended" : null)
    }
    const params = {
      name,
      arguments: args,
      cursor: sub.cursor,
      ...(sub.max_age === null ? {} : { maxAgeMs: sub.max_age }),
    }
    if (sub.started !== null && sub.cursor === null) {
      await rt.db.run(
        "UPDATE mcp_event_subscriptions SET last_gap=? WHERE id=? AND generation=?",
        Date.now(),
        id,
        generation,
      )
    }
    if (mode === "push") {
      let termination: RpcError | undefined
      await stream(
        rt,
        caller,
        server,
        { ...params, heartbeatMs: 30000 },
        signal,
        async (method, frame) => {
          if (method === "notifications/events/terminated") {
            const error = object(frame.error)
            termination = new RpcError(Number(error.code), "Subscription terminated", error.data)
            return
          }
          if (method === "notifications/events/error") return
          const events: EventOccurrence[] = []
          if (method === "notifications/events/event") {
            const { eventId, timestamp, data } = frame as unknown as EventOccurrence
            events.push({ name, eventId, timestamp, data })
          }
          await commit(events, (frame.cursor ?? null) as string | null, frame.truncated === true)
        },
      )
      if (termination) {
        if (server && [-32023, -32026].includes(termination.code)) {
          const type = (await rt.gateway.events(caller, server, true)).find((t) => t.name === name)
          if (type?.delivery.includes("push") && !sub.failures)
            return await schedule(Date.now() + 1000, "rediscover")
        }
        if ([-32024, -32602].includes(termination.code)) throw termination
      }
      return await retire(rt, sub, "terminated", "terminated")
    }
    const { pollFloorMs } = await policy(rt)
    let stalls = 0
    for (;;) {
      signal.throwIfAborted()
      const result = await poll(rt, caller, server, { ...params, maxEvents: 50 }, signal)
      await commit(result.events, result.cursor, result.truncated)
      if (!result.hasMore)
        return await schedule(Date.now() + pollDelay(pollFloorMs, result.nextPollMs, false))
      stalls = result.cursor === params.cursor ? stalls + 1 : 0
      if (stalls >= 2) throw new Error("Stalled poll")
      params.cursor = result.cursor
      await Bun.sleep(0)
    }
  } catch (error) {
    if (signal.aborted || error instanceof Stale) return
    const code = error instanceof RpcError ? error.code : 0
    const auth = error instanceof NeedsAuth || code === -32024
    if (sub.state !== "cleanup") {
      if (auth) return retire(rt, sub, "blocked", "forbidden")
      if (code === -32602) return retire(rt, sub, "paused", "invalid_params")
      if ([-32020, -32023, -32026, -32601].includes(code))
        return retire(rt, sub, "terminated", "contract")
    }
    const now = Date.now()
    const due = Math.max(
      now + delay(sub.failures),
      error instanceof RetryError ? error.retryAt(now) : 0,
    )
    await schedule(due, auth ? "forbidden" : error instanceof Backlog ? "backlog" : "transport")
  }
}
