import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { codexProvider, codexToken, forgetCodex } from "../src/llm/codex.ts"
import { gatewayProviders, serveLlm } from "../src/llm/gateway.ts"
import { saveProviders } from "../src/llm/providers.ts"
import { memoryStore } from "../src/store.ts"
import {
  codexToolName,
  reasoningFrom,
  reasoningSignature,
  toResponsesRequest,
} from "../src/llm/responses.ts"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  forgetCodex()
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const jwt = (expSeconds: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url")}.s`
const nowS = () => Math.floor(Date.now() / 1000)

const models = {
  client_version: "0.172.0",
  models: [
    {
      slug: "gpt-6-sol",
      visibility: "list",
      priority: 7,
      context_window: 272000,
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "ultra" }],
      model_messages: { instructions_template: "You are Codex, sol." },
    },
    {
      slug: "gpt-6.2-astra",
      visibility: "list",
      priority: 2,
      context_window: 272000,
      max_context_window: 872000,
      model_messages: { instructions_template: "You are Codex, astra." },
    },
    { slug: "secret-model", visibility: "hide", priority: 1 },
  ],
}

async function home(login: unknown, withModels = true) {
  const dir = await mkdtemp(join(tmpdir(), "throne-codex-"))
  if (login !== undefined) {
    await writeFile(join(dir, "auth.json"), JSON.stringify(login), { mode: 0o600 })
  }
  if (withModels) await writeFile(join(dir, "models_cache.json"), JSON.stringify(models))
  return dir
}

const chatgpt = (access: string, refresh = "R1") => ({
  OPENAI_API_KEY: null,
  auth_mode: "chatgpt",
  last_refresh: "2026-11-24T22:51:43Z",
  tokens: { access_token: access, refresh_token: refresh, account_id: "acct-1", id_token: "i" },
})

test("the codex provider is there only for a ChatGPT login, its listed models in Codex's order", async () => {
  const live = await home(chatgpt(jwt(nowS() + 3600)))
  const provider = await codexProvider({ home: live })
  expect(provider?.name).toBe("codex")
  expect(provider?.detected).toBe(true)
  expect(provider?.models.map((one) => one.id)).toEqual(["gpt-6.2-astra", "gpt-6-sol"])
  expect(provider?.models.map((one) => one.contextWindow)).toEqual([872000, 272000])
  expect(provider?.models[1]?.reasoningEfforts).toEqual(["low", "high", "max"])
  expect(JSON.stringify(provider)).not.toContain("R1")
  forgetCodex()
  expect(
    await codexProvider({ home: await home({ auth_mode: "apikey", OPENAI_API_KEY: "sk" }) }),
  ).toBeUndefined()
  forgetCodex()
  expect(await codexProvider({ home: await home(undefined) })).toBeUndefined()
})

test("a saved provider never takes the name, and the detected one is dropped from a save", async () => {
  const db = await fresh()
  const live = await home(chatgpt(jwt(nowS() + 3600)))
  const all = await gatewayProviders(db, { codex: { home: live } })
  expect(all.map((one) => one.name)).toEqual(["codex"])
  // The list as read, sent back whole, saves nothing of codex.
  expect(await saveProviders(db, all)).toEqual([])
  await expect(
    saveProviders(db, [
      { name: "codex", baseUrl: "https://x.test/v1", api: "openai-chat", key: "env:K", models: [] },
    ]),
  ).rejects.toThrow(/Codex login/)
})

