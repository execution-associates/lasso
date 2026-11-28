// Run with: claude plugin test next/mod
// The chain walk, with `send` standing for a step's `next`.
import { describe, expect, test } from "claude-code/testing"
import { type Failure, chainFor, classify, fallbackChain, sameModel, walk } from "./chain"

type Chunk = { kind: string; text?: string; stopReason?: string | null }
type Result = { stopReason: string | null; answer: string }
type Script = { fail?: Failure | null; throws?: boolean; partial?: boolean; stopReason?: string }

/** One step over `chain`: each model answers as its script says (a model with none answers). */
async function step(
  chain: string[],
  scripts: Record<string, Script>,
  { start = 0, aborted = false } = {},
) {
  const asked: { model: string; canFall: boolean }[] = []
  const chunks: Chunk[] = []
  const notes: string[] = []
  let index = start
  let result: Result | undefined
  let error: unknown
  const gen = walk<Chunk, Result>({
    chain,
    start,
    send: async function* (a) {
      asked.push(a)
      const s = scripts[a.model] ?? {}
      yield { kind: "engine" }
      if (s.partial) yield { kind: "text", text: "half" }
      if (s.throws) throw new Error(`${a.model} failed`)
      if (s.fail !== undefined || s.partial) return { stopReason: null, answer: "" }
      yield { kind: "text", text: `from ${a.model}` }
      yield { kind: "stop", stopReason: s.stopReason ?? "end_turn" }
      return { stopReason: s.stopReason ?? "end_turn", answer: `from ${a.model}` }
    },
    isContent: (c) => c.kind === "text" || (c.kind === "stop" && c.stopReason != null),
    isResponse: (r) => r != null && r.stopReason != null,
    failureOf: (a) => scripts[a.model]?.fail ?? null,
    isAborted: () => aborted,
    onFallback: (from, to, why, i) => {
      index = i
      notes.push(`${to} (${from} ${why})`)
    },
  })
  try {
    for (;;) {
      const n = await gen.next()
      if (n.done) {
        result = n.value
        break
      }
      chunks.push(n.value)
    }
  } catch (e) {
    error = e
  }
  return {
    asked: asked.map((a) => a.model),
    canFall: asked.map((a) => a.canFall),
    chunks,
    notes,
    index,
    result,
    error,
  }
}

const f = (status: number, message = ""): Failure => ({ status, message })
const CHAIN = ["claude-fable-5-2", "claude-opus-5-5", "deepseek/deepseek-v4-flash"]

describe("which failures fall through", () => {
  for (const [status, why] of [
    [529, "overloaded"],
    [429, "rate-limited"],
    [500, "HTTP 500"],
    [502, "HTTP 502"],
    [503, "HTTP 503"],
    [0, "unreachable"],
    [408, "timed out"],
    [404, "not served"],
    [403, "not served"],
  ] as const) {
    test(`HTTP ${status} moves on (${why})`, () => {
      expect(classify(f(status))).toEqual({ fallThrough: true, why })
    })
  }
  for (const status of [400, 401, 413, 422]) {
    test(`HTTP ${status} does not move on`, () => {
      expect(classify(f(status)).fallThrough).toBe(false)
    })
  }
  test("a context-length error never moves on, whatever its status", () => {
    expect(classify(f(400, "prompt is too long: 250000 tokens > 200000 maximum")).fallThrough).toBe(
      false,
    )
    expect(
      classify(f(500, "This model's maximum context length is 131072 tokens")).fallThrough,
    ).toBe(false)
    expect(classify(f(503, "context_length_exceeded")).fallThrough).toBe(false)
  })
  test("a failure nobody recorded does not move on", () => {
    expect(classify(null).fallThrough).toBe(false)
  })
})

