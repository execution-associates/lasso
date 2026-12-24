import { afterAll, beforeEach, expect, test } from "bun:test"
import type { Json } from "../src/llm/anthropic.ts"
import { type ServeOptions, serveLlm } from "../src/llm/gateway.ts"
import { forgetKeys, saveProviders } from "../src/llm/providers.ts"
import { memoryStore } from "../src/store.ts"

// Not a real key: it only has to be recognisable wherever it must not appear.
const KEY = "sk-test-0f9e8d7c6b5a-provider-key"
process.env.LLM_TEST_KEY = KEY

interface Seen {
  path: string
  headers: Record<string, string>
  body: Json
}
const seen: Array<Seen> = []
let answer: (request: Request, body: Json) => Response | Promise<Response> = () =>
  new Response("unset", { status: 500 })

const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 30,
  async fetch(request) {
    const body = (await request.json()) as Json
    seen.push({
      path: new URL(request.url).pathname,
      headers: Object.fromEntries(request.headers),
      body,
    })
    return answer(request, body)
  },
})
afterAll(() => fake.stop(true))

const db = await memoryStore()
afterAll(() => db.close())
await saveProviders(db, [
  {
    name: "fake",
    baseUrl: `http://127.0.0.1:${fake.port}/v1`,
    api: "openai-chat",
    key: "env:LLM_TEST_KEY",
    headers: { "X-Title": "throne" },
    models: [
      { id: "chat-1", reasoning: true, reasoningEfforts: ["off", "low", "high", "max"] },
      { id: "vendor/chat-2", contextWindow: 1_048_576, maxOutputTokens: 262_144 },
    ],
  },
  {
    name: "claudish",
    baseUrl: `http://127.0.0.1:${fake.port}`,
    api: "anthropic",
    key: "env:LLM_TEST_KEY",
    models: [{ id: "claude-like" }],
  },
  {
    name: "nowhere",
    baseUrl: "http://127.0.0.1:1/v1",
    api: "openai-chat",
    key: "env:LLM_TEST_KEY",
    models: [{ id: "m" }],
  },
  {
    name: "keyless",
    baseUrl: `http://127.0.0.1:${fake.port}/v1`,
    api: "openai-chat",
    key: "env:LLM_TEST_KEY_THAT_IS_NOT_SET",
    models: [{ id: "m" }],
  },
])

const lines: Array<string> = []
const base: ServeOptions = { db, retryMs: 5, log: (line) => lines.push(line) }

beforeEach(() => {
  seen.length = 0
  lines.length = 0
  delete process.env.THRONE_LLM_LOG
  forgetKeys()
})

