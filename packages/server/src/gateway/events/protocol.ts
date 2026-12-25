import Ajv2020 from "ajv/dist/2020.js"
import addFormats from "ajv-formats"
import { type Fields, object, RpcError, toolHeaders } from "../protocol.ts"
import pinned from "./beta/schema.json" with { type: "json" }
import type { EventOccurrence, EventType } from "./beta/schema.ts"
import type { SchemaCheck } from "./schema-worker.ts"

export type { EventType }

// Only the pinned definitions run in this process. getSchema compiles each
// named validator lazily and caches it in this registry.
const registry = addFormats(
  new Ajv2020({ strict: false, strictNumbers: true, ownProperties: true }),
)
registry.addSchema(pinned)
const delivery = {
  EventOccurrence: true,
  EventSubscriptionParams: true,
  PollEventsRequestParams: true,
  StreamEventsRequestParams: true,
  SubscribeEventsRequestParams: true,
  PollEventsResult: true,
  SubscribeEventsResult: true,
  EventsActiveNotificationParams: true,
  EventsHeartbeatNotificationParams: true,
  EventNotificationParams: true,
  WebhookGapEnvelope: true,
} satisfies Partial<Record<keyof typeof pinned.$defs, true>>

// The prose treats a missing delivery cursor as null, including on some
// envelopes where the generated schema requires it. Do not default list tokens
// or descend into event data, arguments, metadata, or poll batch members.
function normalize(def: string, value: unknown): unknown {
  const fields = object(value)
  if (fields !== value) return value
  if (def === "WebhookBody") {
    if (Object.hasOwn(fields, "type")) {
      if ("eventId" in fields || "data" in fields)
        throw new RpcError(-32602, "Invalid webhook control")
      if (fields.type !== "gap") return value
    }
  } else if (!Object.hasOwn(delivery, def)) {
    const result = def.endsWith("ResultResponse")
    if (!result && !def.endsWith("Request") && !def.endsWith("Notification")) return value
    const key = result ? "result" : "params"
    const nested = result ? def.slice(0, -"Response".length) : `${def}Params`
    const normalized = normalize(nested, fields[key])
    return normalized === fields[key] ? value : { ...fields, [key]: normalized }
  }
  return fields.cursor === undefined ? { ...fields, cursor: null } : value
}

export function wire<T>(def: string, value: unknown): T {
  if (!Object.hasOwn(pinned.$defs, def)) throw new Error(`Unknown Events definition: ${def}`)
  const validate = registry.getSchema(`${pinned.$id}#/$defs/${def}`)
  const normalized = normalize(def, value)
  if (!validate?.(normalized)) throw new RpcError(-32602, `Invalid ${def}`)
  const result = def.endsWith("ResultResponse") ? object(normalized).result : normalized
  if (
    (def.endsWith("ResultResponse") || def.endsWith("Result")) &&
    object(result).resultType !== "complete"
  )
    throw new RpcError(-32602, "Expected complete Events result")
  return normalized as T
}

// Standalone Bun resolves worker entry points from the shared src/ root.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./gateway/events/schema-worker.ts" : "./schema-worker.ts",
  import.meta.url,
)
let available = 4
const waiting: (() => void)[] = []
/**
 * A check that reached no verdict: its isolate did not start, ran past its
 * deadline or died, as happens on a busy machine. Not an RpcError: callers take
 * those as the peer's or the caller's fault and pause or end a subscription,
 * where this is retried.
 */
export class SchemaCheckUnfinished extends Error {
  constructor() {
    super("Event schema check did not finish")
  }
}

async function check(request: SchemaCheck) {
  for (const schema of [request.input, request.payload])
    if (schema && Buffer.byteLength(JSON.stringify(schema)) > 256 * 1024) return false

  // Bound concurrent isolates even when several catalogs or batches arrive
  // together. Starting one has a deadline of its own: it takes most of a second
  // on a busy machine, and says nothing about the schema. The second one covers
  // compilation and evaluation.
  if (available) available--
  else {
    const slot = Promise.withResolvers<void>()
    waiting.push(slot.resolve)
    await slot.promise
  }
  const { promise, resolve } = Promise.withResolvers<boolean | undefined>()
  let timer = setTimeout(() => resolve(undefined), 10_000)
  let worker: Worker | undefined
  try {
    worker = new Worker(workerUrl)
    worker.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (data !== "ready") return resolve(data === true)
      clearTimeout(timer)
      timer = setTimeout(() => resolve(undefined), 1000)
    })
    worker.addEventListener("error", () => resolve(undefined))
    worker.addEventListener("close", () => resolve(undefined))
    worker.postMessage(request)
    const verdict = await promise
    if (verdict === undefined) throw new SchemaCheckUnfinished()
    return verdict
  } finally {
    clearTimeout(timer)
    worker?.terminate()
    const next = waiting.shift()
    if (next) next()
    else available++
  }
}

export async function validateDescriptor(
  value: unknown,
  checked?: Set<string>,
): Promise<EventType> {
  const type = wire<EventType>("EventType", value)
  if (!type.name || new Set(type.delivery).size !== type.delivery.length)
    throw new RpcError(-32602, "Invalid event descriptor")
  // Many catalogs repeat a contract across names. Keep only fingerprints of
  // accepted schemas, for this one listing, never a live peer validator.
  const key =
    checked && Bun.SHA256.hash(JSON.stringify([type.inputSchema, type.payloadSchema]), "hex")
  if (!key || !checked?.has(key)) {
    if (!(await check({ input: type.inputSchema, payload: type.payloadSchema })))
      throw new RpcError(-32602, "Invalid event descriptor")
    if (key) checked?.add(key)
  }
  // Also checks case-insensitive uniqueness using the actual header encoder.
  toolHeaders(type.inputSchema, undefined)
  return type
}

export async function validateArguments(type: EventType, args: unknown = {}): Promise<Fields> {
  const value = object(args)
  if (value !== args || !(await check({ input: type.inputSchema, value })))
    throw new RpcError(-32602, "Invalid event arguments")
  toolHeaders(type.inputSchema, value)
  return value
}

// The pinned PollEventsResult validator already checked each occurrence's envelope.
export async function validBatch(type: EventType, events: EventOccurrence[]) {
  if (!events.length) return true
  if (events.some((item) => !item.eventId || item.name !== type.name)) return false
  return check({ payload: type.payloadSchema, batch: events.map((item) => item.data) })
}

export async function validateOccurrence(type: EventType, value: unknown): Promise<void> {
  const event = wire<EventOccurrence>("EventOccurrence", value)
  if (
    !event.eventId ||
    event.name !== type.name ||
    !(await check({ payload: type.payloadSchema, value: event.data }))
  )
    throw new RpcError(-32026, "Invalid event occurrence", {
      feature: "payloadSchema",
      reason: "schema_changed",
    })
}

export function checkHeaders(headers: Headers, type: EventType, args: unknown): void {
  const expected = toolHeaders(type.inputSchema, args)
  for (const [name, value] of expected)
    if (headers.get(name) !== value) throw new RpcError(-32020, "Header mismatch")
  for (const name of headers.keys())
    if (name.toLowerCase().startsWith("mcp-param-") && !expected.has(name))
      throw new RpcError(-32020, "Header mismatch")
}
