import { setTimeout as sleep } from "node:timers/promises"
import { eventError, type EventFrame } from "../client.ts"
import { type Fields, RpcError } from "../protocol.ts"
import type { Caller } from "../registry.ts"
import type {
  EventOccurrence,
  EventSubscriptionParams,
  EventType,
  EventsActiveNotificationParams,
  EventsHeartbeatNotificationParams,
  PollEventsRequestParams,
  PollEventsResult,
  StreamEventsRequestParams,
} from "./beta/schema.ts"
import type { Runtime } from "./model.ts"
import { nativePoll } from "./native.ts"
import { permitted, sourceGeneration } from "./policy.ts"
import { validBatch, validateArguments, validateOccurrence, wire } from "./protocol.ts"

const active = "notifications/events/active"
const event = "notifications/events/event"
const heartbeat = "notifications/events/heartbeat"
const terminated = "notifications/events/terminated"
const failure = "notifications/events/error"

async function access(rt: Runtime, caller: Caller, server: string | null, name: string) {
  const generation = await sourceGeneration(rt, server)
  return async () => {
    if (
      !(await permitted(rt, caller, server, name)) ||
      (server !== null && (!generation || (await sourceGeneration(rt, server)) !== generation))
    )
      throw new RpcError(-32024, "Forbidden")
  }
}

function requireMode(type: EventType, value: "poll" | "push") {
  if (!type.delivery.includes(value))
    throw new RpcError(-32026, "Unsupported Events mode", { feature: "deliveryMode", value })
}

function subscription({
  name,
  arguments: args = {},
  cursor = null,
  maxAgeMs,
}: Omit<EventSubscriptionParams, "_meta">) {
  return { name, arguments: args, cursor, ...(maxAgeMs === undefined ? {} : { maxAgeMs }) }
}

function occurrence({ name, eventId, timestamp, data }: EventOccurrence) {
  return { name, eventId, timestamp, data }
}

const changed = (feature: "inputSchema" | "payloadSchema") =>
  new RpcError(-32026, "Event contract changed", { feature, reason: "schema_changed" })

// Recheck a bad delivery against a fresh descriptor, not against the next
// delivery. In particular, never open another stream with the original cursor.
function contract(
  rt: Runtime,
  caller: Caller,
  server: string,
  params: Omit<EventSubscriptionParams, "_meta">,
  mode: "poll" | "push",
  initial: EventType,
) {
  let current = initial
  return async <T>(validate: (type: EventType) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      const types = await rt.gateway.events(caller, server, attempt > 0)
      const type = types.find((t) => t.name === params.name)
      if (!type) throw new RpcError(-32023, "Unknown event", { kind: "event" })
      if (type !== current) {
        requireMode(type, mode)
        try {
          await validateArguments(type, params.arguments)
        } catch (error) {
          if (error instanceof RpcError) throw changed("inputSchema")
          throw error
        }
        current = type
      }
      try {
        return await validate(type)
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        if (attempt) throw changed("payloadSchema")
      }
    }
  }
}

export async function poll(
  rt: Runtime,
  caller: Caller,
  server: string | null,
  params: Omit<PollEventsRequestParams, "_meta">,
  signal: AbortSignal,
): Promise<PollEventsResult> {
  signal.throwIfAborted()
  const check = await access(rt, caller, server, params.name)
  await check()
  let result: PollEventsResult
  if (server === null) result = await nativePoll(rt, params)
  else {
    const request = { ...subscription(params), maxEvents: params.maxEvents }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)])
    const { raw, type } = await rt.gateway.eventRequest(
      caller,
      server,
      params.name,
      params.arguments,
      async (client, type, headers) => {
        requireMode(type, "poll")
        deadline.throwIfAborted()
        return { raw: await client.call("events/poll", request, deadline, headers), type }
      },
    )
    const validate = contract(rt, caller, server, params, "poll", type)
    result = await validate<PollEventsResult>(async (descriptor) => {
      const page = wire<PollEventsResult>("PollEventsResult", raw)
      const { cursor, hasMore, nextPollMs, truncated } = page
      if (
        (request.cursor === null && page.events.length) ||
        (params.maxEvents !== undefined && page.events.length > params.maxEvents)
      )
        throw changed("payloadSchema")
      deadline.throwIfAborted()
      if (!(await validBatch(descriptor, page.events))) throw changed("payloadSchema")
      const events = page.events.map(occurrence)
      return {
        resultType: "complete",
        cursor,
        events,
        hasMore,
        nextPollMs,
        truncated: cursor !== null && truncated,
      }
    })
  }
  await check()
  signal.throwIfAborted()
  return result
}

