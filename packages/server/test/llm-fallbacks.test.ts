import { afterAll, beforeEach, expect, test } from "bun:test"
import type { Json } from "../src/llm/anthropic.ts"
import {
  defaultPolicy,
  FallbackError,
  FallbackState,
  readFallbacks,
  triggerOf,
  writeFallbacks,
} from "../src/llm/fallbacks.ts"
import { type ServeOptions, serveLlm } from "../src/llm/gateway.ts"
import { forgetKeys, saveProviders } from "../src/llm/providers.ts"
import { memoryStore } from "../src/store.ts"

process.env.LLM_FALLBACK_KEY = "sk-test-fallback-key"

/** What each provider-side model answers, by its id; how often each was asked. */
let answers: Record<string, () => Response> = {}
const asked: Array<string> = []

const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const body = (await request.json()) as Json
    const model = String(body.model)
    asked.push(model)
    return (answers[model] ?? (() => new Response("no", { status: 500 })))()
  },
})
afterAll(() => fake.stop(true))

const db = await memoryStore()
afterAll(() => db.close())
await saveProviders(db, [
  {
    name: "a",
    baseUrl: `http://127.0.0.1:${fake.port}/v1`,
    api: "openai-chat",
    key: "env:LLM_FALLBACK_KEY",
    models: [{ id: "m1" }, { id: "m2" }, { id: "m3" }],
  },
])
const options: ServeOptions = { db, retryMs: 1 }

const ok = (text: string) => () =>
  Response.json({
    id: "c",
    choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  })
const status =
  (code: number, message = "nope", headers: Record<string, string> = {}) =>
  () =>
    Response.json({ error: { message } }, { status: code, headers })
