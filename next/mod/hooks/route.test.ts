// Run with: claude plugin test next/mod
// The http.fetch decisions, with `send` standing for the hook's `next`.
import { describe, expect, test } from "claude-code/testing"
import {
  type RouteContext,
  GATEWAY_THINKING_PREFIX,
  agentSpec,
  anthropicBody,
  compactWindow,
  gatewayHeaders,
  isGatewayModel,
  messagesPath,
  parseModelList,
  routeFetch,
  topModel,
} from "./route"

const URL = "https://api.anthropic.com/v1/messages?beta=true"
const GATEWAY = "http://127.0.0.1:8390/llm"
const ctx = (over: Partial<RouteContext> = {}): RouteContext => ({
  base: GATEWAY,
  key: null,
  ...over,
})
const SIGNED = `${GATEWAY_THINKING_PREFIX}deepseek/v4-flash`
const body = (model: string) =>
  JSON.stringify({
    model,
    stream: true,
    max_tokens: 100,
    system: [{ type: "text", text: "You are Claude Code." }],
    messages: [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "provider reasoning", signature: SIGNED },
          { type: "text", text: "ok" },
        ],
      },
      {
        role: "assistant",
        content: [
          {
            type: "thinking",
            thinking: "only reasoning",
            signature: `${GATEWAY_THINKING_PREFIX}moonshot/kimi-k2`,
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "c", signature: "EqClaudeOwn" },
          { type: "text", text: "mine" },
        ],
      },
      { role: "user", content: "go on" },
    ],
  })
const headers = {
  authorization: "[redacted]",
  "x-api-key": "sk-ant-x",
  "anthropic-beta": "oauth-2025-04-20,claude-code-20250219",
  "anthropic-version": "2023-06-01",
  "content-type": "application/json",
}
const ok = (h: Record<string, string> = {}) => ({
  value: { status: 200, ok: true, headers: h, text: "", isStreaming: true as const },
})
const status = (s: number, h: Record<string, string> = {}, text = "") => ({
  value: { status: s, ok: false, headers: h, text },
})

async function run(b: string, answer: (e: any, n: number) => any, c: RouteContext = ctx()) {
  const sent: any[] = []
  const logs: string[] = []
  const send = async (e: any) => {
    sent.push(e)
    const a = answer(e, sent.length)
    if (a instanceof Error) throw a
    return a
  }
  const r: any = await routeFetch(
    { url: URL, init: { method: "POST", headers, body: b, compress: "gzip", auth: "handle" } },
    c,
    send,
    (m) => logs.push(m),
  )
  return { r, sent, logs }
}

describe("which ids are the gateway's", () => {
  test("<provider>/<model>, and nothing Anthropic names", () => {
    for (const id of [
      "deepseek/deepseek-v4-flash",
      "moonshot/kimi-k2",
      "openrouter/moonshotai/kimi-k2",
    ])
      expect(isGatewayModel(id)).toBe(true)
    for (const id of [
      "claude-fable-5-2",
      "haiku",
      "claude-haiku-5-5-20260101",
      "claude-fable-5-2[1m]",
      "/x",
      "x/",
      "a b/c",
      "",
    ])
      expect(isGatewayModel(id)).toBe(false)
  })
  test("the top-level model of a body", () => {
    expect(topModel(body("deepseek/v4-flash"))).toBe("deepseek/v4-flash")
    expect(
      topModel(
        JSON.stringify({
          messages: [{ role: "user", content: '"model":"deepseek/v4-flash"' }],
          model: "claude-x",
        }),
      ),
    ).toBe("claude-x")
    expect(topModel("{}")).toBe(null)
  })
  test("messagesPath", () => {
    expect(messagesPath(URL)).toBe("/v1/messages?beta=true")
    expect(messagesPath("https://api.anthropic.com/v1/messages/count_tokens?beta=true")).toBe(
      "/v1/messages/count_tokens?beta=true",
    )
    expect(messagesPath("https://proxy.example.test/anthropic/v1/messages")).toBe("/v1/messages")
    expect(messagesPath("https://api.anthropic.com/api/event_logging/v2/batch")).toBe(null)
  })
})

