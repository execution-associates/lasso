import { expect, test } from "bun:test"
import type { ProviderModel } from "@throne/protocol"
import { type Json, passThroughBody, signatureFor } from "../src/llm/anthropic.ts"
import {
  ChatStream,
  fromChatResponse,
  reasoningEffort,
  type StreamEvent,
  toChatRequest,
} from "../src/llm/openai.ts"

const plain: ProviderModel = { id: "deepseek-x" }
const thinker: ProviderModel = {
  id: "deepseek-x",
  reasoning: true,
  reasoningEfforts: ["off", "low", "high", "max"],
  maxOutputTokens: 8000,
}
const mark = signatureFor("p/deepseek-x")
const context = { model: "p/deepseek-x", signature: mark, inputEstimate: 7 }

test("a request: system, text, images, limits and sampling", () => {
  const out = toChatRequest(
    {
      model: "p/deepseek-x",
      max_tokens: 64_000,
      temperature: 0.2,
      top_p: 0.9,
      top_k: 40,
      stop_sequences: ["END"],
      metadata: { user_id: "someone" },
      system: [
        { type: "text", text: "x-anthropic-billing-header: cc_version=1" },
        { type: "text", text: "You are terse.", cache_control: { type: "ephemeral" } },
        { type: "text", text: "Answer in French." },
      ],
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: [{ type: "text", text: "bonjour" }] },
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?", cache_control: { type: "ephemeral" } },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } },
            { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
          ],
        },
      ],
    },
    thinker,
    mark,
  )
  expect(out).toEqual({
    model: "deepseek-x",
    max_tokens: 8000,
    temperature: 0.2,
    top_p: 0.9,
    stop: ["END"],
    reasoning_effort: "off",
    messages: [
      { role: "system", content: "You are terse.\n\nAnswer in French." },
      { role: "user", content: "hello" },
      { role: "assistant", content: "bonjour" },
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
    ],
  })
  expect(JSON.stringify(out)).not.toContain("cache_control")
  expect(toChatRequest({ system: "Be brief.", messages: [], stream: true }, plain, mark)).toEqual({
    model: "deepseek-x",
    messages: [{ role: "system", content: "Be brief." }],
    stream: true,
    stream_options: { include_usage: true },
  })
})

test("a request: tool calls and their results, in the order a chat API wants", () => {
  const out = toChatRequest(
    {
      messages: [
        { role: "user", content: "weather in Paris and Rome?" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Looking." },
            { type: "tool_use", id: "call_1", name: "weather", input: { city: "Paris" } },
            { type: "tool_use", id: "call_2", name: "weather", input: { city: "Rome" } },
            { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} },
          ],
        },
        {
          role: "user",
          content: [
            { type: "text", text: "and be quick" },
            { type: "tool_result", tool_use_id: "call_1", content: "18C" },
            {
              type: "tool_result",
              tool_use_id: "call_2",
              is_error: true,
              content: [
                { type: "text", text: "no such city" },
                {
                  type: "image",
                  source: { type: "base64", media_type: "image/png", data: "QQ==" },
                },
              ],
            },
            { type: "tool_result", tool_use_id: "call_3" },
          ],
        },
      ],
    },
    plain,
    mark,
  )
  expect(out.messages).toEqual([
    { role: "user", content: "weather in Paris and Rome?" },
    {
      role: "assistant",
      content: "Looking.",
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "weather", arguments: '{"city":"Paris"}' },
        },
        {
          id: "call_2",
          type: "function",
          function: { name: "weather", arguments: '{"city":"Rome"}' },
        },
      ],
    },
    { role: "tool", tool_call_id: "call_1", content: "18C" },
    { role: "tool", tool_call_id: "call_2", content: "Error: no such city\n[the image follows]" },
    { role: "tool", tool_call_id: "call_3", content: "(no output)" },
    {
      role: "user",
      content: [
        { type: "text", text: "and be quick" },
        { type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } },
      ],
    },
  ])
  // An assistant turn that only called a tool has no text.
  const bare = toChatRequest(
    {
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "c", name: "t", input: {} }] },
      ],
    },
    plain,
    mark,
  )
  expect((bare.messages as Array<Json>)[0]?.content).toBeNull()
})