const sse = (chunks: ReadonlyArray<unknown>) => () =>
  new Response(chunks.map((one) => `data: ${JSON.stringify(one)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  })
const delta = (content: string) => ({
  id: "c",
  choices: [{ index: 0, delta: { content }, finish_reason: null }],
})
const stop = { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }

const post = (body: Json, headers: Record<string, string> = {}) =>
  serveLlm(
    new Request("http://127.0.0.1/llm/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    "/v1/messages",
    options,
  )
const ask = (model = "a/m1", more: Json = {}): Json => ({
  model,
  max_tokens: 50,
  messages: [{ role: "user", content: "hi" }],
  ...more,
})

const reset = async (chains: Record<string, Array<string>>, policy = defaultPolicy) => {
  await db.run("DELETE FROM kv WHERE key LIKE 'fallback%'")
  await writeFallbacks(db, { policy, chains })
}

beforeEach(() => {
  asked.length = 0
  answers = {}
  forgetKeys()
})

test("a rate-limited model is tried again, then its fallback answers, and it rests", async () => {
  await reset({ "a/m1": ["a/m2"] })
  answers = { m1: status(429), m2: ok("from m2") }
  const answered = await post(ask())
  expect(answered.status).toBe(200)
  expect(JSON.stringify(await answered.json())).toContain("from m2")
  // Once, then the policy's two retries, then the chain.
  expect(asked).toEqual(["m1", "m1", "m1", "m2"])
  const state = new FallbackState(db)
  expect(await state.restingUntil("a/m1")).toBeGreaterThan(Date.now())
  expect((await state.recent())[0]).toMatchObject({
    requested: "a/m1",
    failed: "a/m1",
    reason: "rateLimit",
    answered: "a/m2",
  })
  // While it rests, the next request goes to the fallback at once.
  asked.length = 0
  await post(ask())
  expect(asked).toEqual(["m2"])
})

test("a spent quota is not retried, and each one in a row rests longer", async () => {
  await reset({ "a/m1": ["a/m2"] })
  answers = { m1: status(402, "insufficient credits"), m2: ok("ok") }
  expect((await post(ask())).status).toBe(200)
  expect(asked).toEqual(["m1", "m2"])
  const state = new FallbackState(db)
  const first = ((await state.restingUntil("a/m1")) ?? 0) - Date.now()
  expect(first).toBeGreaterThan(25 * 60_000)
  await state.rest(
    "a/m1",
    "usageLimit",
    { status: 402, type: "billing_error", message: "x" },
    defaultPolicy,
  )
  expect(((await state.restingUntil("a/m1")) ?? 0) - Date.now()).toBeGreaterThan(100 * 60_000)
})

test("Retry-After sets the rest", async () => {
  await reset({ "a/m1": ["a/m2"] })
  answers = { m1: status(429, "slow down", { "retry-after": "120" }), m2: ok("ok") }
  await post(ask())
  // A wait over ten seconds is not retried here: the chain moves on.
  expect(asked).toEqual(["m1", "m2"])
  const left = ((await new FallbackState(db).restingUntil("a/m1")) ?? 0) - Date.now()
  expect(left).toBeGreaterThan(100_000)
  expect(left).toBeLessThanOrEqual(120_000)
})

test("a stream that fails before any of its answer falls back; the caller sees one clean answer", async () => {
  await reset({ "a/m1": ["a/m2"] })
  answers = {
    m1: sse([{ error: { message: "upstream overloaded", code: "overloaded" } }]),
    m2: sse([delta("hello from m2"), stop, "[DONE]"]),
  }
  const answered = await post(ask("a/m1", { stream: true }))
  expect(answered.status).toBe(200)
  const text = await answered.text()
  expect(text).toContain("hello from m2")
  expect(text).not.toContain("event: error")
  expect(asked.filter((one) => one === "m2")).toHaveLength(1)
})

test("once any of the answer has gone out, nothing switches", async () => {
  await reset({ "a/m1": ["a/m2"] })
  answers = {
    m1: sse([delta("half an answer"), { error: { message: "broke" } }]),
    m2: ok("never"),
  }
  const answered = await post(ask("a/m1", { stream: true }))
  const text = await answered.text()
  expect(text).toContain("half an answer")
  expect(text).toContain("event: error")
  expect(asked).toEqual(["m1"])
})

test("a failure the policy leaves out goes to the caller as it is", async () => {
  await reset(
    { "a/m1": ["a/m2"] },
    { ...defaultPolicy, triggers: { ...defaultPolicy.triggers, rateLimit: false } },
  )
  answers = { m1: status(429), m2: ok("never") }
  const answered = await post(ask())
  expect(answered.status).toBe(429)
  expect(asked.includes("m2")).toBe(false)
  // A bad request never walks the chain.
  await reset({ "a/m1": ["a/m2"] })
  asked.length = 0
  answers = { m1: status(400, "bad field"), m2: ok("never") }
  expect((await post(ask())).status).toBe(400)
  expect(asked).toEqual(["m1"])
})

test("every model failing answers the last failure, and the walk is recorded", async () => {
  await reset({ "a/m1": ["a/m2", "a/m3"] }, { ...defaultPolicy, retries: 0 })
  answers = { m1: status(503), m2: status(503), m3: status(503) }
  const answered = await post(ask())
  expect(answered.status).toBe(529)
  expect(asked).toEqual(["m1", "m2", "m3"])
  expect((await new FallbackState(db).recent())[0]).toMatchObject({
    requested: "a/m1",
    answered: null,
  })
})

test("when everything rests, the one whose rest ends soonest is asked", async () => {
  await reset({ "a/m1": ["a/m2"] })
  const state = new FallbackState(db)
  const failure = { status: 503, type: "overloaded_error", message: "x" }
  await state.rest("a/m1", "overloaded", { ...failure, retryAfter: "600" }, defaultPolicy)
  await state.rest("a/m2", "overloaded", { ...failure, retryAfter: "60" }, defaultPolicy)
  expect(await state.plan("a/m1")).toEqual(["a/m2"])
})

test("stay keeps a session on the fallback that answered; saving the chains starts afresh", async () => {
  await reset({ "a/m1": ["a/m2"] }, { ...defaultPolicy, afterwards: "stay", retries: 0 })
  answers = { m1: status(503), m2: ok("ok") }
  await post(ask())
  // m1 is well again and has stopped resting, yet the session stays on m2.
  await new FallbackState(db).answered("a/m1")
  answers = { m1: ok("m1"), m2: ok("m2") }
  asked.length = 0
  await post(ask())
  expect(asked).toEqual(["m2"])
  await reset({ "a/m1": ["a/m2"] }, { ...defaultPolicy, afterwards: "stay" })
  asked.length = 0
  await post(ask())
  expect(asked).toEqual(["m1"])
})

test("a subscription model in a chain is handed to a session that can take it, and skipped otherwise", async () => {
  await reset({ "a/m1": ["claude/opus", "a/m2"] }, { ...defaultPolicy, retries: 0 })
  answers = { m1: status(503), m2: ok("from m2") }
  const handed = await post(ask(), { "x-throne-can-hand-off": "1" })
  expect(handed.status).toBe(409)
  expect(handed.headers.get("x-throne-fallback-to")).toBe("claude-opus-5-5")
  await db.run("DELETE FROM kv WHERE key = 'fallback_rests'")
  asked.length = 0
  const skipped = await post(ask())
  expect(skipped.status).toBe(200)
  expect(asked).toEqual(["m1", "m2"])
})

test("a session whose subscription model failed starts its chain from there", async () => {
  await reset({ "claude/opus": ["a/m2"] })
  answers = { m2: ok("from m2") }
  const answered = await post(ask("claude/opus"), { "x-throne-failed": "usageLimit" })
  expect(answered.status).toBe(200)
  expect(asked).toEqual(["m2"])
  const state = new FallbackState(db)
  expect(await state.restingUntil("claude/opus")).toBeGreaterThan(Date.now())
  expect((await state.recent())[0]).toMatchObject({
    requested: "claude/opus",
    failed: "claude/opus",
    reason: "usageLimit",
    answered: "a/m2",
  })
})

test("triggers, and settings that are refused", async () => {
  expect(triggerOf({ status: 429, type: "rate_limit_error", message: "slow" })).toBe("rateLimit")
  expect(
    triggerOf({ status: 429, type: "rate_limit_error", message: "the Codex allowance is used up" }),
  ).toBe("usageLimit")
  expect(
    triggerOf({ status: 529, type: "overloaded_error", message: "x did not answer in time" }),
  ).toBe("stalled")
  expect(
    triggerOf({ status: 529, type: "overloaded_error", message: "x could not answer (503)" }),
  ).toBe("overloaded")
  expect(triggerOf({ status: 502, type: "authentication_error", message: "refused" })).toBe(
    "authRefused",
  )
  expect(
    triggerOf({ status: 400, type: "invalid_request_error", message: "prompt is too long" }),
  ).toBeNull()
  await expect(
    writeFallbacks(db, { policy: defaultPolicy, chains: { "a/m1": ["a/m2", "a/m2"] } }),
  ).rejects.toThrow(FallbackError)
  await expect(
    writeFallbacks(db, { policy: defaultPolicy, chains: { "a/m1": ["a/m1"] } }),
  ).rejects.toThrow(FallbackError)
  await expect(
    writeFallbacks(db, { policy: { ...defaultPolicy, retries: 9 }, chains: {} }),
  ).rejects.toThrow(FallbackError)
  await writeFallbacks(db, { policy: defaultPolicy, chains: { "a/m1": ["a/m2"], "a/m3": [] } })
  expect((await readFallbacks(db)).chains).toEqual({ "a/m1": ["a/m2"] })
})