describe("a request for a gateway model", () => {
  test("goes to <gateway>/v1/messages, its body unchanged, the Claude credentials removed", async () => {
    const b = body("deepseek/v4-flash")
    const { r, sent, logs } = await run(b, () => ok())
    expect(sent.length).toBe(1)
    expect(sent[0].url).toBe(`${GATEWAY}/v1/messages?beta=true`)
    expect(sent[0].init.body).toBe(b)
    expect(sent[0].init.headers).toEqual({
      "anthropic-beta": "claude-code-20250219",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      // It may hand a subscription model in a fallback chain back to the session.
      "x-lasso-can-hand-off": "1",
    })
    expect(sent[0].init.compress).toBe(undefined)
    expect(sent[0].init.auth).toBe(undefined)
    expect(sent[0].init.method).toBe("POST")
    expect(r.value.status).toBe(200)
    expect(logs).toEqual([])
  })

  test("carries LASSO_GATEWAY_KEY as the Bearer token only when it is set", async () => {
    const { sent } = await run(body("deepseek/v4-flash"), () => ok(), ctx({ key: "gw-key" }))
    expect(sent[0].init.headers.authorization).toBe("Bearer gw-key")
    expect(sent[0].init.headers["x-api-key"]).toBe(undefined)
  })

  test("gatewayHeaders: the login, an API key, cookies and the OAuth capability stay behind", () => {
    expect(
      gatewayHeaders(
        {
          Authorization: "Bearer sk-ant-oat",
          "X-Api-Key": "k",
          Cookie: "c",
          "x-c": "[redacted]",
          "Anthropic-Beta": "oauth-2025-04-20",
          "user-agent": "claude-cli",
        },
        null,
      ),
    ).toEqual({ "user-agent": "claude-cli" })
    expect(gatewayHeaders({ "anthropic-beta": "a-1, oauth-2025-04-20 ,b-2" }, "k")).toEqual({
      "anthropic-beta": "a-1,b-2",
      authorization: "Bearer k",
    })
    expect(gatewayHeaders(undefined, null)).toEqual({})
  })

  for (const [name, answer] of [
    ["throws", () => new Error("ECONNREFUSED")],
    ["is denied", () => ({ deny: "blocked" })],
    ["gives no status", () => status(0)],
  ] as const) {
    test(`a gateway that ${name} is a loud 503, never a request to Claude`, async () => {
      const { r, sent } = await run(body("deepseek/v4-flash"), answer as any)
      expect(sent.length).toBe(1)
      expect(r.value.status).toBe(503)
      expect(r.value.headers["x-should-retry"]).toBe("false")
      expect(JSON.parse(r.value.text).error.message).toContain(GATEWAY)
      expect(JSON.parse(r.value.text).error.message).toContain("Nothing was sent to Claude")
    })
  }

  for (const s of [429, 529, 400, 502]) {
    test(`the gateway's own ${s} passes through as the request's error`, async () => {
      const err = status(s, {}, "{}")
      const { r, sent, logs } = await run(body("deepseek/v4-flash"), () => err)
      expect(sent.length).toBe(1)
      expect(r).toBe(err)
      expect(logs).toEqual([])
    })
  }

  test("a 404 passes through too, with one line naming the id the gateway does not have", async () => {
    const err = status(404, {}, "{}")
    const { r, logs } = await run(body("deepseek/v4-flash"), () => err)
    expect(r).toBe(err)
    expect(logs).toEqual([`the model gateway at ${GATEWAY} has no model deepseek/v4-flash`])
  })

  test("its thinking blocks stay in a request that goes back to the gateway", async () => {
    const b = body("deepseek/v4-flash")
    const { sent } = await run(b, () => ok())
    expect(sent[0].init.body).toContain(SIGNED)
    expect(sent[0].init.body).toBe(b)
  })

  test("a request the person stopped rejects as it did: no error of the mod's", async () => {
    const stop = Object.assign(new Error("The operation was aborted."), { name: "AbortError" })
    let error: unknown
    try {
      await run(body("deepseek/v4-flash"), () => stop)
    } catch (e) {
      error = e
    }
    expect(error).toBe(stop)
  })
})

describe("a request for a Claude model", () => {
  test("with no gateway thinking in it goes on untouched", async () => {
    const b = JSON.stringify({ model: "claude-sonnet-5-5", messages: [] })
    const { sent } = await run(b, () => ok())
    expect(sent).toEqual([
      { url: URL, init: { method: "POST", headers, body: b, compress: "gzip", auth: "handle" } },
    ])
  })

  test("loses the thinking the gateway signed and keeps Claude's own, with its login", async () => {
    const { sent } = await run(body("claude-sonnet-5-5"), () => ok())
    expect(sent[0].url).toBe(URL)
    expect(sent[0].init.headers).toEqual(headers)
    const m = JSON.parse(sent[0].init.body).messages
    expect(m[1].content).toEqual([{ type: "text", text: "ok" }])
    expect(m[2].content).toEqual([{ type: "text", text: "(no content)" }])
    expect(m[3].content).toEqual([
      { type: "thinking", thinking: "c", signature: "EqClaudeOwn" },
      { type: "text", text: "mine" },
    ])
    expect(sent[0].init.body).not.toContain(GATEWAY_THINKING_PREFIX)
    expect(anthropicBody('{"model":"x"}')).toBe('{"model":"x"}')
    // only the prefix marks a block as the gateway's: a signature that merely contains it is kept
    const other = JSON.stringify({
      model: "claude-x",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "t", signature: "Eq-lasso-llm:x" },
            { type: "text", text: "lasso-llm:quoted" },
          ],
        },
      ],
    })
    expect(anthropicBody(other)).toBe(other)
  })
})

