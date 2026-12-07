import { afterAll, beforeEach, expect, test } from "bun:test"
import { Tap } from "../src/tap.ts"

// What the fake Anthropic saw, and what it answers with.
const seen: Array<{ path: string; headers: Record<string, string>; body: string }> = []
let answer: () => Response = () => new Response("unset", { status: 500 })

const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    seen.push({
      path: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    })
    return answer()
  },
})
afterAll(() => fake.stop(true))
beforeEach(() => {
  seen.length = 0
})

const sse = (events: ReadonlyArray<Record<string, unknown>>) =>
  events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")

const reply = [
  { type: "message_start", message: { id: "m1" } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_stop" },
]

const streaming = (body: string) => () =>
  new Response(body, { headers: { "content-type": "text/event-stream" } })

const turn = '{"stream":true,"tools":[{"name":"Bash"}]}'

const ask = (tap: Tap, headers: Record<string, string>, body = turn) =>
  tap.serve(
    new Request("http://127.0.0.1/tap/v1/messages?beta=true", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
    "/v1/messages",
  )

test("passes a request through as it came, credentials included, and the answer back untouched", async () => {
  const body = sse(reply)
  answer = streaming(body)
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  const response = await ask(tap, {
    authorization: "Bearer oauth-token",
    "anthropic-beta": "oauth-2025-04-20",
    "x-claude-code-session-id": "s1",
  })
  expect(await response.text()).toBe(body)
  expect(seen[0]?.path).toBe("/v1/messages?beta=true")
  expect(seen[0]?.headers.authorization).toBe("Bearer oauth-token")
  expect(seen[0]?.headers["anthropic-beta"]).toBe("oauth-2025-04-20")
  expect(seen[0]?.body).toBe(turn)
})

test("keeps the main thread's events for its session, ending in the message's end", async () => {
  answer = streaming(sse(reply))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  await (await ask(tap, { "x-claude-code-session-id": "s1" })).text()
  const read = tap.read("s1", 0)
  expect(read.next).toBe(reply.length + 1)
  expect(read.events.at(0)).toEqual({
    type: "stream_event",
    parent_tool_use_id: null,
    event: reply[0],
  })
  expect(read.events.at(-1)).toEqual({ type: "assistant", parent_tool_use_id: null })
  // A read from where the last one ended has nothing new.
  expect(tap.read("s1", read.next).events).toEqual([])
})

test("a new message drops the one before; a read from before it starts at the new one", async () => {
  answer = streaming(sse(reply))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  await (await ask(tap, { "x-claude-code-session-id": "s1" })).text()
  const first = tap.read("s1", 0).next
  await (await ask(tap, { "x-claude-code-session-id": "s1" })).text()
  const read = tap.read("s1", 0)
  expect(read.next).toBe(first * 2)
  expect(read.events.length).toBe(first)
})

test("a subagent's stream, a side call and an unnamed session are not kept", async () => {
  answer = streaming(sse(reply))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  await (
    await ask(tap, { "x-claude-code-session-id": "s1", "x-claude-code-agent-id": "a1" })
  ).text()
  await (await ask(tap, {})).text()
  // Claude Code's title for the session streams too, as JSON, but offers no tools.
  await (await ask(tap, { "x-claude-code-session-id": "s1" }, '{"stream":true}')).text()
  // Marked a side call, tools or not.
  await (
    await ask(tap, { "x-claude-code-session-id": "s1", "x-claude-code-request-class": "auxiliary" })
  ).text()
  answer = () => Response.json({ content: [] })
  await (await ask(tap, { "x-claude-code-session-id": "s1" })).text()
  expect(tap.read("s1", 0)).toEqual({ events: [], next: 0 })
})

test("a turn Claude Code marks as the conversation's is kept, tools or not", async () => {
  answer = streaming(sse(reply))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  await (
    await ask(
      tap,
      { "x-claude-code-session-id": "s1", "x-claude-code-request-class": "main" },
      '{"stream":true}',
    )
  ).text()
  expect(tap.read("s1", 0).next).toBe(reply.length + 1)
})

test("a stream cut short ends as the turn's end, so its draft does not stand", async () => {
  answer = streaming(sse(reply.slice(0, 3)))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  await (await ask(tap, { "x-claude-code-session-id": "s1" })).text()
  expect(tap.read("s1", 0).events.at(-1)).toEqual({ type: "result" })
})

test("Anthropic out of reach answers overloaded, which Claude Code retries", async () => {
  const tap = new Tap("http://127.0.0.1:1")
  const response = await ask(tap, { "x-claude-code-session-id": "s1" })
  expect(response.status).toBe(529)
})

test("keeps what a main turn asked for: its model, effort and a 1M window", async () => {
  answer = streaming(sse(reply))
  const tap = new Tap(`http://127.0.0.1:${fake.port}`)
  const body =
    '{"stream":true,"model":"claude-opus-5-5","output_config":{"effort":"xhigh"},"tools":[{"name":"Bash"}]}'
  await (
    await ask(
      tap,
      {
        "x-claude-code-session-id": "s1",
        "anthropic-beta": "oauth-2025-04-20,context-1m-2025-08-07",
      },
      body,
    )
  ).text()
  expect(tap.read("s1", 0).meta).toEqual({
    model: "claude-opus-5-5",
    effort: "xhigh",
    window: 1_000_000,
  })
  // A side call says nothing of the session's settings.
  await (
    await ask(
      tap,
      { "x-claude-code-session-id": "s2", "x-claude-code-request-class": "title" },
      '{"model":"claude-haiku-4-5"}',
    )
  ).text()
  expect(tap.read("s2", 0).meta).toBeUndefined()
})