const post = (
  body: Json,
  options: ServeOptions = base,
  path = "/v1/messages",
  headers: Record<string, string> = {},
) =>
  serveLlm(
    new Request(`http://127.0.0.1/llm${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "sk-ant-the-callers-own",
        authorization: "Bearer the-callers-own-token",
        cookie: "session=the-callers-own",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "some-beta-2025",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    path,
    options,
  )

const ask = (more: Json = {}, model = "fake/chat-1"): Json => ({
  model,
  max_tokens: 100,
  messages: [{ role: "user", content: "hello" }],
  ...more,
})

const sse = (chunks: ReadonlyArray<unknown>, done = true): Response =>
  new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") +
      (done ? "data: [DONE]\n\n" : ""),
    { headers: { "content-type": "text/event-stream" } },
  )
const chunk = (delta: Json, finish: string | null = null, more: Json = {}) => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...more,
})
const usageChunk = (usage: Json) => ({ id: "chatcmpl-1", choices: [], usage })

interface Event {
  event: string
  data: Json
}
const events = async (response: Response): Promise<Array<Event>> =>
  (await response.text())
    .split("\n\n")
    .filter((frame) => frame !== "")
    .map((frame) => {
      const [first = "", second = ""] = frame.split("\n")
      return { event: first.replace("event: ", ""), data: JSON.parse(second.replace("data: ", "")) }
    })
const part = (event: Event | undefined, name: string): Json => (event?.data[name] ?? {}) as Json
const brief = (all: ReadonlyArray<Event>) =>
  all
    .filter((one) => one.event !== "ping")
    .map((one) => {
      const block = one.data.content_block as Json | undefined
      const change = one.data.delta as Json | undefined
      if (one.event === "content_block_start") return `start ${one.data.index} ${block?.type}`
      if (one.event === "content_block_delta") return `delta ${one.data.index} ${change?.type}`
      if (one.event === "content_block_stop") return `stop ${one.data.index}`
      return one.event
    })
const joined = (all: ReadonlyArray<Event>, index: number, field: string) =>
  all
    .filter((one) => one.event === "content_block_delta" && one.data.index === index)
    .map((one) => (one.data.delta as Json)[field] ?? "")
    .join("")

test("a plain message: throne's key goes out, the caller's credentials do not", async () => {
  answer = () =>
    Response.json({
      id: "chatcmpl-1",
      choices: [
        { index: 0, finish_reason: "stop", message: { role: "assistant", content: "Hi." } },
      ],
      usage: { prompt_tokens: 9, completion_tokens: 2 },
    })
  const response = await post(
    ask({ system: "Be brief.", thinking: { type: "enabled", budget_tokens: 2000 } }),
  )
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({
    type: "message",
    role: "assistant",
    model: "fake/chat-1",
    content: [{ type: "text", text: "Hi." }],
    stop_reason: "end_turn",
    usage: { input_tokens: 9, output_tokens: 2, cache_read_input_tokens: 0 },
  })
  expect(seen).toHaveLength(1)
  const sent = seen[0] as Seen
  expect(sent.path).toBe("/v1/chat/completions")
  expect(sent.headers.authorization).toBe(`Bearer ${KEY}`)
  expect(sent.headers["x-title"]).toBe("throne")
  expect(sent.headers["x-api-key"]).toBeUndefined()
  expect(sent.headers.cookie).toBeUndefined()
  expect(sent.headers["anthropic-beta"]).toBeUndefined()
  expect(JSON.stringify(sent)).not.toContain("the-callers-own")
  expect(sent.body).toEqual({
    model: "chat-1",
    max_tokens: 100,
    reasoning_effort: "low",
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "hello" },
    ],
  })
  // The model's own id may hold a slash; only the first one divides.
  await post(ask({}, "fake/vendor/chat-2"))
  expect(seen[1]?.body.model).toBe("vendor/chat-2")
  expect(seen[1]?.body.reasoning_effort).toBeUndefined()
})

test("streaming: text only", async () => {
  answer = () =>
    sse([
      chunk({ role: "assistant", content: "" }),
      chunk({ content: "Hel" }),
      chunk({ content: "lo." }),
      chunk({}, "stop"),
      usageChunk({
        prompt_tokens: 12,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: 8 },
      }),
    ])
  const response = await post(ask({ stream: true }))
  expect(response.headers.get("content-type")).toContain("text/event-stream")
  const all = await events(response)
  expect(brief(all)).toEqual([
    "message_start",
    "start 0 text",
    "delta 0 text_delta",
    "delta 0 text_delta",
    "stop 0",
    "message_delta",
    "message_stop",
  ])
  expect(all[0]?.data.message).toMatchObject({
    type: "message",
    role: "assistant",
    model: "fake/chat-1",
    content: [],
    stop_reason: null,
    usage: { input_tokens: 0, output_tokens: 0 },
  })
  expect(joined(all, 0, "text")).toBe("Hello.")
  // Usage arrives after the finish reason and still makes it, cache reads apart.
  expect(all.at(-2)?.data).toEqual({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: {
      input_tokens: 4,
      output_tokens: 3,
      cache_read_input_tokens: 8,
      cache_creation_input_tokens: 0,
    },
  })
  expect(seen[0]?.body.stream).toBe(true)
  expect(seen[0]?.body.stream_options).toEqual({ include_usage: true })
})

test("streaming: reasoning, then text", async () => {
  answer = () =>
    sse([
      chunk({ reasoning_content: "Let me " }),
      chunk({ reasoning_content: "think." }),
      chunk({ content: "Done." }),
      chunk({}, "stop"),
    ])
  const all = await events(await post(ask({ stream: true })))
  expect(brief(all)).toEqual([
    "message_start",
    "start 0 thinking",
    "delta 0 thinking_delta",
    "delta 0 thinking_delta",
    "delta 0 signature_delta",
    "stop 0",
    "start 1 text",
    "delta 1 text_delta",
    "stop 1",
    "message_delta",
    "message_stop",
  ])
  expect(all[1]?.data.content_block).toEqual({ type: "thinking", thinking: "", signature: "" })
  expect(joined(all, 0, "thinking")).toBe("Let me think.")
  expect(joined(all, 0, "signature")).toBe("lasso-llm:fake/chat-1")
})

const toolChunk = (index: number, more: Json) => chunk({ tool_calls: [{ index, ...more }] })

test("streaming: one tool call", async () => {
  answer = () =>
    sse([
      chunk({ content: "Checking." }),
      toolChunk(0, {
        id: "call_a",
        type: "function",
        function: { name: "weather", arguments: "" },
      }),
      toolChunk(0, { function: { arguments: '{"city":"Oslo"}' } }),
      chunk({}, "tool_calls"),
    ])
  const all = await events(await post(ask({ stream: true })))
  expect(brief(all)).toEqual([
    "message_start",
    "start 0 text",
    "delta 0 text_delta",
    "stop 0",
    "start 1 tool_use",
    "delta 1 input_json_delta",
    "stop 1",
    "message_delta",
    "message_stop",
  ])
  expect(all[4]?.data.content_block).toEqual({
    type: "tool_use",
    id: "call_a",
    name: "weather",
    input: {},
  })
  expect(part(all.at(-2), "delta").stop_reason).toBe("tool_use")
})

test("streaming: two parallel tool calls, each in its own block", async () => {
  answer = () =>
    sse([
      toolChunk(0, {
        id: "call_a",
        type: "function",
        function: { name: "weather", arguments: "" },
      }),
      toolChunk(0, { function: { arguments: '{"city":"Oslo"}' } }),
      toolChunk(1, { id: "call_b", type: "function", function: { name: "time", arguments: "" } }),
      toolChunk(1, { function: { arguments: '{"zone":' } }),
      toolChunk(1, { function: { arguments: '"CET"}' } }),
      chunk({}, "tool_calls"),
    ])
  const all = await events(await post(ask({ stream: true })))
  expect(brief(all)).toEqual([
    "message_start",
    "start 0 tool_use",
    "delta 0 input_json_delta",
    "stop 0",
    "start 1 tool_use",
    "delta 1 input_json_delta",
    "stop 1",
    "message_delta",
    "message_stop",
  ])
  expect(all[1]?.data.content_block).toMatchObject({ id: "call_a", name: "weather" })
  expect(all[4]?.data.content_block).toMatchObject({ id: "call_b", name: "time" })
  expect(JSON.parse(joined(all, 0, "partial_json"))).toEqual({ city: "Oslo" })
  expect(JSON.parse(joined(all, 1, "partial_json"))).toEqual({ zone: "CET" })
  expect(part(all.at(-2), "delta").stop_reason).toBe("tool_use")
})

test("streaming: a tool call whose arguments arrive in many fragments", async () => {
  const whole = JSON.stringify({
    command: "grep -rn 'needle' src",
    cwd: "/work",
    flags: ["a", "b"],
  })
  const pieces = whole.match(/.{1,3}/g) ?? []
  answer = () =>
    sse([
      toolChunk(0, { id: "call_a", type: "function", function: { name: "bash" } }),
      ...pieces.map((piece) => toolChunk(0, { function: { arguments: piece } })),
      chunk({}, "tool_calls"),
    ])
  const all = await events(await post(ask({ stream: true })))
  const deltas = all.filter((one) => one.event === "content_block_delta")
  expect(deltas).toHaveLength(pieces.length)
  expect(deltas.every((one) => (one.data.delta as Json).type === "input_json_delta")).toBe(true)
  expect(joined(all, 0, "partial_json")).toBe(whole)
})

test("streaming: an empty answer, and one that is cut off", async () => {
  answer = () => sse([])
  const empty = await events(await post(ask({ stream: true })))
  expect(brief(empty)).toEqual(["message_start", "message_delta", "message_stop"])
  expect(empty[1]?.data.delta).toEqual({ stop_reason: "end_turn", stop_sequence: null })

  // No finish reason and no [DONE]: the answer did not end, it stopped.
  answer = () => sse([chunk({ content: "Half a sen" })], false)
  const cut = await events(await post(ask({ stream: true })))
  expect(brief(cut)).toEqual(["message_start", "start 0 text", "delta 0 text_delta", "error"])
  expect(cut.at(-1)?.data).toMatchObject({ type: "error", error: { type: "overloaded_error" } })

  answer = () => new Response("", { headers: { "content-type": "text/event-stream" } })
  const nothing = await events(await post(ask({ stream: true })))
  expect(brief(nothing)).toEqual(["message_start", "error"])
})

test("streaming: a provider error after the stream began is an error event, and nothing is retried", async () => {
  answer = () =>
    sse(
      [
        chunk({ content: "So far" }),
        { error: { message: `upstream exploded near ${KEY}`, code: 502 } },
      ],
      false,
    )
  const all = await events(await post(ask({ stream: true })))
  expect(brief(all)).toEqual(["message_start", "start 0 text", "delta 0 text_delta", "error"])
  const error = all.at(-1)?.data.error as Json
  expect(error.type).toBe("overloaded_error")
  expect(String(error.message)).toContain("fake")
  expect(JSON.stringify(all)).not.toContain(KEY)
  expect(seen).toHaveLength(1)

  // A stream that breaks under the reader ends the same way.
  answer = () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(
            new TextEncoder().encode(`data: ${JSON.stringify(chunk({ content: "Then " }))}\n\n`),
          )
          await Bun.sleep(20)
          controller.error(new Error("socket hang up"))
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  const broken = await events(await post(ask({ stream: true })))
  expect(brief(broken).at(-1)).toBe("error")
  expect(seen).toHaveLength(2)

  answer = () =>
    sse([{ error: { message: "Rate limit reached", type: "rate_limit_exceeded" } }], false)
  const limited = await events(await post(ask({ stream: true })))
  expect(part(limited.at(-1), "error").type).toBe("rate_limit_error")
})

test("streaming: a ping while the provider is thinking", async () => {
  answer = () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          // Headers and a comment at once, then a long think.
          controller.enqueue(new TextEncoder().encode(": connected\n\n"))
          await Bun.sleep(150)
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify(chunk({ content: "ok" }, "stop"))}\n\ndata: [DONE]\n\n`,
            ),
          )
          controller.close()
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  const all = await events(await post(ask({ stream: true }), { ...base, pingMs: 25 }))
  expect(all.filter((one) => one.event === "ping").length).toBeGreaterThanOrEqual(2)
  expect(all.find((one) => one.event === "ping")?.data).toEqual({ type: "ping" })
  expect(brief(all).at(-1)).toBe("message_stop")
  expect(all[0]?.event).toBe("message_start")
})

