import { expect, test } from "bun:test"
import { runAction } from "../src/actions.ts"
import { decisionActions } from "../src/decisions/actions.ts"
import { Decisions, validModel } from "../src/decisions/decide.ts"
import { badQuestions, type DecisionModel, type Questions } from "../src/decisions/model.ts"
import { badDecision, type Decision, decideItem } from "../src/decisions/rules.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { owner } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"

const questions: Questions = {
  urgent: {
    type: "noul",
    instructions: "Is it urgent?",
    criteria: { true: "Today", false: "Later" },
  },
  kind: { type: "choice", instructions: "Which?", criteria: { bill: "Money", chat: "Talk" } },
  weight: { type: "score", instructions: "How much?", criteria: ["None", "Some", "Much"] },
}
const answers = {
  urgent: { type: "noul", noul: 0.9 },
  kind: {
    type: "choice",
    choice: "bill",
    probabilities: { bill: 0.8, chat: 0.2 },
    confidence: 0.6,
  },
  weight: { type: "score", score: 1.7, confidence: 0.4 },
}
const account = "a".repeat(32)
const models: Record<string, DecisionModel> = {
  jev: { name: "jev", provider: "typesafe", model: "jev-latest", key: "env:K" },
  clef: { name: "clef", provider: "cloudflare", model: "clef-2", key: "env:K", account },
  gemini: { name: "gemini", provider: "google", model: "gemini-decision-2", key: "env:K" },
  own: {
    name: "own",
    provider: "systemone",
    model: "m",
    key: "secret:K",
    url: "http://127.0.0.1:9/x",
  },
}

interface Seen {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}
async function world(replies: Array<() => Response | Promise<Response>>) {
  const db = await memoryStore()
  const seen: Seen[] = []
  const fake = (async (url: string, init: RequestInit) => {
    seen.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    })
    return (replies.length > 1 ? replies.shift()! : replies[0]!)()
  }) as unknown as typeof fetch
  const decisions = new Decisions(db, async () => "the-key", fake)
  await decisions.save({ models: Object.values(models), default: "jev" })
  return { db, seen, decisions }
}