test("the token is used as Codex left it until it expires; then one refresh, the file kept whole", async () => {
  const dir = await home(chatgpt(jwt(nowS() + 3600)))
  let refreshes = 0
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe("https://auth.test/oauth/token")
    refreshes += 1
    const sent = JSON.parse(String(init?.body))
    expect(sent).toMatchObject({ grant_type: "refresh_token", refresh_token: "R1" })
    await Bun.sleep(20)
    return Response.json({ access_token: jwt(nowS() + 7200), refresh_token: "R2", id_token: "i2" })
  }) as typeof fetch
  const options = { home: dir, fetch: fake, tokenUrl: "https://auth.test/oauth/token" }
  expect((await codexToken(options)).account).toBe("acct-1")
  expect(refreshes).toBe(0)

  // Expired: two at once refresh once, the second reading what the first wrote.
  await writeFile(join(dir, "auth.json"), JSON.stringify(chatgpt(jwt(nowS() - 10))), {
    mode: 0o600,
  })
  const [a, b] = await Promise.all([codexToken(options), codexToken(options)])
  expect(refreshes).toBe(1)
  expect(a.token).toBe(b.token)
  const saved = JSON.parse(await readFile(join(dir, "auth.json"), "utf8"))
  expect(saved.auth_mode).toBe("chatgpt")
  expect(saved.OPENAI_API_KEY).toBeNull()
  expect(saved.tokens).toMatchObject({ refresh_token: "R2", account_id: "acct-1", id_token: "i2" })
  expect(saved.last_refresh).not.toBe("2026-11-24T22:51:43Z")
  expect((await stat(join(dir, "auth.json"))).mode & 0o777).toBe(0o600)
})

test("a refused refresh says to sign in again and leaves the file as it was", async () => {
  const dir = await home(chatgpt(jwt(nowS() - 10)))
  const before = await readFile(join(dir, "auth.json"), "utf8")
  const fake = (async () =>
    Response.json({ error: "refresh_token_reused" }, { status: 401 })) as unknown as typeof fetch
  await expect(
    codexToken({ home: dir, fetch: fake, tokenUrl: "https://a.test/t" }),
  ).rejects.toThrow(/sign in to Codex again/)
  expect(await readFile(join(dir, "auth.json"), "utf8")).toBe(before)
})

test("a conversation goes as Codex sends it: instructions, the system as developer, items, tools", () => {
  const model = { id: "gpt-6-sol", reasoning: true, reasoningEfforts: ["low", "high", "max"] }
  const signature = reasoningSignature("gpt-6-sol", "ENC")
  const { body, cacheKey, names } = toResponsesRequest(
    {
      model: "codex/gpt-6-sol",
      max_tokens: 4000,
      temperature: 0.5,
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc" },
        { type: "text", text: "Be terse." },
      ],
      thinking: { type: "enabled", budget_tokens: 20000 },
      tools: [{ name: "mcp__throne chat__reply", input_schema: { type: "object" } }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Look" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hmm", signature },
            { type: "thinking", thinking: "not mine", signature: "throne-llm:other/x" },
            { type: "text", text: "Calling" },
            { type: "tool_use", id: "call_1", name: "mcp__throne chat__reply", input: { a: 1 } },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "call_1", content: "done" }],
        },
      ],
    },
    model,
    "You are Codex, sol.",
  )
  expect(body.instructions).toBe("You are Codex, sol.")
  expect(body).not.toHaveProperty("max_output_tokens")
  expect(body).not.toHaveProperty("temperature")
  expect(body).toMatchObject({ store: false, stream: true, tool_choice: "auto" })
  expect(body.reasoning).toEqual({ effort: "high", summary: "auto" })
  const safe = codexToolName("mcp__throne chat__reply")
  expect(safe).toMatch(/^mcp__throne_chat__reply_[0-9a-f]{8}$/)
  expect(names.get(safe)).toBe("mcp__throne chat__reply")
  expect(body.tools).toEqual([
    { type: "function", name: safe, parameters: { type: "object" }, strict: false },
  ])
  expect(body.input).toEqual([
    { type: "message", role: "developer", content: [{ type: "input_text", text: "Be terse." }] },
    {
      type: "message",
      role: "user",
      content: [
        { type: "input_text", text: "Look" },
        { type: "input_image", image_url: "data:image/png;base64,AAA" },
      ],
    },
    {
      type: "reasoning",
      summary: [{ type: "summary_text", text: "hmm" }],
      encrypted_content: "ENC",
    },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Calling" }] },
    { type: "function_call", call_id: "call_1", name: safe, arguments: '{"a":1}' },
    { type: "function_call_output", call_id: "call_1", output: "done" },
  ])
  expect(cacheKey).toMatch(/^[0-9a-f]{64}$/)
  expect(body.prompt_cache_key).toBe(cacheKey)
  // Reasoning goes back only to the model that wrote it.
  expect(reasoningFrom(signature, "gpt-6-luna")).toBeUndefined()
})