test("a stream that goes silent is given up on", async () => {
  answer = () =>
    new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode(": hello\n\n"))
          await Bun.sleep(2000)
          controller.close()
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  const started = Date.now()
  const all = await events(await post(ask({ stream: true }), { ...base, pingMs: 25, idleMs: 80 }))
  expect(Date.now() - started).toBeLessThan(1500)
  expect(all.at(-1)?.data).toMatchObject({
    type: "error",
    error: { type: "overloaded_error", message: "fake stopped answering" },
  })
})

test("the error table", async () => {
  const table: Array<[number, unknown, Record<string, string>, number, string, RegExp]> = [
    [
      401,
      { error: { message: `Incorrect API key provided: ${KEY}` } },
      {},
      502,
      "authentication_error",
      /^fake refused throne's key for it$/,
    ],
    [403, "forbidden", {}, 502, "authentication_error", /fake/],
    [
      429,
      { error: { message: "slow down" } },
      { "retry-after": "17" },
      429,
      "rate_limit_error",
      /slow down/,
    ],
    [
      402,
      { error: { message: "insufficient balance" } },
      {},
      402,
      "billing_error",
      /insufficient balance/,
    ],
    [500, { error: { message: "boom" } }, {}, 529, "overloaded_error", /boom/],
    [503, "<html>bad gateway</html>", {}, 529, "overloaded_error", /fake could not answer \(503\)/],
    [408, "", {}, 529, "overloaded_error", /408/],
    [
      400,
      {
        error: {
          message:
            "This model's maximum context length is 131072 tokens. However, you requested 140000 tokens.",
        },
      },
      {},
      400,
      "invalid_request_error",
      /^prompt is too long: This model's maximum context/,
    ],
    [
      413,
      { message: "context_length_exceeded" },
      {},
      400,
      "invalid_request_error",
      /prompt is too long/,
    ],
    [
      400,
      { error: { message: "reasoning_effort must be one of off, low, high, max" } },
      {},
      400,
      "invalid_request_error",
      /^fake refused the request \(400\): reasoning_effort/,
    ],
    [422, { detail: "unprocessable" }, {}, 400, "invalid_request_error", /unprocessable/],
    [
      404,
      { error: { message: "model not found" } },
      {},
      404,
      "not_found_error",
      /fake has no such model/,
    ],
  ]
  for (const stream of [false, true]) {
    for (const [status, body, headers, wantStatus, wantType, wantMessage] of table) {
      answer = () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers })
      const response = await post(ask({ stream }))
      const text = await response.text()
      const error = (JSON.parse(text) as { type: string; error: Json }).error
      expect([status, response.status, error.type]).toEqual([status, wantStatus, wantType])
      expect(String(error.message)).toMatch(wantMessage)
      expect(text).not.toContain(KEY)
      expect(response.headers.get("retry-after")).toBe(headers["retry-after"] ?? null)
    }
  }
  // Each was asked once: an answer, even a bad one, is never retried.
  expect(seen).toHaveLength(table.length * 2)

  const unknownProvider = await post(ask({}, "missing/model"))
  expect(unknownProvider.status).toBe(404)
  expect(await unknownProvider.json()).toMatchObject({
    type: "error",
    error: {
      type: "not_found_error",
      message: "throne's model gateway has no model missing/model",
    },
  })
  expect((await post(ask({}, "fake/other"))).status).toBe(404)
  expect((await post(ask({}, "claude-fable-5-2"))).status).toBe(404)
  expect((await post({ model: "fake/chat-1" })).status).toBe(400)
  expect((await post(ask(), base, "/v1/complete")).status).toBe(404)
  expect(seen).toHaveLength(table.length * 2)

  // A key that cannot be read is throne's failure, and says nothing of where the key is.
  const keyless = await post(ask({}, "keyless/m"))
  expect(keyless.status).toBe(502)
  const said = await keyless.text()
  expect(JSON.parse(said)).toMatchObject({
    error: { type: "authentication_error", message: "throne could not read its key for keyless" },
  })
  expect(said).not.toContain("LLM_TEST_KEY")

  // A 200 that is not an answer.
  answer = () => new Response("<html>hello</html>")
  expect((await post(ask())).status).toBe(529)
  answer = () => Response.json({ error: { message: "rate limit", code: 429 } })
  expect((await post(ask())).status).toBe(429)
})