test("a request: tools, tool choice, and server tools left out", () => {
  const tools = [
    {
      name: "weather",
      description: "The weather in a city.",
      input_schema: { type: "object", properties: { city: { type: "string" } } },
      cache_control: { type: "ephemeral" },
    },
    { name: "bare", input_schema: { type: "object" } },
    { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  ]
  const ask = (tool_choice?: Json) =>
    toChatRequest({ messages: [], tools, ...(tool_choice ? { tool_choice } : {}) }, plain, mark)
  expect(ask().tools).toEqual([
    {
      type: "function",
      function: {
        name: "weather",
        description: "The weather in a city.",
        parameters: { type: "object", properties: { city: { type: "string" } } },
      },
    },
    { type: "function", function: { name: "bare", parameters: { type: "object" } } },
  ])
  expect(ask().tool_choice).toBeUndefined()
  expect(ask({ type: "auto" }).tool_choice).toBe("auto")
  expect(ask({ type: "any" }).tool_choice).toBe("required")
  expect(ask({ type: "none" }).tool_choice).toBe("none")
  expect(ask({ type: "tool", name: "weather" }).tool_choice).toEqual({
    type: "function",
    function: { name: "weather" },
  })
  // A choice that names a tool the provider never got is dropped with it.
  expect(ask({ type: "tool", name: "web_search" }).tool_choice).toBeUndefined()
  expect(ask({ type: "auto", disable_parallel_tool_use: true }).parallel_tool_calls).toBe(false)
  // With only server tools there are no tools at all.
  const none = toChatRequest(
    { messages: [], tools: [tools[2]], tool_choice: { type: "any" } },
    plain,
    mark,
  )
  expect(none.tools).toBeUndefined()
  expect(none.tool_choice).toBeUndefined()
})

test("thinking becomes a reasoning effort only from the model's own list", () => {
  const effort = (body: Json, model: ProviderModel = thinker) => reasoningEffort(body, model)
  expect(effort({})).toBe("off")
  expect(effort({ thinking: { type: "disabled" } })).toBe("off")
  expect(effort({ thinking: { type: "enabled", budget_tokens: 1024 } })).toBe("low")
  // Medium is not on the list: the higher of its two neighbours.
  expect(effort({ thinking: { type: "enabled", budget_tokens: 8000 } })).toBe("high")
  expect(effort({ thinking: { type: "enabled", budget_tokens: 31_999 } })).toBe("high")
  expect(effort({ thinking: { type: "enabled", budget_tokens: 64_000 } })).toBe("max")
  expect(effort({ thinking: { type: "adaptive" } })).toBe("high")
  expect(effort({ thinking: { type: "adaptive" }, output_config: { effort: "low" } })).toBe("low")
  expect(effort({ thinking: { type: "adaptive" }, output_config: { effort: "medium" } })).toBe(
    "high",
  )
  expect(effort({ thinking: { type: "adaptive" }, output_config: { effort: "xhigh" } })).toBe("max")
  expect(effort({ thinking: { type: "adaptive" }, output_config: { effort: "max" } })).toBe("max")
  // No list, no field. With thinking off, a list with no off value gives the
  // effort asked, else its lowest: never the model's own default.
  expect(effort({ thinking: { type: "enabled", budget_tokens: 9000 } }, plain)).toBeUndefined()
  const noOff: ProviderModel = { id: "m", reasoningEfforts: ["medium", "low", "high"] }
  expect(effort({}, noOff)).toBe("low")
  expect(effort({ output_config: { effort: "high" } }, noOff)).toBe("high")
  expect(effort({ output_config: { effort: "low" } })).toBe("off")
  expect(effort({ thinking: { type: "enabled", budget_tokens: 64_000 } }, noOff)).toBe("high")
  expect(
    toChatRequest({ messages: [], thinking: { type: "enabled", budget_tokens: 9000 } }, plain, mark)
      .reasoning_effort,
  ).toBeUndefined()
})

test("thinking that comes back goes only to the model that wrote it", () => {
  const messages = [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "mine", signature: mark },
        { type: "thinking", thinking: "another model's", signature: signatureFor("p/other") },
        { type: "thinking", thinking: "claude's", signature: "EqQBCkYIAxgC" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "tool_use", id: "c1", name: "t", input: {} },
      ],
    },
    { role: "assistant", content: [{ type: "thinking", thinking: "alone", signature: mark }] },
  ]
  const folded = toChatRequest({ messages }, thinker, mark).messages as Array<Json>
  expect(folded).toHaveLength(2)
  expect(folded[1]).toMatchObject({ role: "assistant", content: null, reasoning_content: "mine" })
  const dropped = toChatRequest({ messages }, plain, mark).messages as Array<Json>
  expect(JSON.stringify(dropped)).not.toContain("mine")
  expect(dropped[1]?.reasoning_content).toBeUndefined()

  // An Anthropic-format provider never sees a block the gateway made.
  const passed = passThroughBody({ model: "a/claude", messages, max_tokens: 5 }, "claude")
  expect(passed.model).toBe("claude")
  expect(passed.max_tokens).toBe(5)
  const kept = passed.messages as Array<Json>
  expect(kept).toHaveLength(2)
  expect(((kept[1]?.content ?? []) as Array<Json>).map((block) => block.type)).toEqual([
    "thinking",
    "redacted_thinking",
    "tool_use",
  ])
  expect(JSON.stringify(passed)).not.toContain("lasso-llm:")
})