test("GPT-6.2 and later get Codex's instructions first in the input", () => {
  const { body } = toResponsesRequest(
    { model: "codex/gpt-6.2-astra", messages: [{ role: "user", content: "hi" }] },
    { id: "gpt-6.2-astra" },
    "You are Codex, astra.",
  )
  expect(body).not.toHaveProperty("instructions")
  expect((body.input as Array<Record<string, unknown>>)[0]).toEqual({
    type: "message",
    role: "developer",
    content: [{ type: "input_text", text: "You are Codex, astra." }],
  })
})

const sse = (events: ReadonlyArray<Record<string, unknown>>) =>
  new Response(
    events.map((one) => `event: ${String(one.type)}\ndata: ${JSON.stringify(one)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  )

const answer = [
  { type: "response.created", response: {} },
  { type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1" } },
  { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "Thinking it over" },
  {
    type: "response.output_item.done",
    output_index: 0,
    item: { type: "reasoning", id: "rs_1", encrypted_content: "ENC-1", summary: [] },
  },
  { type: "response.output_item.added", output_index: 1, item: { type: "message", id: "m1" } },
  { type: "response.output_text.delta", output_index: 1, delta: "Let me " },
  { type: "response.output_text.delta", output_index: 1, delta: "check." },
  { type: "response.output_item.done", output_index: 1, item: { type: "message", id: "m1" } },
  {
    type: "response.output_item.added",
    output_index: 2,
    item: { type: "function_call", id: "fc_1", call_id: "call_9", name: "Read" },
  },
  { type: "response.function_call_arguments.delta", output_index: 2, delta: '{"file":' },
  { type: "response.function_call_arguments.delta", output_index: 2, delta: '"a.txt"}' },
  {
    type: "response.output_item.done",
    output_index: 2,
    item: { type: "function_call", call_id: "call_9", name: "Read", arguments: '{"file":"a.txt"}' },
  },
  {
    type: "response.completed",
    response: {
      usage: {
        input_tokens: 1000,
        output_tokens: 50,
        input_tokens_details: { cached_tokens: 800 },
      },
    },
  },
]

async function gateway(respond: (url: string, init: RequestInit) => Response, access: string) {
  const dir = await home(chatgpt(access))
  const db = await fresh()
  const sent: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body ?? "{}")),
    })
    return respond(String(url), init ?? {})
  }) as typeof fetch
  const lines: Array<string> = []
  const options = {
    db,
    codex: { home: dir, base: "https://codex.test/backend-api/codex", fetch: fake },
    log: (line: string) => lines.push(line),
  }
  return { options, sent, lines }
}

const ask = (stream: boolean) =>
  new Request("http://127.0.0.1/llm/v1/messages", {
    method: "POST",
    body: JSON.stringify({
      model: "codex/gpt-6-sol",
      stream,
      max_tokens: 100,
      tools: [{ name: "Read", input_schema: { type: "object" } }],
      messages: [{ role: "user", content: "read a.txt" }],
    }),
  })

test("a streamed answer comes back as Anthropic's events: thinking with its reasoning kept, text, a tool call", async () => {
  const access = jwt(nowS() + 3600)
  const { options, sent, lines } = await gateway(() => sse(answer), access)
  process.env.THRONE_LLM_LOG = "1"
  const response = await serveLlm(ask(true), "/v1/messages", options)
  const text = await response.text()
  delete process.env.THRONE_LLM_LOG
  expect(response.status).toBe(200)
  const events = text
    .split("\n\n")
    .filter((one) => one.startsWith("event:"))
    .map((one) => JSON.parse(one.slice(one.indexOf("data: ") + 6)))
  const types = events.map((one) => (one.delta?.type ? `${one.type}:${one.delta.type}` : one.type))
  expect(types).toEqual([
    "message_start",
    "content_block_start",
    "content_block_delta:thinking_delta",
    "content_block_delta:signature_delta",
    "content_block_stop",
    "content_block_start",
    "content_block_delta:text_delta",
    "content_block_delta:text_delta",
    "content_block_stop",
    "content_block_start",
    "content_block_delta:input_json_delta",
    "content_block_delta:input_json_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ])
  expect(reasoningFrom(events[3].delta.signature, "gpt-6-sol")).toBe("ENC-1")
  expect(events[9].content_block).toEqual({
    type: "tool_use",
    id: "call_9",
    name: "Read",
    input: {},
  })
  expect(events[13].delta.stop_reason).toBe("tool_use")
  expect(events[13].usage).toMatchObject({
    input_tokens: 200,
    output_tokens: 50,
    cache_read_input_tokens: 800,
  })

  const request = sent[0]
  expect(request?.url).toBe("https://codex.test/backend-api/codex/responses")
  expect(request?.headers.get("authorization")).toBe(`Bearer ${access}`)
  expect(request?.headers.get("chatgpt-account-id")).toBe("acct-1")
  expect(request?.headers.get("originator")).toBe("codex_cli_rs")
  expect(request?.headers.get("user-agent")).toMatch(/^codex_cli_rs\/0\.172\.0 \(/)
  expect(request?.headers.get("session-id")).toBe(String(request?.body.prompt_cache_key))
  expect(request?.body.instructions).toBe("You are Codex, sol.")
  // The token is in no answer and no log line.
  expect(text).not.toContain(access)
  expect(lines.join("\n")).not.toContain(access)
  expect(lines[0]).toMatch(/provider=codex model=gpt-6-sol status=200/)
})

test("a whole answer is the stream gathered into one message", async () => {
  const { options } = await gateway(() => sse(answer), jwt(nowS() + 3600))
  const response = await serveLlm(ask(false), "/v1/messages", options)
  const message = await response.json()
  expect(message.model).toBe("codex/gpt-6-sol")
  expect(message.stop_reason).toBe("tool_use")
  expect(message.content.map((one: { type: string }) => one.type)).toEqual([
    "thinking",
    "text",
    "tool_use",
  ])
  expect(message.content[1].text).toBe("Let me check.")
  expect(message.content[2].input).toEqual({ file: "a.txt" })
})

test("a used-up allowance is a rate limit naming the Codex allowance and when it comes back", async () => {
  const access = jwt(nowS() + 3600)
  const { options } = await gateway(
    () =>
      Response.json(
        {
          error: {
            type: "usage_limit_reached",
            message: `limit for token ${access}`,
            resets_in_seconds: 5400,
          },
        },
        { status: 429 },
      ),
    access,
  )
  const response = await serveLlm(ask(true), "/v1/messages", options)
  expect(response.status).toBe(429)
  expect(response.headers.get("retry-after")).toBe("5400")
  const body = await response.json()
  expect(body.error.type).toBe("rate_limit_error")
  expect(body.error.message).toBe(
    "the ChatGPT plan's Codex allowance is used up; it comes back in 1h 30m",
  )
  expect(JSON.stringify(body)).not.toContain(access)
})

test("a stream cut short before response.completed is an error, not an end of turn", async () => {
  const { options } = await gateway(() => sse(answer.slice(0, 7)), jwt(nowS() + 3600))
  const text = await (await serveLlm(ask(true), "/v1/messages", options)).text()
  expect(text).toContain("event: error")
  expect(text).not.toContain("message_stop")
})

test("the gateway lists codex models beside the saved ones", async () => {
  const { options } = await gateway(() => sse(answer), jwt(nowS() + 3600))
  const listed = await (
    await serveLlm(new Request("http://127.0.0.1/llm/v1/models"), "/v1/models", options)
  ).json()
  expect(listed.data.map((one: { id: string }) => one.id)).toEqual([
    "codex/gpt-6.2-astra",
    "codex/gpt-6-sol",
  ])
})