test("no answer at all: one retry before the first byte, then overloaded", async () => {
  let attempts = 0
  const counting: ServeOptions = {
    ...base,
    fetch: ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      attempts += 1
      return fetch(input, init)
    }) as typeof fetch,
  }
  const refused = await post(ask({}, "nowhere/m"), counting)
  expect(refused.status).toBe(529)
  expect(await refused.json()).toEqual({
    type: "error",
    error: { type: "overloaded_error", message: "nowhere could not be reached" },
  })
  expect(attempts).toBe(2)

  // The connection fails once and then works: the caller never knows.
  attempts = 0
  answer = () => sse([chunk({ content: "second time" }, "stop")])
  const flaky: ServeOptions = {
    ...base,
    fetch: ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      attempts += 1
      if (attempts === 1) return Promise.reject(new Error("ECONNRESET"))
      return fetch(input, init)
    }) as typeof fetch,
  }
  const all = await events(await post(ask({ stream: true }), flaky))
  expect(brief(all).at(-1)).toBe("message_stop")
  expect(attempts).toBe(2)
  expect(seen).toHaveLength(1)

  // After the first byte nothing is asked again, whatever came back.
  attempts = 0
  answer = () => sse([chunk({ content: "half" })], false)
  const cut = await events(await post(ask({ stream: true }), counting))
  expect(brief(cut).at(-1)).toBe("error")
  expect(attempts).toBe(1)
  attempts = 0
  answer = () => new Response("down", { status: 503 })
  expect((await post(ask(), counting)).status).toBe(529)
  expect(attempts).toBe(1)

  // A provider that never begins to answer.
  answer = async () => {
    await Bun.sleep(400)
    return new Response("late")
  }
  attempts = 0
  const slow = await post(ask(), { ...counting, answerMs: 40 })
  expect(slow.status).toBe(529)
  expect(((await slow.json()) as { error: Json }).error.message).toBe("fake did not answer in time")
  expect(attempts).toBe(1)
})

