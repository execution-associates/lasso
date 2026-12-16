import { expect, test } from "claude-code/testing"
import { routeModel, streamedReply, subagents, throughConnector } from "./subagents"

const local = "http://127.0.0.1:8390"
const model = "codex/gpt-6.3-astra"
const models = new Set([model])
const request = {
  url: "https://api.anthropic.com/v1/messages?beta=true",
  init: {
    body: JSON.stringify({ model, messages: [] }),
    headers: { authorization: "private" },
    auth: "private",
  },
}

test("new types appear next turn, unchanged ones are not registered twice, removed workers can finish", async () => {
  const workers = subagents()
  const registrations: unknown[] = []
  const agents = [{ name: "astra", model, effort: "medium", description: "Astra worker" }]
  const refresh = () =>
    workers.refresh(
      async (path) => ({
        status: 200,
        text: JSON.stringify(
          path === "/api/subagents"
            ? { subagents: agents }
            : { data: [{ id: model, context_window: 272000 }] },
        ),
      }),
      async (e) =>
        registrations.push([e.name, e.model, e.effort, e.autoCompactWindow, e.description]),
      (message) => {
        throw new Error(message)
      },
    )
  await refresh()
  await refresh()
  expect(registrations).toEqual([["astra", model, "medium", 272000, "Astra worker"]])
  agents.pop()
  await refresh()
  expect(workers.offered.has("astra")).toBe(false)
  expect(workers.models.has(model)).toBe(true)
})

test("messages and counts route without credentials; nested model names never redirect the parent", async () => {
  const sent: unknown[] = []
  const send = async (event: unknown) => {
    sent.push(event)
    return { value: { status: 200 } }
  }
  for (const path of ["/v1/messages?beta=true", "/v1/messages/count_tokens"]) {
    await routeModel(local, models, { ...request, url: `https://api.anthropic.com${path}` }, send)
    expect(sent.pop()).toEqual({
      url: `${local}/llm${path}`,
      init: {
        method: "POST",
        body: request.init.body,
        headers: { "content-type": "application/json", "x-lasso-can-hand-off": "1" },
      },
    })
  }
  const parent = {
    ...request,
    init: { body: JSON.stringify({ model: "claude", input: { model } }) },
  }
  await routeModel(local, models, parent, send)
  expect(sent).toEqual([parent])
})

test("only an explicit gateway handoff reuses the original connection", async () => {
  const sent: unknown[] = []
  await routeModel(local, models, request, async (event) => {
    sent.push(event)
    return { value: { status: 409, headers: { "x-lasso-fallback-to": "claude-opus-5-5" } } }
  })
  expect(sent[1]).toEqual({
    ...request,
    init: { ...request.init, body: JSON.stringify({ model: "claude-opus-5-5", messages: [] }) },
  })
  const failure = await routeModel(local, models, request, async () => {
    throw new Error("offline")
  })
  expect(failure.value.status).toBe(503)
})

test("a model goes to lasso llm first, and to lasso's own gateway only when that is down", async () => {
  const service = "http://127.0.0.1:8381"
  const asked: string[] = []
  let isDown = true
  const fallback = { url: local, down: async () => isDown }
  const answered = await routeModel(
    service,
    models,
    request,
    async (event) => {
      asked.push(event.url)
      if (event.url.startsWith(service)) throw new Error("connection refused")
      return { value: { status: 200 } }
    },
    fallback,
  )
  expect(answered.value.status).toBe(200)
  expect(asked).toEqual([
    `${service}/llm/v1/messages?beta=true`,
    `${local}/llm/v1/messages?beta=true`,
  ])

  // An answer, even a refusal, is the answer: the request is never sent twice.
  asked.length = 0
  const refused = await routeModel(
    service,
    models,
    request,
    async (event) => {
      asked.push(event.url)
      return { value: { status: 429 } }
    },
    fallback,
  )
  expect(refused.value.status).toBe(429)
  expect(asked).toEqual([`${service}/llm/v1/messages?beta=true`])

  // A reset from a gateway that is still up: the provider may have the request already.
  asked.length = 0
  isDown = false
  const reset = await routeModel(
    service,
    models,
    request,
    async (event) => {
      asked.push(event.url)
      throw new Error("connection reset")
    },
    fallback,
  )
  expect(reset.value.status).toBe(503)
  expect(asked).toEqual([`${service}/llm/v1/messages?beta=true`])
})