test("one question goes to each provider in its own words and comes back in ours", async () => {
  const usage = { input_tokens: 7, output_tokens: 0 }
  const cases = [
    ["jev", "https://api.typesafe.ai/v1/systemone", { model: "jev-1.16.0", answers, usage }],
    [
      "clef",
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/cloudflare/clef-2`,
      { success: true, result: { model: "clef-2", answers, usage } },
    ],
    [
      "gemini",
      "https://generativelanguage.googleapis.com/v1beta/decisions",
      { answers, usage: { total_input_tokens: 7 } },
    ],
  ] as const
  for (const [name, url, reply] of cases) {
    const { db, seen, decisions } = await world([() => Response.json(reply)])
    const got = await decisions.decide({ model: name, state: { a: 1 }, questions })
    expect(got).toMatchObject({ answers, input_tokens: 7 })
    expect(seen[0]!.url).toBe(url)
    const { headers, body } = seen[0]!
    if (name === "gemini") {
      expect(headers["x-goog-api-key"]).toBe("the-key")
      expect(headers.authorization).toBeUndefined()
      expect(body).toMatchObject({
        input: '{"a":1}',
        questions: {
          urgent: { criteria: { true_description: "Today", false_description: "Later" } },
          kind: questions.kind,
        },
      })
    } else {
      expect(headers.authorization).toBe("Bearer the-key")
      expect(body).toMatchObject({ state: { a: 1 }, questions })
    }
    await db.close()
  }
})

test("a missing, odd or late answer is an error, never half an answer", async () => {
  const bad = [
    { answers: { ...answers, urgent: undefined } },
    { answers: { ...answers, urgent: { noul: 7 } } },
    { answers: { ...answers, kind: { choice: "constructor" } } },
    { nothing: true },
  ]
  for (const reply of bad) {
    const { db, decisions } = await world([() => Response.json(reply)])
    await expect(decisions.decide({ state: "x", questions })).rejects.toThrow(/^jev: /)
    await db.close()
  }
})

test("a busy provider is asked again, a refusal is not, and no error holds the key", async () => {
  const busy = () => new Response("busy", { status: 503 })
  const one = await world([busy, () => Response.json({ answers })])
  await one.decisions.decide({ state: "x", questions })
  expect(one.seen).toHaveLength(2)
  await one.db.close()
  const two = await world([() => Response.json({ detail: "bad key the-end" }, { status: 401 })])
  const error = await two.decisions.decide({ state: "x", questions }).catch((e: Error) => e)
  expect(String(error)).toContain("HTTP 401: bad key")
  expect(String(error)).not.toContain("the-key")
  expect(two.seen).toHaveLength(1)
  await two.db.close()
})

test("models are kept with references to their keys, never keys", async () => {
  for (const wrong of [
    { ...models.jev!, key: "sk-live-123" },
    { ...models.jev!, name: "Jev!" },
    { ...models.clef!, account: "x" },
    { ...models.own!, url: "http://example.org" },
    // What is in throne's environment does not go to an address someone gives.
    { ...models.own!, key: "env:HOME", url: "https://example.org/x" },
    { ...models.own!, url: "https://u:p@example.org" },
    { ...models.jev!, timeout_ms: 1 },
  ])
    expect(() => validModel(wrong)).toThrow()
  const { db, decisions } = await world([() => Response.json({ answers })])
  const moved: Array<string | null> = []
  const call = (principal: string | undefined, name: string, args: object) =>
    gatewayContext.run({ ...owner, ...(principal ? { principal } : {}) }, async () =>
      runAction(
        decisionActions({
          decisions,
          moved: async (names) => moved.push(...names),
          wait: () => 0,
        }).find((tool) => tool.name === name)!,
        args as never,
      ),
    )
  await expect(
    call("bot:ops", "set_decision_models", { models: [], default: null }),
  ).rejects.toMatchObject({ status: 403 })
  expect(await call("bot:ops", "decide", { state: "x", questions })).toMatchObject({ answers })
  // One change at a time, and those a change gives another model are told of.
  await Promise.all([
    call(undefined, "change_decision_models", { remove: "clef" }),
    call(undefined, "change_decision_models", { remove: "own" }),
  ])
  expect((await decisions.settings()).models.map((one) => one.name)).toEqual(["jev", "gemini"])
  expect(moved).toEqual([])
  await call(undefined, "change_decision_models", { default: "gemini" })
  expect(moved).toEqual([null])
  await expect(
    call(undefined, "change_decision_models", { add: models.jev }),
  ).rejects.toMatchObject({ status: 422 })
  await call(undefined, "set_decision_models", {
    models: [{ ...models.jev, model: "jev-1.16.0" }, models.gemini],
    default: "gemini",
  })
  expect(moved).toEqual([null, "jev"])
  // Taken away and another put in its place is another model too.
  await call(undefined, "change_decision_models", { remove: "gemini" })
  await call(undefined, "change_decision_models", { remove: "jev" })
  moved.length = 0
  await call(undefined, "change_decision_models", { add: { ...models.gemini, name: "jev" } })
  expect(moved.toSorted()).toEqual([null, "jev"].toSorted())
  await db.close()
})

test("questions are checked against what the provider takes", () => {
  const many = Object.fromEntries(
    Array.from({ length: 65 }, (_, i) => [`q${i}`, questions.urgent!]),
  )
  expect(badQuestions(many, "cloudflare")).toContain("at most 64")
  expect(badQuestions(many, "google")).toBeUndefined()
  expect(
    badQuestions({ x: { type: "score", instructions: "?", criteria: ["one"] } }, "typesafe"),
  ).toContain("levels")
  expect(badQuestions({}, "typesafe")).toBeDefined()
})

const decision: Decision = {
  model: null,
  questions,
  context: "",
  rules: [
    {
      name: "VIP",
      item: [{ field: "facts.vip", op: "is", value: "true" }],
      outcome: "deliver",
    },
    { name: "Bills", answers: [{ question: "kind", is: ["bill"] }], outcome: "digest" },
    {
      answers: [
        { question: "urgent", at_least: 0.5 },
        { question: "weight", at_least: 1, confidence_at_most: 0.5 },
      ],
      outcome: "deliver",
    },
  ],
  otherwise: "log",
}
const decided = (given: object) => ({
  model: "m",
  answers: { ...answers, ...given } as never,
  input_tokens: 1,
  ms: 1,
})

test("the first rule that holds decides, and a plain one costs nothing", async () => {
  let asked = 0
  const ask = (given: object) => async () => {
    asked++
    return decided(given)
  }
  const item = { text: "x" }
  expect(await decideItem({ ...item, facts: { vip: true } }, decision, ask({}))).toEqual({
    outcome: "deliver",
    rule: "VIP",
  })
  expect(asked).toBe(0)
  expect(await decideItem(item, decision, ask({}))).toMatchObject({
    outcome: "digest",
    rule: "Bills",
  })
  const chat = { kind: { type: "choice", choice: "chat" } }
  expect(await decideItem(item, decision, ask(chat))).toMatchObject({
    outcome: "deliver",
    rule: "rule 3",
  })
  expect(
    await decideItem(item, decision, ask({ ...chat, urgent: { type: "noul", noul: 0.1 } })),
  ).toMatchObject({ outcome: "log", rule: null })
  expect(asked).toBe(3)
})

test("what cannot be judged is delivered, and says so", async () => {
  const verdict = await decideItem({ text: "x" }, decision, async () => {
    throw new Error("jev: it took too long")
  })
  expect(verdict).toEqual({
    outcome: "deliver",
    rule: null,
    unclassified: "jev: it took too long",
  })
})

test("a decision that could not work is refused as it is made", () => {
  const rule = (answer: object) =>
    badDecision({ ...decision, rules: [{ answers: [answer as never], outcome: "log" }] })
  expect(badDecision(decision)).toBeUndefined()
  expect(rule({ question: "nope", at_least: 1 })).toContain("no question")
  expect(rule({ question: "kind", at_least: 1 })).toContain("a choice")
  expect(rule({ question: "kind", is: ["other"] })).toContain("not an option")
  expect(rule({ question: "urgent", is: ["yes"] })).toContain("a number")
  expect(rule({ question: "urgent" })).toContain("nothing")
  expect(rule({ question: "urgent", confidence_at_most: 0.5 })).toContain("near 0.5")
  expect(
    badDecision({
      ...decision,
      rules: [{ item: [{ field: "header:Authorization", op: "exists" }], outcome: "log" }],
    }),
  ).toContain("not kept")
  expect(badDecision({ ...decision, rules: [{ outcome: "log" }] })).toContain("looks at nothing")
})

test("a rule on how sure it is, not told, is no answer", async () => {
  const unsure: Decision = {
    ...decision,
    rules: [{ answers: [{ question: "kind", confidence_at_most: 0.5 }], outcome: "deliver" }],
  }
  const verdict = await decideItem({ text: "x" }, unsure, async () =>
    decided({ kind: { type: "choice", choice: "bill" } }),
  )
  expect(verdict).toMatchObject({ outcome: "deliver", rule: null })
  expect(verdict.unclassified).toContain("how sure")
})

test("a key that cannot be read is asked for once a while, and never repeated by an error", async () => {
  const db = await memoryStore()
  let read = 0
  const away = new Decisions(db, async () => {
    read++
    throw new Error("1Password is locked")
  })
  await away.save({ models: [models.jev!], default: null })
  for (let i = 0; i < 5; i++)
    await expect(away.decide({ state: "x", questions })).rejects.toThrow(/locked/)
  expect(read).toBe(1)
  const echo = new Decisions(
    db,
    async () => "s3cret-key",
    (async () =>
      new Response("you sent s3cret-key \ud83d", { status: 400 })) as unknown as typeof fetch,
  )
  const error = await echo.decide({ state: "x", questions }).catch((e: Error) => e)
  expect(String(error)).not.toContain("s3cret-key")
  expect(String(error)).toContain("[key]")
  await db.close()
})