test("the key is in no response, no header and no log line", async () => {
  process.env.THRONE_LLM_LOG = "1"
  const check = async (response: Response) => {
    const text = await response.text()
    expect(text).not.toContain(KEY)
    expect(JSON.stringify(Object.fromEntries(response.headers))).not.toContain(KEY)
    return text
  }
  const echo = { "x-echo-authorization": `Bearer ${KEY}`, "set-cookie": `k=${KEY}` }
  answer = () =>
    Response.json(
      {
        choices: [{ finish_reason: "stop", message: { content: `your key is ${KEY}` } }],
        usage: {
          prompt_tokens: 5,
          completion_tokens: 6,
          prompt_tokens_details: { cached_tokens: 1 },
        },
      },
      { headers: echo },
    )
  expect(await check(await post(ask()))).toContain("your key is [key]")
  answer = () => {
    const response = sse([chunk({ content: `key ${KEY}` }, "stop")])
    response.headers.set("x-echo-authorization", `Bearer ${KEY}`)
    return response
  }
  expect(await check(await post(ask({ stream: true })))).toContain("key [key]")
  answer = () =>
    Response.json({ error: { message: `bad key ${KEY}` } }, { status: 400, headers: echo })
  expect(await check(await post(ask()))).toContain("bad key [key]")
  answer = () =>
    Response.json(
      { type: "error", error: { type: "invalid_request_error", message: `no ${KEY}` } },
      { status: 400, headers: echo },
    )
  expect(await check(await post(ask({}, "claudish/claude-like")))).toContain("no [key]")
  await check(await post(ask({}, "nowhere/m")))
  await check(await serveLlm(new Request("http://127.0.0.1/llm/v1/models"), "/v1/models", base))

  expect(lines).toHaveLength(5)
  expect(lines[0]).toMatch(
    /^llm provider=fake model=chat-1 status=200 ms=\d+ stream=0 in=4 out=6 cached=1$/,
  )
  expect(lines[1]).toMatch(
    /^llm provider=fake model=chat-1 status=200 ms=\d+ stream=1 in=\d+ out=\d+ cached=0$/,
  )
  expect(lines[2]).toMatch(/status=400 ms=\d+ stream=0 in=- out=- cached=-$/)
  expect(lines[4]).toMatch(/^llm provider=nowhere model=m status=529 /)
  // One line a request: provider, model, status, time and counts. Nothing of a body or a header.
  for (const line of lines) {
    expect(line).not.toContain(KEY)
    expect(line).not.toContain("hello")
    expect(line).not.toContain("the-callers-own")
  }
  // Off unless asked for.
  delete process.env.THRONE_LLM_LOG
  lines.length = 0
  answer = () => sse([chunk({ content: "quiet" }, "stop")])
  await (await post(ask({ stream: true }))).text()
  expect(lines).toEqual([])
})