test("with no lasso on the machine, a request goes through the connector: only its path and body, asked after until answered", async () => {
  const calls: unknown[] = []
  const answers = [
    { id: "mg_1", done: false },
    { id: "mg_1", done: false },
    {
      id: "mg_1",
      done: true,
      status: 200,
      headers: { "content-type": "text/event-stream" },
      text: "event: message_stop\n\n",
    },
  ]
  const connector = throughConnector(async (tool, args) => {
    calls.push([tool, args])
    return answers.shift()
  })
  const direct: unknown[] = []
  const answered = await routeModel(connector.send, models, request, async (event) => {
    direct.push(event)
    return { value: { status: 200, ok: true, headers: {}, text: "" } }
  })
  expect(answered).toEqual({
    value: {
      status: 200,
      ok: true,
      headers: { "content-type": "text/event-stream" },
      text: "event: message_stop\n\n",
    },
  })
  // Nothing of the session's own request, its login least of all, went anywhere.
  expect(direct).toEqual([])
  expect(calls).toEqual([
    [
      "model_gateway",
      { path: "/v1/messages?beta=true", body: request.init.body, hand_off: true, wait_seconds: 20 },
    ],
    ["model_gateway", { id: "mg_1", wait_seconds: 20 }],
    ["model_gateway", { id: "mg_1", wait_seconds: 20 }],
  ])
  expect(JSON.stringify(calls)).not.toContain("private")
})

test("through the connector, a handoff still reuses the session's own connection, and a connector that fails is a 503", async () => {
  const sent: unknown[] = []
  const handed = throughConnector(async () => ({
    id: "mg_2",
    done: true,
    status: 409,
    headers: { "x-lasso-fallback-to": "claude-opus-5-5" },
    text: "",
  }))
  await routeModel(handed.send, models, request, async (event) => {
    sent.push(event)
    return { value: { status: 200, ok: true, headers: {}, text: "" } }
  })
  expect(sent).toEqual([
    {
      ...request,
      init: { ...request.init, body: JSON.stringify({ model: "claude-opus-5-5", messages: [] }) },
    },
  ])
  const down = throughConnector(async () => {
    throw new Error("lasso refused")
  })
  const failure = await routeModel(down.send, models, request, async () => {
    throw new Error("never asked")
  })
  expect(failure.value.status).toBe(503)
})

test("through the connector, the types and the catalog are read with its tools", async () => {
  const calls: unknown[] = []
  const connector = throughConnector(async (tool, args) => {
    calls.push([tool, args])
    return tool === "list_subagents"
      ? { subagents: [] }
      : { id: "mg_3", done: true, status: 200, headers: {}, text: '{"data":[]}' }
  })
  expect(await connector.get("/api/subagents")).toEqual({ status: 200, text: '{"subagents":[]}' })
  expect(await connector.get("/llm/v1/models")).toEqual({ status: 200, text: '{"data":[]}' })
  expect(calls).toEqual([
    ["list_subagents", {}],
    ["model_gateway", { path: "/v1/models", wait_seconds: 20 }],
  ])
})

const sse = (events: unknown[]) =>
  events.map((event: any) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("")
const REPLY = sse([
  { type: "message_start", message: { id: "msg_1", role: "assistant", content: [] } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Run" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ning." } },
  { type: "content_block_stop", index: 0 },
  {
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id: "call_1", name: "Bash", input: {} },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: '{"comm' },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: 'and":"echo hi"}' },
  },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" } },
  { type: "message_stop" },
])
const ASSISTANT = {
  role: "assistant",
  content: [
    { type: "text", text: "Running." },
    { type: "tool_use", id: "call_1", name: "Bash", input: { command: "echo hi" } },
  ],
}