describe("helpers", () => {
  test("agentSpec passes the model, effort and prompt on, and a smaller context window as the agent's compaction window", () => {
    expect(
      agentSpec({
        name: "s",
        model: "deepseek/v4-flash",
        effort: "high",
        description: "d",
        prompt: "p",
      }),
    ).toEqual({
      name: "s",
      description: "d",
      prompt: "p",
      model: "deepseek/v4-flash",
      effort: "high",
    })
    expect(
      agentSpec({ name: "s", model: "kimi/k2", effort: null, description: "d", prompt: null })
        .prompt,
    ).toContain("You are an agent for Claude Code")
    expect(
      agentSpec(
        { name: "s", model: "kimi/k2", effort: null, description: "d", prompt: "p" },
        262144,
      ).autoCompactWindow,
    ).toBe(262144)
    expect(
      agentSpec({ name: "s", model: "kimi/k2", effort: null, description: "d", prompt: "p" }, null)
        .autoCompactWindow,
    ).toBe(undefined)
  })
  test("the compaction window: the model's own when it is known and smaller than Claude Code's, 100K at least", () => {
    expect(compactWindow(131072)).toBe(131072)
    expect(compactWindow(64000)).toBe(100000)
    expect(compactWindow(1_000_000)).toBe(null)
    expect(compactWindow(2_000_000)).toBe(null)
    for (const v of [null, undefined, 0, -5, NaN]) expect(compactWindow(v as number)).toBe(null)
  })
  test("the gateway's /v1/models answer, with each model's window where it gives one", () => {
    expect(
      parseModelList(
        JSON.stringify({
          data: [
            { id: "kimi/k2", type: "model", context_window: 262144, max_output_tokens: 32000 },
            { id: "deepseek/v4-flash" },
            { id: "kimi/k2", context_window: 1 },
            { name: "no id" },
          ],
        }),
      ),
    ).toEqual([
      { id: "deepseek/v4-flash", contextWindow: null, maxOutputTokens: null },
      { id: "kimi/k2", contextWindow: 262144, maxOutputTokens: 32000 },
    ])
    expect(parseModelList(JSON.stringify(["b/y", "a/x"]))?.map((m) => m.id)).toEqual(["a/x", "b/y"])
    expect(
      parseModelList(JSON.stringify({ data: [{ id: "a/x", context_window: "big" }] })),
    ).toEqual([{ id: "a/x", contextWindow: null, maxOutputTokens: null }])
    expect(parseModelList(JSON.stringify({ data: [] }))).toEqual([])
    expect(parseModelList(JSON.stringify({ error: "no" }))).toBe(null)
    expect(parseModelList("<html>")).toBe(null)
  })
})

describe("fallbacks with the subscription's models", () => {
  const fallbacks = {
    chains: { "claude/opus": ["refuseless/glm-5.3"] },
    triggers: { rateLimit: true, usageLimit: true, overloaded: true },
    models: { opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5" },
  }
  const withFallbacks = ctx({ fallbacks: async () => fallbacks })

  test("the gateway hands a subscription model back: Anthropic is asked with the session's own login", async () => {
    const { r, sent } = await run(body("refuseless/glm-5.3"), (_e, n) =>
      n === 1 ? status(409, { "x-lasso-fallback-to": "claude-sonnet-5-5" }) : ok(),
    )
    expect(sent[0].init.headers["x-lasso-can-hand-off"]).toBe("1")
    expect(sent[1].url).toBe(URL)
    expect(sent[1].init.headers.authorization).toBe("[redacted]")
    expect(sent[1].init.auth).toBe("handle")
    expect(JSON.parse(sent[1].init.body).model).toBe("claude-sonnet-5-5")
    expect(r.value.status).toBe(200)
  })

  test("a subscription model refused for its usage limit goes to its chain through the gateway", async () => {
    const { r, sent } = await run(
      body("claude-opus-5-5"),
      (_e, n) =>
        n === 1
          ? status(
              429,
              { "retry-after": "3600" },
              '{"error":{"message":"weekly usage limit reached"}}',
            )
          : ok(),
      withFallbacks,
    )
    expect(sent[1].url).toBe(`${GATEWAY}/v1/messages?beta=true`)
    expect(sent[1].init.headers["x-lasso-failed"]).toBe("usageLimit")
    expect(sent[1].init.headers["x-lasso-retry-after"]).toBe("3600")
    expect(sent[1].init.headers["x-api-key"]).toBe(undefined)
    expect(JSON.parse(sent[1].init.body).model).toBe("claude/opus")
    expect(r.value.status).toBe(200)
  })

  test("a refusal stands when the model has no chain, the trigger is off, or it helps nothing", async () => {
    for (const [model, answer, c] of [
      ["claude-sonnet-5-5", status(429), withFallbacks],
      ["claude-opus-5-5", status(400, {}, "bad"), withFallbacks],
      [
        "claude-opus-5-5",
        status(529),
        ctx({ fallbacks: async () => ({ ...fallbacks, triggers: { overloaded: false } }) }),
      ],
      ["claude-opus-5-5", status(429), ctx()],
    ] as const) {
      const { r, sent } = await run(body(model), () => answer, c)
      expect(sent).toHaveLength(1)
      expect(r.value.status).toBe(answer.value.status)
    }
  })
})