test("a key is read once and kept, and read again after the provider refuses it", async () => {
  let reads = 0
  const options: ServeOptions = {
    ...base,
    resolve: async (ref) => {
      reads += 1
      expect(ref).toBe("env:LLM_TEST_KEY")
      return `${KEY}\n`
    },
  }
  answer = () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] })
  await post(ask(), options)
  await post(ask(), options)
  expect(reads).toBe(1)
  expect(seen[1]?.headers.authorization).toBe(`Bearer ${KEY}`)
  answer = () => new Response("no", { status: 401 })
  expect((await post(ask(), options)).status).toBe(502)
  answer = () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] })
  await post(ask(), options)
  expect(reads).toBe(2)
})

test("an Anthropic-format provider: key swapped, model renamed, the answer passed through", async () => {
  const frames =
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":3,"output_tokens":0}}}\n\n' +
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":4}}\n\n' +
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  answer = () =>
    new Response(frames, {
      headers: { "content-type": "text/event-stream", "request-id": "req_1", "x-secret": "leak" },
    })
  process.env.THRONE_LLM_LOG = "1"
  const response = await post(
    ask(
      {
        stream: true,
        messages: [
          { role: "user", content: "hello" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "not claude's", signature: "lasso-llm:fake/chat-1" },
              { type: "text", text: "hi" },
            ],
          },
          { role: "user", content: "again" },
        ],
      },
      "claudish/claude-like",
    ),
  )
  expect(response.status).toBe(200)
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  expect(response.headers.get("request-id")).toBe("req_1")
  expect(response.headers.get("x-secret")).toBeNull()
  expect(await response.text()).toBe(frames)
  const sent = seen[0] as Seen
  expect(sent.path).toBe("/v1/messages")
  expect(sent.headers["x-api-key"]).toBe(KEY)
  expect(sent.headers.authorization).toBeUndefined()
  expect(sent.headers.cookie).toBeUndefined()
  expect(sent.headers["anthropic-version"]).toBe("2023-06-01")
  expect(sent.headers["anthropic-beta"]).toBe("some-beta-2025")
  expect(sent.body.model).toBe("claude-like")
  expect(JSON.stringify(sent.body)).not.toContain("lasso-llm:")
  expect(JSON.stringify(sent)).not.toContain("the-callers-own")
  await Bun.sleep(10)
  expect(lines[0]).toMatch(
    /^llm provider=claudish model=claude-like status=200 ms=\d+ stream=1 in=3 out=4 cached=0$/,
  )

  // Its errors are already Anthropic's; a refused key is still throne's own failure.
  answer = () =>
    Response.json(
      { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
      { status: 529, headers: { "retry-after": "3" } },
    )
  const busy = await post(ask({}, "claudish/claude-like"))
  expect(busy.status).toBe(529)
  expect(busy.headers.get("retry-after")).toBe("3")
  expect(await busy.json()).toMatchObject({ error: { type: "overloaded_error" } })
  answer = () =>
    Response.json(
      { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } },
      { status: 401 },
    )
  const denied = await post(ask({}, "claudish/claude-like"))
  expect(denied.status).toBe(502)
  expect(await denied.json()).toMatchObject({
    error: { type: "authentication_error", message: "claudish refused throne's key for it" },
  })
})

test("an Anthropic-format provider gets auto mode's server-side check and its results back untouched", async () => {
  // What Claude Code sends to have the server check its actions, and what
  // comes back: the beta name and the safeguards field go out as they came,
  // safeguard_results and tool-use ids return as they came, streamed or whole.
  const beta = "dangerous-tool-use-2026-09-03,some-beta-2025"
  const safeguards = { auto_mode: { rules: ["a", "b"], context: [{ role: "user" }] } }
  const frames =
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":3,"output_tokens":0}}}\n\n' +
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_01Upstream","name":"Bash","input":{}}}\n\n' +
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n' +
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"safeguard_results":[{"tool_use_id":"toolu_01Upstream","verdict":"allow"}],"usage":{"output_tokens":4}}\n\n' +
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  for (const logged of ["1", "0"]) {
    process.env.THRONE_LLM_LOG = logged
    seen.length = 0
    answer = () => new Response(frames, { headers: { "content-type": "text/event-stream" } })
    const streamed = await post(
      ask({ stream: true, safeguards }, "claudish/claude-like"),
      base,
      "/v1/messages",
      { "anthropic-beta": beta },
    )
    expect(await streamed.text()).toBe(frames)
    const sent = seen[0] as Seen
    expect(sent.headers["anthropic-beta"]).toBe(beta)
    expect(sent.body.safeguards).toEqual(safeguards)
  }
  const whole = {
    id: "msg_2",
    type: "message",
    role: "assistant",
    content: [{ type: "tool_use", id: "toolu_01Whole", name: "Bash", input: { command: "ls" } }],
    stop_reason: "tool_use",
    safeguard_results: [{ tool_use_id: "toolu_01Whole", verdict: "allow" }],
    usage: { input_tokens: 1, output_tokens: 1 },
  }
  answer = () => Response.json(whole)
  const plain = await post(ask({ safeguards }, "claudish/claude-like"), base, "/v1/messages", {
    "anthropic-beta": beta,
  })
  expect(await plain.json()).toEqual(whole)
})

