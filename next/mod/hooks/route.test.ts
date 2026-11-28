// Run with: claude plugin test next/mod
// The http.fetch decisions, with `send` standing for the hook's `next`.
import { describe, expect, test } from "claude-code/testing"
import {
  type RouteContext,
  GATEWAY_THINKING_PREFIX,
  agentSpec,
  anthropicBody,
  compactWindow,
  failureIn,
  fastFetch,
  gatewayHeaders,
  isGatewayModel,
  messagesPath,
  parseModelList,
  routeFetch,
  swapModel,
  topModel,
  unretried,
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
  test("the top-level model of a body, and the same body asking another", () => {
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
    expect(JSON.parse(swapModel(body("claude-haiku-5-5"), "kimi/k2"))).toEqual(
      JSON.parse(body("kimi/k2")),
    )
    expect(JSON.parse(swapModel(JSON.stringify({ stream: true, model: "a" }), "b"))).toEqual({
      stream: true,
      model: "b",
    })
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

  test("a request the person stopped rejects as it did: no error of the mod's, no other model", async () => {
    const stop = Object.assign(new Error("The operation was aborted."), { name: "AbortError" })
    let error: unknown
    try {
      await run(body("deepseek/v4-flash"), () => stop)
    } catch (e) {
      error = e
    }
    expect(error).toBe(stop)
    const sent: string[] = []
    try {
      await fastFetch(
        { url: URL, init: { method: "POST", headers, body: body("claude-haiku-5-5") } },
        ["claude-haiku-5-5", "deepseek/v4-flash"],
        ctx(),
        async (e: any) => {
          sent.push(JSON.parse(e.init.body).model)
          throw stop
        },
      )
    } catch (e) {
      error = e
    }
    expect(sent).toEqual(["claude-haiku-5-5"])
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

describe("the small/fast chain", () => {
  const OWN = "claude-haiku-4-5-20251001"
  const original = JSON.stringify({
    model: OWN,
    max_tokens: 100,
    messages: [{ role: "user", content: "name this chat" }],
  })
  const fast = async (chain: string[], answer: (model: string) => any) => {
    const sent: any[] = []
    const send = async (e: any) => {
      sent.push(e)
      const a = answer(JSON.parse(e.init.body).model)
      if (a instanceof Error) throw a
      return a
    }
    let r: any, error: unknown
    try {
      r = await fastFetch(
        { url: URL, init: { method: "POST", headers, body: original } },
        chain,
        ctx(),
        send,
      )
    } catch (e) {
      error = e
    }
    return {
      r,
      error,
      sent,
      asked: sent.map(
        (e) =>
          `${JSON.parse(e.init.body).model} ${e.url.startsWith(GATEWAY) ? "gateway" : "anthropic"}`,
      ),
    }
  }

  test("the first request is the one that came, byte for byte", async () => {
    const { r, asked, sent } = await fast([OWN, "claude-haiku-5-5", "deepseek/v4-flash"], () =>
      ok(),
    )
    expect(asked).toEqual([`${OWN} anthropic`])
    expect(sent[0].init.body).toBe(original)
    expect(r.value.status).toBe(200)
  })
  test("overloaded, unreachable: each model once, the gateway model through the gateway", async () => {
    const { r, asked } = await fast([OWN, "claude-sonnet-5-5", "deepseek/v4-flash"], (m) =>
      m === OWN ? status(529) : m === "claude-sonnet-5-5" ? new Error("ECONNRESET") : ok(),
    )
    expect(asked).toEqual([
      `${OWN} anthropic`,
      "claude-sonnet-5-5 anthropic",
      "deepseek/v4-flash gateway",
    ])
    expect(r.value.status).toBe(200)
  })
  test("a gateway model that is not configured (404) or whose provider key failed (502) moves on", async () => {
    for (const s of [404, 502]) {
      const { r, asked } = await fast([OWN, "deepseek/v4-flash", "kimi/k2"], (m) =>
        m === OWN ? status(529) : m === "deepseek/v4-flash" ? status(s) : ok(),
      )
      expect(asked).toEqual([`${OWN} anthropic`, "deepseek/v4-flash gateway", "kimi/k2 gateway"])
      expect(r.value.status).toBe(200)
    }
  })
  test("a request the API calls malformed or too long stays on its model", async () => {
    const { r, asked } = await fast([OWN, "deepseek/v4-flash"], () =>
      status(
        400,
        {},
        '{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long"}}',
      ),
    )
    expect(asked).toEqual([`${OWN} anthropic`])
    expect(r.value.status).toBe(400)
  })
  test("the last model's failure stands, so the engine's own retries apply to it", async () => {
    const { r, asked } = await fast([OWN, "claude-sonnet-5-5"], () => status(529))
    expect(asked.length).toBe(2)
    expect(r.value.status).toBe(529)
    expect(r.value.headers["x-should-retry"]).toBe(undefined)
    expect((await fast([OWN], () => new Error("down"))).error).toBeTruthy()
  })
})

describe("what a step's request reports", () => {
  test("a failure is read off the answer; a success is none", () => {
    expect(failureIn(ok())).toBe(null)
    expect(failureIn(status(529))).toEqual({ status: 529, message: "" })
    expect(failureIn(status(400, {}, "prompt is too long"))).toEqual({
      status: 400,
      message: "prompt is too long",
    })
    expect(failureIn({ deny: "blocked" })).toEqual({ status: 0, message: "blocked" })
  })
  test("an answer the chain will move on from tells the engine not to retry it", () => {
    const r = unretried(status(529, { "retry-after": "1" }))
    expect(r.value.headers).toEqual({ "retry-after": "1", "x-should-retry": "false" })
    expect(r.value.status).toBe(529)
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