test("a whole answer: text, reasoning, tool calls, stop reasons and usage", () => {
  const answer = fromChatResponse(
    {
      id: "chatcmpl-1",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            reasoning_content: "They want the weather.",
            content: "Checking.",
            tool_calls: [
              {
                id: "call_9",
                type: "function",
                function: { name: "weather", arguments: '{"city":"Oslo"}' },
              },
              {
                id: "call_10",
                type: "function",
                function: { name: "weather", arguments: "{not json" },
              },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 120,
        completion_tokens: 30,
        prompt_tokens_details: { cached_tokens: 100 },
      },
    },
    context,
  )
  expect(answer).toMatchObject({
    type: "message",
    role: "assistant",
    model: "p/deepseek-x",
    stop_reason: "tool_use",
    stop_sequence: null,
    content: [
      { type: "thinking", thinking: "They want the weather.", signature: mark },
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "call_9", name: "weather", input: { city: "Oslo" } },
      { type: "tool_use", id: "call_10", name: "weather", input: {} },
    ],
    usage: {
      input_tokens: 20,
      output_tokens: 30,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 0,
    },
  })
  expect(String(answer.id)).toMatch(/^msg_[0-9a-f]{32}$/)

  const stop = (finish: string, message: Json = { content: "x" }) =>
    fromChatResponse({ choices: [{ finish_reason: finish, message }] }, context).stop_reason
  expect(stop("stop")).toBe("end_turn")
  expect(stop("length")).toBe("max_tokens")
  expect(stop("content_filter")).toBe("refusal")
  // "stop" after a tool call is still a tool call.
  expect(
    stop("stop", {
      content: null,
      tool_calls: [{ id: "c", function: { name: "t", arguments: "{}" } }],
    }),
  ).toBe("tool_use")

  // `reasoning` is the other name for the same field; DeepSeek counts cache hits its own way.
  const other = fromChatResponse(
    {
      choices: [{ finish_reason: "stop", message: { reasoning: "hm", content: "ok" } }],
      usage: { prompt_tokens: 50, completion_tokens: 2, prompt_cache_hit_tokens: 40 },
    },
    context,
  )
  expect(other.content).toEqual([
    { type: "thinking", thinking: "hm", signature: mark },
    { type: "text", text: "ok" },
  ])
  expect(other.usage).toMatchObject({ input_tokens: 10, cache_read_input_tokens: 40 })
  // No usage from the provider: an estimate, never zero.
  const guessed = fromChatResponse(
    { choices: [{ finish_reason: "stop", message: { content: "1234567" } }] },
    context,
  )
  expect(guessed.usage).toMatchObject({ input_tokens: 7, output_tokens: 2 })
})