describe("the walk", () => {
  test("the first choice answers: one request, nothing noted", async () => {
    const r = await step(CHAIN, {})
    expect(r.asked).toEqual(["claude-fable-5-2"])
    expect(r.canFall).toEqual([true])
    expect(r.notes).toEqual([])
    expect(r.chunks).toEqual([
      { kind: "engine" },
      { kind: "text", text: "from claude-fable-5-2" },
      { kind: "stop", stopReason: "end_turn" },
    ])
    expect(r.result?.answer).toBe("from claude-fable-5-2")
  })

  test("an overloaded first choice: the same step on the next model, one note, nothing of the failed attempt shown", async () => {
    const r = await step(CHAIN, { "claude-fable-5-2": { fail: f(529) } })
    expect(r.asked).toEqual(["claude-fable-5-2", "claude-opus-5-5"])
    expect(r.notes).toEqual(["claude-opus-5-5 (claude-fable-5-2 overloaded)"])
    expect(r.index).toBe(1)
    expect(r.chunks).toEqual([
      { kind: "engine" },
      { kind: "text", text: "from claude-opus-5-5" },
      { kind: "stop", stopReason: "end_turn" },
    ])
    expect(r.result?.answer).toBe("from claude-opus-5-5")
  })

  test("a request that throws moves on the same way", async () => {
    const r = await step(CHAIN, { "claude-fable-5-2": { throws: true, fail: f(0) } })
    expect(r.asked).toEqual(["claude-fable-5-2", "claude-opus-5-5"])
    expect(r.error).toBe(undefined)
  })

  test("every model fails: each asked once, in order, and the last failure stands", async () => {
    const r = await step(CHAIN, {
      "claude-fable-5-2": { fail: f(529) },
      "claude-opus-5-5": { fail: f(429) },
      "deepseek/deepseek-v4-flash": { fail: f(503) },
    })
    expect(r.asked).toEqual(CHAIN)
    expect(r.canFall).toEqual([true, true, false])
    expect(r.notes.length).toBe(2)
    expect(r.result).toEqual({ stopReason: null, answer: "" })
    expect(r.chunks).toEqual([{ kind: "engine" }])
  })

  test("a model listed twice is still asked once", async () => {
    // config parsing removes repeats; the walk asks each position once and never goes back
    const r = await step(["a/x", "b/y"], { "a/x": { fail: f(500) }, "b/y": { fail: f(500) } })
    expect(r.asked).toEqual(["a/x", "b/y"])
  })

  test("a last model that throws rethrows", async () => {
    const r = await step(["a/x"], { "a/x": { throws: true, fail: f(529) } })
    expect(r.asked).toEqual(["a/x"])
    expect((r.error as Error).message).toBe("a/x failed")
  })

  for (const [name, script] of [
    ["a context-length error", { fail: f(400, "prompt is too long") }],
    ["a malformed request", { fail: f(400) }],
    ["a failed login", { fail: f(401) }],
    ["a failure nobody recorded", { fail: null }],
  ] as const) {
    test(`${name} stops the walk on the model that gave it`, async () => {
      const r = await step(CHAIN, { "claude-fable-5-2": script })
      expect(r.asked).toEqual(["claude-fable-5-2"])
      expect(r.notes).toEqual([])
      expect(r.result?.stopReason).toBe(null)
    })
  }

  test("a user abort is never retried, even on an error that would fall through", async () => {
    const r = await step(CHAIN, { "claude-fable-5-2": { fail: f(529) } }, { aborted: true })
    expect(r.asked).toEqual(["claude-fable-5-2"])
    expect(r.notes).toEqual([])
  })

  test("a content refusal is a response, not a failure", async () => {
    const r = await step(CHAIN, { "claude-fable-5-2": { stopReason: "refusal" } })
    expect(r.asked).toEqual(["claude-fable-5-2"])
    expect(r.result?.stopReason).toBe("refusal")
  })

  test("a response cut after it showed text is not asked again elsewhere", async () => {
    const r = await step(CHAIN, { "claude-fable-5-2": { partial: true, fail: f(529) } })
    expect(r.asked).toEqual(["claude-fable-5-2"])
    expect(r.chunks).toEqual([{ kind: "engine" }, { kind: "text", text: "half" }])
  })

  test("a later step of the turn starts where the turn fell to; the next turn starts over", async () => {
    const first = await step(CHAIN, { "claude-fable-5-2": { fail: f(529) } })
    expect(first.index).toBe(1)
    const later = await step(
      CHAIN,
      { "claude-fable-5-2": { fail: f(529) } },
      { start: first.index },
    )
    expect(later.asked).toEqual(["claude-opus-5-5"])
    expect(later.notes).toEqual([])
    const nextTurn = await step(CHAIN, {}, { start: 0 })
    expect(nextTurn.asked).toEqual(["claude-fable-5-2"])
  })

  test("a start past the end is the last model", async () => {
    const r = await step(["a/x", "b/y"], {}, { start: 9 })
    expect(r.asked).toEqual(["b/y"])
  })
})