test("who may call, counting tokens, and the model list", async () => {
  const browser = await post(ask(), base, "/v1/messages", { origin: "http://127.0.0.1:8390" })
  expect(browser.status).toBe(403)
  expect(await browser.json()).toMatchObject({ type: "error", error: { type: "permission_error" } })
  const listing = await serveLlm(
    new Request("http://127.0.0.1/llm/v1/models", { headers: { origin: "https://example.com" } }),
    "/v1/models",
    base,
  )
  expect(listing.status).toBe(403)
  expect(seen).toHaveLength(0)

  const body = ask({ system: "x".repeat(700) })
  const counted = await post(body, base, "/v1/messages/count_tokens")
  expect(counted.status).toBe(200)
  expect(counted.headers.get("x-throne-token-count")).toBe("estimate")
  const expected = Math.ceil(
    JSON.stringify({ system: body.system, messages: body.messages, tools: body.tools }).length /
      3.5,
  )
  expect(await counted.json()).toEqual({ input_tokens: expected })
  // An inline image counts as an image, not as its base64.
  const picture = await post(
    ask({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "A".repeat(70_000) },
            },
          ],
        },
      ],
    }),
    base,
    "/v1/messages/count_tokens",
  )
  const tokens = ((await picture.json()) as { input_tokens: number }).input_tokens
  expect(tokens).toBeGreaterThan(1500)
  expect(tokens).toBeLessThan(1600)
  expect((await post(ask({}, "missing/m"), base, "/v1/messages/count_tokens")).status).toBe(404)
  expect(seen).toHaveLength(0)

  const models = await serveLlm(
    new Request("http://127.0.0.1/llm/v1/models?limit=100"),
    "/v1/models",
    base,
  )
  const list = (await models.json()) as {
    data: Array<Json>
    has_more: boolean
    first_id: string
    last_id: string
  }
  expect(list.data.map((one) => one.id)).toEqual([
    "fake/chat-1",
    "fake/vendor/chat-2",
    "claudish/claude-like",
    "nowhere/m",
    "keyless/m",
  ])
  expect(list.data[0]).toEqual({
    type: "model",
    id: "fake/chat-1",
    display_name: "fake/chat-1",
    created_at: "1970-01-01T00:00:00Z",
  })
  expect([list.has_more, list.first_id, list.last_id]).toEqual([false, "fake/chat-1", "keyless/m"])
  expect(JSON.stringify(list)).not.toContain("LLM_TEST_KEY")
  const one = await serveLlm(
    new Request("http://127.0.0.1/llm/v1/models/fake/vendor/chat-2"),
    "/v1/models/fake/vendor/chat-2",
    base,
  )
  // The limits throne knows ride beside Anthropic's shape, for the mod.
  expect(await one.json()).toEqual({
    type: "model",
    id: "fake/vendor/chat-2",
    display_name: "fake/vendor/chat-2",
    created_at: "1970-01-01T00:00:00Z",
    context_window: 1_048_576,
    max_output_tokens: 262_144,
  })
  expect(list.data[1]).toMatchObject({ context_window: 1_048_576, max_output_tokens: 262_144 })
  const wrongMethod = await serveLlm(
    new Request("http://127.0.0.1/llm/v1/messages"),
    "/v1/messages",
    base,
  )
  expect(wrongMethod.status).toBe(405)
})

// What Claude Code 2.1 sends for the step after a tool call, as captured from a
// real session: first the whole conversation, then (Message Threads) only what
// is new, expecting the server to hold the rest.
const system = [
  { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.332; cc_entrypoint=cli" },
  { type: "text", text: "You are Claude Code." },
  {
    type: "text",
    text: "Follow the output style.",
    cache_control: { type: "ephemeral", ttl: "1h" },
  },
]
const question = {
  role: "user",
  content: [
    { type: "text", text: "<system-reminder>\nInstructions.\n</system-reminder>" },
    { type: "text", text: "Create proof.txt, then read it back with cat." },
  ],
}
const environment = { role: "system", content: "# Environment\nYou are in /work." }
const wrote = {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "Write, then cat.", signature: "lasso-llm:fake/chat-1" },
    { type: "tool_use", id: "call_w", name: "Write", input: { file_path: "proof.txt" } },
  ],
}
const result = {
  role: "user",
  content: [{ type: "tool_result", tool_use_id: "call_w", content: "File created." }],
}
const style = {
  role: "system",
  content: [
    { type: "text", text: "The output style is active.", cache_control: { type: "ephemeral" } },
  ],
}
const tools = [{ name: "Write", input_schema: { type: "object" } }]