test("a stream's reply is read back as the message the engine keeps; one that did not finish is none", () => {
  expect(streamedReply(REPLY)).toEqual({ id: "msg_1", message: ASSISTANT })
  expect(streamedReply(REPLY.replace('"type":"message_stop"', '"type":"ping"'))).toBe(null)
  expect(streamedReply(REPLY.replace('"echo hi\\"}', '"echo hi'))).toBe(null)
  expect(streamedReply('{"type":"error"}')).toBe(null)
  // Not streamed, the message is the body.
  expect(streamedReply(JSON.stringify({ type: "message", id: "msg_9", ...ASSISTANT }))).toEqual({
    id: "msg_9",
    message: ASSISTANT,
  })
})

test("through the connector a continued conversation leaves whole: the gateway keeps no threads and its refusal would end the subagent", async () => {
  const bodies: any[] = []
  const connector = throughConnector(async (_tool, args) => {
    bodies.push(JSON.parse(String(args.body)))
    return {
      id: "mg_4",
      done: true,
      status: 200,
      headers: {},
      text: REPLY.replace("msg_1", `msg_${bodies.length}`),
    }
  })
  const first = [{ role: "user", content: [{ type: "text", text: "say hi" }] }]
  const result = [
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "hi" }] },
  ]
  const more = [{ role: "user", content: [{ type: "text", text: "again" }] }]
  const SYSTEM = [
    { type: "text", text: "billing" },
    { type: "text", text: "Do the task." },
  ]
  const TOOLS = [{ name: "Bash" }]
  const ask = (messages: unknown[], thread: unknown, rest: object = {}) =>
    connector.send(
      "/v1/messages?beta=true",
      {},
      JSON.stringify({ model, thread, messages, ...rest }),
    )
  await ask(first, { type: "create" }, { system: SYSTEM, tools: TOOLS })
  // What the engine continues with: what is new, no tools, the system prompt's first block.
  const CONTINUED = { system: [SYSTEM[0]] }
  await ask(result, { type: "continue", previous_message_id: "msg_1" }, CONTINUED)
  await ask(more, { type: "continue", previous_message_id: "msg_2" }, CONTINUED)
  expect(bodies[1]).toEqual({
    model,
    thread: { type: "create" },
    messages: [...first, ASSISTANT, ...result],
    system: SYSTEM,
    tools: TOOLS,
  })
  expect(bodies[2]).toEqual({
    ...bodies[1],
    messages: [...first, ASSISTANT, ...result, ASSISTANT, ...more],
  })
  // A reply this session never saw: the request leaves as it came, and lasso refuses it.
  await ask(more, { type: "continue", previous_message_id: "msg_unknown" })
  expect(bodies[3]).toEqual({
    model,
    thread: { type: "continue", previous_message_id: "msg_unknown" },
    messages: more,
  })
})

test("a handoff after a continued conversation takes it whole, and a conversation keeps one entry", async () => {
  const threads = new Map()
  const answers: any[] = [
    { id: "mg_5", done: true, status: 200, headers: {}, text: REPLY },
    { id: "mg_6", done: true, status: 200, headers: {}, text: REPLY.replace("msg_1", "msg_2") },
    {
      id: "mg_7",
      done: true,
      status: 409,
      headers: { "x-lasso-fallback-to": "claude-opus-5-5" },
      text: "",
    },
  ]
  const connector = throughConnector(async () => answers.shift(), threads)
  const first = [{ role: "user", content: "hi" }]
  const more = [{ role: "user", content: "again" }]
  const event = (messages: unknown[], thread: unknown) => ({
    url: "https://api.anthropic.com/v1/messages",
    init: { body: JSON.stringify({ model, thread, messages }) },
  })
  const direct: any[] = []
  const next = async (sent: any) => {
    direct.push(JSON.parse(sent.init.body))
    return { value: { status: 200, ok: true, headers: {}, text: "" } }
  }
  await routeModel(connector.send, models, event(first, { type: "create" }), next)
  await routeModel(
    connector.send,
    models,
    event(more, { type: "continue", previous_message_id: "msg_1" }),
    next,
  )
  expect([...threads.keys()]).toEqual(["msg_2"])
  await routeModel(
    connector.send,
    models,
    event(more, { type: "continue", previous_message_id: "msg_2" }),
    next,
  )
  expect(direct).toEqual([
    {
      model: "claude-opus-5-5",
      thread: { type: "create" },
      messages: [...first, ASSISTANT, ...more, ASSISTANT, ...more],
    },
  ])
})