describe("the chain a step walks: its own model first, then the profile's fallbacks", () => {
  const profile = {
    session: ["claude-fable-5-2", "claude-opus-5-5", "deepseek/v4"],
    subagent: ["claude-sonnet-5-5", "kimi/k2"],
    fast: ["claude-haiku-5-5", "deepseek/v4"],
  }
  const none = { session: [], subagent: [], fast: [] }

  test("a model outside the chain falls through the whole chain from its start", () => {
    expect(fallbackChain("claude-haiku-5-5", profile.session)).toEqual([
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-opus-5-5",
      "deepseek/v4",
    ])
  })
  test("a model inside the chain falls through the entries after it only", () => {
    expect(fallbackChain("claude-fable-5-2", profile.session)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "deepseek/v4",
    ])
    expect(fallbackChain("claude-opus-5-5", profile.session)).toEqual([
      "claude-opus-5-5",
      "deepseek/v4",
    ])
    expect(fallbackChain("deepseek/v4", profile.session)).toEqual(["deepseek/v4"])
  })
  test("the engine's resolved id is found in the chain under the entry's spelling, and asked as the engine spelled it", () => {
    expect(fallbackChain("claude-opus-5-5-20260301", profile.session)).toEqual([
      "claude-opus-5-5-20260301",
      "deepseek/v4",
    ])
    expect(fallbackChain("claude-haiku-5-5-20260101", ["opus", "haiku", "deepseek/v4"])).toEqual([
      "claude-haiku-5-5-20260101",
      "deepseek/v4",
    ])
  })
  test("no model is asked twice", () => {
    expect(
      fallbackChain("claude-haiku-5-5", ["a/x", "claude-haiku-5-5", "a/x", "a/x", "haiku", "b/y"]),
    ).toEqual(["claude-haiku-5-5", "a/x", "b/y"])
    expect(fallbackChain("m", ["a/x", "a/x", "b/y"])).toEqual(["m", "a/x", "b/y"])
  })
  test("no profile (or `none`): the model alone", () => {
    expect(fallbackChain("claude-haiku-5-5", [])).toEqual(["claude-haiku-5-5"])
    expect(chainFor(none, { model: "claude-haiku-5-5" })).toEqual(["claude-haiku-5-5"])
    expect(chainFor(none, { agentId: "a1", model: "deepseek/v4" })).toEqual(["deepseek/v4"])
  })
  test("the main loop uses the session chain; every subagent the subagent chain, a lasso agent's model first", () => {
    expect(chainFor(profile, { model: "claude-haiku-5-5" })).toEqual([
      "claude-haiku-5-5",
      "claude-fable-5-2",
      "claude-opus-5-5",
      "deepseek/v4",
    ])
    expect(chainFor(profile, { agentId: "a1", model: "deepseek/v4" })).toEqual([
      "deepseek/v4",
      "claude-sonnet-5-5",
      "kimi/k2",
    ])
    expect(chainFor(profile, { agentId: "a2", model: "claude-sonnet-5-5" })).toEqual([
      "claude-sonnet-5-5",
      "kimi/k2",
    ])
    expect(chainFor(profile, { agentId: "a3", model: "kimi/k2" })).toEqual(["kimi/k2"])
  })
  test("walked: the first request is the step's own model, then the chain in order, then back to its own at the next turn", async () => {
    const chain = fallbackChain("claude-haiku-5-5", profile.session)
    const ok = await step(chain, {})
    expect(ok.asked).toEqual(["claude-haiku-5-5"])
    const down = await step(chain, {
      "claude-haiku-5-5": { fail: f(529) },
      "claude-fable-5-2": { fail: f(429) },
    })
    expect(down.asked).toEqual(["claude-haiku-5-5", "claude-fable-5-2", "claude-opus-5-5"])
    expect(down.notes).toEqual([
      "claude-fable-5-2 (claude-haiku-5-5 overloaded)",
      "claude-opus-5-5 (claude-fable-5-2 rate-limited)",
    ])
    expect((await step(chain, {}, { start: 0 })).asked).toEqual(["claude-haiku-5-5"])
    const inside = await step(fallbackChain("claude-opus-5-5", profile.session), {
      "claude-opus-5-5": { fail: f(503) },
    })
    expect(inside.asked).toEqual(["claude-opus-5-5", "deepseek/v4"])
  })
})

describe("matching a request's model to the chain entry that asked for it", () => {
  test("exact, dated, aliased and suffixed ids", () => {
    expect(sameModel("deepseek/v4", "deepseek/v4")).toBe(true)
    expect(sameModel("claude-opus-5-5", "claude-opus-5-5-20260301")).toBe(true)
    expect(sameModel("haiku", "claude-haiku-5-5-20260101")).toBe(true)
    expect(sameModel("claude-fable-5-2[1m]", "claude-fable-5-2")).toBe(true)
    expect(sameModel("claude-opus-5-5", "claude-sonnet-5-5")).toBe(false)
    expect(sameModel("deepseek/v4", "deepseek/v4-flash")).toBe(false)
  })
})