test("the step after a tool call reaches the provider as the whole conversation", async () => {
  answer = () => sse([chunk({ content: "ok" }, "stop")])
  const response = await post(
    ask({
      stream: true,
      system,
      tools,
      thread: { type: "create" },
      thinking: { type: "adaptive" },
      messages: [question, environment, wrote, result, style],
    }),
  )
  expect(response.status).toBe(200)
  await response.text()
  expect(seen[0]?.body.thread).toBeUndefined()
  expect(seen[0]?.body.messages).toEqual([
    { role: "system", content: "You are Claude Code.\n\nFollow the output style." },
    {
      role: "user",
      content:
        "<system-reminder>\nInstructions.\n</system-reminder>\nCreate proof.txt, then read it back with cat.",
    },
    {
      role: "user",
      content: "<system-reminder>\n# Environment\nYou are in /work.\n</system-reminder>",
    },
    {
      role: "assistant",
      content: null,
      reasoning_content: "Write, then cat.",
      tool_calls: [
        {
          id: "call_w",
          type: "function",
          function: { name: "Write", arguments: '{"file_path":"proof.txt"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_w", content: "File created." },
    { role: "user", content: "<system-reminder>\nThe output style is active.\n</system-reminder>" },
  ])
  // System text before any turn is part of the system prompt.
  await (await post(ask({ system, messages: [environment, question] }))).text()
  expect(((seen[1]?.body.messages ?? []) as Array<Json>)[0]).toEqual({
    role: "system",
    content: "You are Claude Code.\n\nFollow the output style.\n\n# Environment\nYou are in /work.",
  })
})

test("a thread continuation is refused so the client sends the conversation whole", async () => {
  // Only what is new: answered as it stands, the model would see a tool result and no question.
  const continued = ask({
    stream: true,
    system: [system[0], { type: "text", text: "A line the mod adds." }],
    thread: { type: "continue", previous_message_id: "msg_95cb4a2a84d941d2a44072082998f331" },
    messages: [result, style],
  })
  for (const model of ["fake/chat-1", "claudish/claude-like"]) {
    const response = await post({ ...continued, model })
    // The shape Claude Code reads as "no threads here": it resends the turn whole
    // and stays whole on this model for the session.
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      type: "error",
      error: {
        type: "invalid_request_error",
        details: { error_code: "thread_unsupported_request" },
      },
    })
  }
  expect((await post(continued, base, "/v1/messages/count_tokens")).status).toBe(400)
  // The same half-conversation without the thread field is no better.
  const orphan = await post(ask({ messages: [result, style] }))
  expect(orphan.status).toBe(400)
  expect(await orphan.json()).toMatchObject({
    error: {
      type: "invalid_request_error",
      message:
        "messages: the tool_result for call_w has no tool_use before it; send the whole conversation",
    },
  })
  expect(seen).toHaveLength(0)

  // An Anthropic-format provider is not sent the thread field either.
  answer = () => Response.json({ type: "message", content: [], usage: {} })
  await post(ask({ thread: { type: "create" } }, "claudish/claude-like"))
  expect(seen).toHaveLength(1)
  expect(seen[0]?.body.thread).toBeUndefined()
  expect(seen[0]?.body.model).toBe("claude-like")
})

test("a capture, when asked for, holds both bodies and never the key", async () => {
  const { mkdtemp, readdir, readFile, rm, stat } = await import("node:fs/promises")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = await mkdtemp(join(tmpdir(), "llm-capture-"))
  try {
    answer = () =>
      Response.json({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] })
    await post(ask())
    expect(await readdir(dir)).toEqual([])
    process.env.THRONE_LLM_CAPTURE = join(dir, "kept")
    await post(ask({ system: `do not store ${KEY}` }))
    const files = (await readdir(join(dir, "kept"))).toSorted()
    expect(files.map((file) => file.replace(/^.*\d{4}\./, ""))).toEqual([
      "received.json",
      "sent.json",
    ])
    for (const file of files) {
      const path = join(dir, "kept", file)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      const text = await readFile(path, "utf8")
      expect(text).not.toContain(KEY)
      expect(text).not.toContain("the-callers-own")
      expect(JSON.parse(text).model).toBe(file.endsWith("sent.json") ? "chat-1" : "fake/chat-1")
    }
    expect((await stat(join(dir, "kept"))).mode & 0o777).toBe(0o700)
  } finally {
    delete process.env.THRONE_LLM_CAPTURE
    await rm(dir, { recursive: true, force: true })
  }
})