const run = (chunks: ReadonlyArray<unknown>, complete = true) => {
  const stream = new ChatStream(context, "p")
  const events: Array<StreamEvent> = [...stream.start()]
  for (const chunk of chunks) events.push(...stream.push(chunk))
  events.push(...stream.end(complete))
  return { events, stream }
}
const delta = (change: Json, finish: string | null = null) => ({
  choices: [{ index: 0, delta: change, finish_reason: finish }],
})
const part = (event: StreamEvent | undefined, name: string): Json =>
  (event?.data[name] ?? {}) as Json
const brief = (events: ReadonlyArray<StreamEvent>) =>
  events.map((one) => {
    const data = one.data
    const block = data.content_block as Json | undefined
    const change = data.delta as Json | undefined
    if (one.event === "content_block_start") return `start ${data.index} ${block?.type}`
    if (one.event === "content_block_delta") return `delta ${data.index} ${change?.type}`
    if (one.event === "content_block_stop") return `stop ${data.index}`
    return one.event
  })

test("a stream whose chunks interleave two tool calls keeps each call whole", () => {
  const call = (index: number, more: Json) => delta({ tool_calls: [{ index, ...more }] })
  const { events } = run([
    call(0, { id: "a", function: { name: "one", arguments: '{"x"' } }),
    call(1, { id: "b", function: { name: "two", arguments: '{"y"' } }),
    call(0, { function: { arguments: ":1}" } }),
    call(1, { function: { arguments: ":2}" } }),
    delta({}, "tool_calls"),
  ])
  expect(brief(events)).toEqual([
    "message_start",
    "start 0 tool_use",
    "delta 0 input_json_delta",
    "delta 0 input_json_delta",
    "stop 0",
    "start 1 tool_use",
    "delta 1 input_json_delta",
    "stop 1",
    "message_delta",
    "message_stop",
  ])
  const json = (index: number) =>
    events
      .filter((one) => one.event === "content_block_delta" && one.data.index === index)
      .map((one) => (one.data.delta as Json).partial_json)
      .join("")
  expect(json(0)).toBe('{"x":1}')
  expect(json(1)).toBe('{"y":2}')
})

test("a tool call's block waits for its id and name, and a missing id is made up", () => {
  const { events } = run([
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"a":' } }] }),
    delta({ tool_calls: [{ index: 0, function: { name: "late" } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: "1}" } }] }),
    delta({}, "stop"),
  ])
  expect(brief(events)).toEqual([
    "message_start",
    "start 0 tool_use",
    "delta 0 input_json_delta",
    "stop 0",
    "message_delta",
    "message_stop",
  ])
  const block = events[1]?.data.content_block as Json
  expect(block.name).toBe("late")
  expect(String(block.id)).toMatch(/^toolu_/)
  expect(part(events[2], "delta").partial_json).toBe('{"a":1}')
  // The provider said "stop", but a tool was called.
  expect(part(events[4], "delta").stop_reason).toBe("tool_use")
  // A call that never gets a name is not a call.
  const nameless = run([
    delta({ tool_calls: [{ index: 0, id: "x", function: { arguments: "{}" } }] }),
  ])
  expect(brief(nameless.events)).toEqual(["message_start", "message_delta", "message_stop"])
})

test("a stream's stop reasons, and thinking that returns after text", () => {
  const reason = (finish: string) =>
    part(run([delta({ content: "x" }, finish)]).events.at(-2), "delta").stop_reason
  expect(reason("stop")).toBe("end_turn")
  expect(reason("length")).toBe("max_tokens")
  expect(reason("content_filter")).toBe("refusal")
  const { events } = run([
    delta({ reasoning: "a" }),
    delta({ content: "b" }),
    delta({ reasoning_content: "c" }),
    delta({ content: "d" }, "stop"),
  ])
  expect(brief(events)).toEqual([
    "message_start",
    "start 0 thinking",
    "delta 0 thinking_delta",
    "delta 0 signature_delta",
    "stop 0",
    "start 1 text",
    "delta 1 text_delta",
    "stop 1",
    "start 2 thinking",
    "delta 2 thinking_delta",
    "delta 2 signature_delta",
    "stop 2",
    "start 3 text",
    "delta 3 text_delta",
    "stop 3",
    "message_delta",
    "message_stop",
  ])
})
