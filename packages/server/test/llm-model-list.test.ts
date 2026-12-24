import { expect, test } from "bun:test"
import {
  fetchModels,
  mergeModels,
  ModelListError,
  modelsUrl,
  parseModels,
  refreshProvider,
  refreshStatus,
  scrub,
} from "../src/llm/model-list.ts"
import { listProviders, saveProviders } from "../src/llm/providers.ts"
import { memoryStore } from "../src/store.ts"

const secret = "sk-live-0123456789abcdefSECRET"
const key = async () => secret

const provider = {
  name: "refuseless",
  api: "openai-chat" as const,
  baseUrl: "https://api.refuseless.com/v1",
  key: "env:REFUSELESS_KEY",
  models: [],
}

test("the list's address follows each API's convention", () => {
  expect(modelsUrl({ api: "openai-chat", baseUrl: "https://x.test/v1/" })).toBe(
    "https://x.test/v1/models",
  )
  expect(modelsUrl({ api: "anthropic", baseUrl: "https://api.anthropic.com" })).toBe(
    "https://api.anthropic.com/v1/models",
  )
  expect(modelsUrl({ api: "anthropic", baseUrl: "https://x.test/v1" })).toBe(
    "https://x.test/v1/models",
  )
})

test("an OpenAI list and an Anthropic page are read as models, odd entries skipped", () => {
  expect(
    parseModels({
      object: "list",
      data: [
        { id: "glm-5.3", context_length: 200_000, top_provider: { max_completion_tokens: 8192 } },
        { id: "has space" },
        { name: "no id" },
        { id: "deepseek-v4.1-flash-fast" },
      ],
    }),
  ).toEqual({
    models: [
      { id: "glm-5.3", contextWindow: 200_000, maxOutputTokens: 8192 },
      { id: "deepseek-v4.1-flash-fast" },
    ],
  })
  expect(
    parseModels({ data: [{ id: "claude-x", type: "model" }], has_more: true, last_id: "claude-x" }),
  ).toEqual({ models: [{ id: "claude-x" }], next: "claude-x" })
  expect(() => parseModels({ error: "nope" })).toThrow(ModelListError)
})

test("a fetch sends the key the way the API wants it, and pages Anthropic's list", async () => {
  const seen: Array<{ url: string; auth: string | null; xkey: string | null }> = []
  const fake = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    seen.push({ url, auth: headers.get("authorization"), xkey: headers.get("x-api-key") })
    const after = new URL(url).searchParams.get("after_id")
    return Response.json(
      after === null
        ? { data: [{ id: "a" }, { id: "b" }], has_more: true, last_id: "b" }
        : { data: [{ id: "b" }, { id: "c" }], has_more: false },
    )
  }
  const models = await fetchModels(
    { ...provider, api: "anthropic", baseUrl: "https://api.anthropic.com" },
    { fetch: fake, key },
  )
  expect(models.map((one) => one.id)).toEqual(["a", "b", "c"])
  expect(seen[0]).toEqual({
    url: "https://api.anthropic.com/v1/models",
    auth: null,
    xkey: secret,
  })
  expect(seen[1]?.url).toContain("after_id=b")
  await fetchModels(provider, {
    fetch: async (url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${secret}`)
      expect(url).toBe("https://api.refuseless.com/v1/models")
      return Response.json({ data: [] })
    },
    key,
  })
})

test("a refused or missing list says why, never with the key in it", async () => {
  const echo = async () =>
    new Response(`invalid key ${secret}; Authorization: Bearer ${secret}`, { status: 401 })
  const refused = await fetchModels(provider, { fetch: echo, key }).catch((error) => error)
  expect(refused).toBeInstanceOf(ModelListError)
  expect(refused.message).toContain("401")
  expect(refused.message).not.toContain(secret)
  const missing = await fetchModels(provider, {
    fetch: async () => new Response("", { status: 404 }),
    key,
  }).catch((error) => error)
  expect(missing.message).toContain("by hand")
  const down = await fetchModels(provider, {
    fetch: async () => {
      throw new Error(`connect ECONNREFUSED with ${secret}`)
    },
    key,
  }).catch((error) => error)
  expect(down.message).toContain("could not be reached")
  expect(down.message).not.toContain(secret)
  expect(scrub("token sk-abcdefghijklmnop here")).not.toContain("sk-abcdefghijklmnop")
})

test("a merge adds new models, keeps what throne knew, and marks the missing as gone", () => {
  const now = new Date("2026-11-29T04:00:00Z")
  const merged = mergeModels(
    [
      { id: "kept", contextWindow: 128_000, reasoning: true },
      { id: "dropped" },
      { id: "back", gone: true },
    ],
    [{ id: "kept", contextWindow: 999 }, { id: "back" }, { id: "fresh", contextWindow: 64_000 }],
    now,
  )
  expect(merged).toEqual([
    { id: "kept", contextWindow: 128_000, reasoning: true },
    { id: "dropped", gone: true },
    { id: "back" },
    { id: "fresh", contextWindow: 64_000, addedAt: now.toISOString() },
  ])
})

test("a refresh saves the merge and notes when; a failure keeps the list and notes why", async () => {
  const store = await memoryStore()
  await saveProviders(store, [{ ...provider, models: [{ id: "old" }] }])
  const now = new Date("2026-11-29T04:00:00Z")
  await refreshProvider(store, "refuseless", {
    fetch: async () => Response.json({ data: [{ id: "new-one" }] }),
    key,
    now,
  })
  expect((await listProviders(store))[0]?.models).toEqual([
    { id: "old", gone: true },
    { id: "new-one", addedAt: now.toISOString() },
  ])
  expect((await refreshStatus(store)).refuseless?.error).toBeUndefined()
  await refreshProvider(store, "refuseless", {
    fetch: async () => new Response("down", { status: 503 }),
    key,
  }).catch(() => undefined)
  expect((await listProviders(store))[0]?.models.map((one) => one.id)).toEqual(["old", "new-one"])
  expect((await refreshStatus(store)).refuseless?.error).toContain("503")
  expect(JSON.stringify(await refreshStatus(store))).not.toContain(secret)
  await store.close()
})
