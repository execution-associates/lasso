import { eventError } from "../client.ts"
import { type Fields, prefix, RpcError } from "../protocol.ts"
import type { Caller } from "../registry.ts"
import type {
  PollEventsRequestParams,
  StreamEventsRequestParams,
  SubscribeEventsRequestParams,
  UnsubscribeEventsRequestParams,
} from "./beta/schema.ts"
import { listEvents, offers, resolveOffer, type Offer } from "./catalog.ts"
import type { Runtime } from "./model.ts"
import { register, unregister } from "./outbound.ts"
import { checkHeaders, wire } from "./protocol.ts"
import { poll, stream } from "./reader.ts"

type Session = Caller & { signal: AbortSignal }

export async function dispatchEvents(
  rt: Runtime,
  caller: Session,
  method: string,
  params: Fields,
  headers: Headers,
  id: string | number,
  direct: string | undefined,
  release: () => void,
): Promise<Fields | Response> {
  wire("RequestId", id)
  if (method === "events/list") {
    wire("ListEventsRequestParams", params)
    for (const name of headers.keys())
      if (name === "mcp-name" || name.startsWith("mcp-param-"))
        throw new RpcError(-32020, "Header mismatch")
    return listEvents(rt, caller, params.cursor, direct)
  }
  async function resolve(request: { name: string; arguments?: Fields }) {
    let offer: Offer
    try {
      offer = await resolveOffer(rt, caller, request.name, direct)
    } catch (error) {
      // Only enumerate sibling sources on a miss. An endpoint with no visible
      // Events capability must behave like a server without this extension.
      if (
        error instanceof RpcError &&
        (error.code === -32023 || error.code === -32024) &&
        !(await offers(rt, caller, direct)).length
      )
        throw new RpcError(-32601, "Method not found")
      throw error
    }
    // The reader and webhook registrar validate arguments against the current
    // contract before I/O. Check downstream mirrors before translating names.
    checkHeaders(headers, offer.type, request.arguments)
    caller.signal.throwIfAborted()
    return offer
  }
  if (method === "events/subscribe") {
    const request = wire<SubscribeEventsRequestParams>("SubscribeEventsRequestParams", params)
    return register(rt, caller, await resolve(request), request)
  }
  if (method === "events/unsubscribe") {
    const request = wire<UnsubscribeEventsRequestParams>("UnsubscribeEventsRequestParams", params)
    return unregister(rt, caller, await resolve(request), request)
  }
  if (method !== "events/poll" && method !== "events/stream")
    throw new RpcError(-32601, "Method not found")
  const mode = method === "events/poll" ? "poll" : "push"
  const request = wire<PollEventsRequestParams | StreamEventsRequestParams>(
    mode === "poll" ? "PollEventsRequestParams" : "StreamEventsRequestParams",
    params,
  )
  const offer = await resolve(request)
  if (!offer.delivery.includes(mode))
    throw new RpcError(-32026, "Unsupported Events mode", { feature: "deliveryMode", value: mode })
  const translated = { ...request, name: offer.type.name }
  if (mode === "push") return push(rt, caller, offer, translated, id, release)
  const result = await poll(rt, caller, offer.server, translated, caller.signal)
  if (offer.name !== offer.type.name) for (const event of result.events) event.name = offer.name
  return { ...result }
}

// Do not commit the SSE headers before the reader has accepted the cursor,
// checked authorization and validated the first active frame. After that point
// transport loss ends the POST without a final result, so the client resumes.
function push(
  rt: Runtime,
  caller: Session,
  offer: Offer,
  request: StreamEventsRequestParams,
  id: string | number,
  release: () => void,
): Promise<Response> {
  const ready = Promise.withResolvers<Response>()
  const cancel = new AbortController()
  const signal = AbortSignal.any([caller.signal, cancel.signal])
  const encoder = new TextEncoder()
  const _meta = { [prefix + "subscriptionId"]: id }
  let opened = false
  let resume: (() => void) | undefined
  const wake = () => resume?.()
  const body: ReadableStream<Uint8Array> = new ReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener("abort", wake, { once: true })
      async function send(message: Fields) {
        signal.throwIfAborted()
        if (controller.desiredSize === 0) {
          const demand = Promise.withResolvers<void>()
          resume = demand.resolve
          await demand.promise
          resume = undefined
          signal.throwIfAborted()
        }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(message)}\n\n`))
      }
      const notify = async (method: string, fields: Fields) => {
        if (!opened) {
          ready.resolve(
            new Response(body, {
              headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
            }),
          )
          opened = true
        }
        if (method === "notifications/events/event") fields.name = offer.name
        await send({ jsonrpc: "2.0", method, params: { ...fields, _meta } })
      }
      async function relay() {
        try {
          await stream(rt, caller, offer.server, request, signal, notify)
        } catch (error) {
          if (!opened) throw error
          if (!(error instanceof RpcError) || ![-32023, -32024, -32026].includes(error.code)) return
          const { code, data } = eventError(error)
          const message = code === -32024 ? "Forbidden" : "Event contract changed"
          await notify("notifications/events/terminated", { error: { code, message, data } })
        }
        await send({ jsonrpc: "2.0", id, result: { resultType: "complete", _meta } })
      }
      void relay()
        .catch(ready.reject)
        .finally(() => {
          signal.removeEventListener("abort", wake)
          if (!cancel.signal.aborted) controller.close()
          if (opened) release()
        })
    },
    pull: wake,
    cancel: () => cancel.abort(),
  })
  return ready.promise
}