async function nativeStream(
  rt: Runtime,
  params: Omit<StreamEventsRequestParams, "_meta">,
  signal: AbortSignal,
  send: EventFrame,
) {
  const heartbeatMs = Math.min(45000, Math.max(5000, params.heartbeatMs ?? 30000))
  // A native poll cursor covers a whole batch. Read one match at a time so a
  // disconnect immediately after any notification can resume from that frame.
  const request = { ...subscription(params), maxEvents: 1 }
  let first = true
  let due = 0
  for (;;) {
    signal.throwIfAborted()
    const { events, cursor, truncated, hasMore } = await nativePoll(rt, request)
    const item = events[0]
    if (first || truncated) {
      await send(active, { cursor: item ? request.cursor : cursor, truncated, heartbeatMs })
      first = false
      due = Date.now() + heartbeatMs
    }
    if (item) {
      await send(event, { ...item, cursor })
      due = Date.now() + heartbeatMs
    } else if (Date.now() >= due) {
      await send(heartbeat, { cursor })
      due = Date.now() + heartbeatMs
    }
    request.cursor = cursor
    if (!hasMore) await sleep(Math.min(1000, due - Date.now()), undefined, { signal })
  }
}

async function frame(method: string, params: Fields, type: EventType): Promise<Fields> {
  switch (method) {
    case active: {
      const { cursor, heartbeatMs, truncated } = wire<EventsActiveNotificationParams>(
        "EventsActiveNotificationParams",
        params,
      )
      return { cursor, heartbeatMs, truncated: cursor !== null && truncated }
    }
    case heartbeat: {
      const { cursor } = wire<EventsHeartbeatNotificationParams>(
        "EventsHeartbeatNotificationParams",
        params,
      )
      return { cursor }
    }
    case event: {
      const item = wire<EventOccurrence>("EventNotificationParams", params)
      await validateOccurrence(type, item)
      return { ...occurrence(item), cursor: item.cursor ?? null }
    }
    case failure:
    case terminated: {
      wire("EventsErrorNotificationParams", params)
      const { code, message, data } = eventError(params.error)
      return { error: { code, message, data } }
    }
    default:
      throw changed("payloadSchema")
  }
}

export async function stream(
  rt: Runtime,
  caller: Caller,
  server: string | null,
  params: Omit<StreamEventsRequestParams, "_meta">,
  signal: AbortSignal,
  onFrame: EventFrame,
): Promise<void> {
  signal.throwIfAborted()
  const check = await access(rt, caller, server, params.name)
  await check()
  const stop = new AbortController()
  const live = AbortSignal.any([signal, stop.signal])
  const send: EventFrame = async (method, fields) => {
    await check()
    live.throwIfAborted()
    await onFrame(method, fields)
  }
  let watchdog: ReturnType<typeof setTimeout> | undefined
  function arm(ms: number) {
    clearTimeout(watchdog)
    watchdog = setTimeout(
      () => stop.abort(new Error("Event stream silent")),
      Math.min(ms, 2147483647),
    )
  }
  async function recheck() {
    try {
      await check()
      if (!live.aborted) timer = setTimeout(recheck, 10000)
    } catch (error) {
      stop.abort(error)
    }
  }
  let timer = setTimeout(recheck, 10000)
  try {
    if (server === null) return await nativeStream(rt, params, live, send)
    const request = { ...subscription(params), heartbeatMs: params.heartbeatMs ?? 30000 }
    const failed = await rt.gateway.eventRequest(
      caller,
      server,
      params.name,
      params.arguments,
      async (client, type, headers) => {
        requireMode(type, "push")
        live.throwIfAborted()
        const validate = contract(rt, caller, server, params, "push", type)
        let begun = false
        let ended = false
        let silence = 0
        arm(20000)
        try {
          await client.stream(request, live, headers, async (method, fields) => {
            begun = true
            live.throwIfAborted()
            clearTimeout(watchdog)
            const message = await validate(async (descriptor) => {
              if (!silence && method !== active) throw changed("payloadSchema")
              return frame(method, fields, descriptor)
            })
            if (method === active) silence = 3 * Number(message.heartbeatMs)
            await send(method, message)
            ended = method === terminated
            // Both transports apply backpressure while send is pending. The
            // peer isn't silent while we're busy writing to our own consumer.
            if (!ended) arm(silence)
          })
          if (!ended) throw new Error("Event stream lost")
          return undefined
        } catch (error) {
          // eventRequest may retry a rejected request, never an established
          // subscription, even if the consumer itself threw a retryable code.
          if (!begun) throw error
          return { error }
        } finally {
          clearTimeout(watchdog)
        }
      },
    )
    if (failed) throw failed.error
  } catch (error) {
    live.throwIfAborted()
    throw error
  } finally {
    clearTimeout(timer)
    stop.abort()
  }
}
