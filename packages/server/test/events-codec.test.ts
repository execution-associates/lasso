import { expect, test } from "bun:test"
import {
  checkHeaders,
  SchemaCheckUnfinished,
  type EventType,
  validateArguments,
  validateDescriptor,
  validateOccurrence,
  wire,
} from "../src/gateway/events/protocol.ts"
import { modernParams, RpcError } from "../src/gateway/protocol.ts"

const incident: EventType = {
  name: "incident.created",
  title: "Incident created",
  description: "A new incident",
  delivery: ["poll", "push", "webhook"],
  inputSchema: {
    type: "object",
    properties: {
      severity: { type: "string", enum: ["P1", "P2"], default: "P1" },
      region: { type: "string", "x-mcp-header": "Region" },
      tenant: { type: "object", properties: { id: { type: "integer", "x-mcp-header": "Tenant" } } },
    },
    additionalProperties: false,
  },
  payloadSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $defs: { id: { type: "integer" } },
    type: "object",
    properties: { id: { $ref: "#/$defs/id" } },
    required: ["id"],
  },
  _meta: { source: "ops" },
}
const occurrence = {
  name: incident.name,
  eventId: "evt_001",
  data: { id: 42 },
  timestamp: "2026-02-19T15:30:00Z",
}
const _meta = { "io.modelcontextprotocol/subscriptionId": 1 }

test("delivery positions default to null without altering list tokens or poll members", () => {
  const params = modernParams({ name: incident.name })
  expect(wire("PollEventsRequestParams", params)).toEqual({ ...params, cursor: null })
  const list = modernParams({})
  expect(wire("ListEventsRequestParams", list)).toEqual(list)
  expect(() => wire("ListEventsRequestParams", { ...list, cursor: null })).toThrow(RpcError)
  const page = {
    resultType: "complete",
    events: [occurrence],
    truncated: false,
    hasMore: true,
    nextPollMs: 0,
  }
  const reply = { jsonrpc: "2.0", id: 1, result: page }
  expect(wire("PollEventsResultResponse", reply)).toEqual({
    ...reply,
    result: { ...page, cursor: null },
  })
  expect(() => wire("PollEventsResult", { ...page, cursor: 1 })).toThrow(RpcError)
  expect(() => wire("PollEventsResult", { ...page, resultType: "pending" })).toThrow(RpcError)
  expect(() => wire("ListEventsResult", { events: [incident] })).toThrow(RpcError)
  expect(wire("WebhookBody", { type: "gap" })).toEqual({ type: "gap", cursor: null })
  expect(wire("WebhookBody", occurrence)).toEqual({ ...occurrence, cursor: null })
  expect(() => wire("WebhookBody", { ...occurrence, type: "gap" })).toThrow(RpcError)
  expect(
    wire("SubscribeEventsResult", {
      id: "sub_1",
      resultType: "complete",
      refreshBefore: null,
      truncated: false,
    }),
  ).toMatchObject({ cursor: null })
})

test("push frames need the subscription id, including the empty final response", () => {
  const notification = {
    jsonrpc: "2.0",
    method: "notifications/events/event",
    params: { ...occurrence, _meta, cursor: "historyId_99842" },
  }
  expect(wire("EventNotification", notification)).toEqual(notification)
  expect(() => wire("EventNotification", { ...notification, params: occurrence })).toThrow(RpcError)
  expect(wire("EventsHeartbeatNotificationParams", { _meta })).toEqual({ _meta, cursor: null })
  expect(() => wire("StreamEventsResult", { resultType: "complete" })).toThrow(RpcError)
  expect(() => wire("StreamEventsResult", { _meta, resultType: "partial" })).toThrow(RpcError)
})

test("peer schemas enforce arguments and occurrences without coercion or default insertion", async () => {
  const type = await validateDescriptor(incident)
  expect(type).toEqual(incident)
  expect(await validateArguments(type)).toEqual({})
  expect(await validateArguments(type, { severity: "P1" })).toEqual({ severity: "P1" })
  for (const args of [null, [], { severity: "P3" }, { tenant: { id: "42" } }, { unknown: 1 }])
    await expect(validateArguments(type, args)).rejects.toMatchObject({ code: -32602 })
  await validateOccurrence(type, occurrence)
  for (const invalid of [
    { name: "other" },
    { eventId: "" },
    { timestamp: "2026-02-29T00:00:00Z" },
    { data: [] },
    { data: { id: "42" } },
  ])
    await expect(validateOccurrence(type, { ...occurrence, ...invalid })).rejects.toThrow(RpcError)
})

test("unusable peer descriptors fail independently, including oversized or external schemas", async () => {
  for (const payloadSchema of [
    { $schema: "http://json-schema.org/draft-07/schema#" },
    { $ref: "https://example.com/remote" },
    { $ref: "#/$defs/missing" },
    { type: "not-a-type" },
    { $async: true },
    { description: "é".repeat(128 * 1024) },
  ])
    await expect(validateDescriptor({ ...incident, payloadSchema })).rejects.toThrow(RpcError)
  for (const delivery of [[], ["poll", "poll"], ["sse"]])
    await expect(validateDescriptor({ ...incident, delivery })).rejects.toThrow(RpcError)
  expect(await validateDescriptor(incident)).toEqual(incident)
})

test("header annotations must be unique, token-safe, primitive and statically reachable", async () => {
  const field = { type: "string", "x-mcp-header": "Tenant" }
  for (const properties of [
    { a: field, b: { ...field, "x-mcp-header": "tenant" } },
    { a: { ...field, "x-mcp-header": "bad name" } },
    { a: { ...field, type: "number" } },
    { a: { anyOf: [field] } },
    { a: { type: "array", items: field } },
  ]) {
    const inputSchema = { type: "object", properties }
    await expect(validateDescriptor({ ...incident, inputSchema })).rejects.toThrow(RpcError)
  }
})

test("argument mirrors compare encoded values and reject absent or extra headers", () => {
  const args = { region: "=?base64?abc?=", tenant: { id: 0 } }
  const headers = new Headers({
    "Mcp-Param-Region": `=?base64?${Buffer.from(args.region).toString("base64")}?=`,
    "Mcp-Param-Tenant": "0",
  })
  checkHeaders(headers, incident, args)
  for (const change of [
    (h: Headers) => h.delete("Mcp-Param-Tenant"),
    (h: Headers) => h.set("Mcp-Param-Region", args.region),
    (h: Headers) => h.set("Mcp-Param-Extra", ""),
  ]) {
    const changed = new Headers(headers)
    change(changed)
    expect(() => checkHeaders(changed, incident, args)).toThrow("Header mismatch")
  }
})

test("a check that does not finish is no verdict on the arguments", async () => {
  // Every item compared with every other: far longer than a check may take.
  const slow: EventType = {
    ...incident,
    inputSchema: { type: "object", properties: { ids: { type: "array", uniqueItems: true } } },
  }
  const ids = Array.from({ length: 40_000 }, (_, id) => ({ id }))
  const refused = validateArguments(slow, { ids })
  await expect(refused).rejects.toBeInstanceOf(SchemaCheckUnfinished)
  await expect(refused).rejects.not.toBeInstanceOf(RpcError)
})
