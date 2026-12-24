import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import {
  findModel,
  forgetKeys,
  keyLifeMs,
  listProviders,
  ProviderError,
  providerKey,
  saveProviders,
} from "../src/llm/providers.ts"
import { parseSse, sseFrame } from "../src/llm/sse.ts"
import { memoryStore } from "../src/store.ts"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const good = {
  name: "refuseless",
  baseUrl: "https://api.refuseless.com/v1/",
  api: "openai-chat",
  key: "op://Agents/Some Item/credential",
  headers: { "X-Title": "throne" },
  models: [
    {
      id: "deepseek-v4.1-flash-fast",
      contextWindow: 128_000,
      maxOutputTokens: 8192,
      reasoning: true,
      reasoningEfforts: ["off", "low", "high", "max"],
    },
    { id: "glm-5" },
  ],
}

test("providers are saved whole, listed as saved, and found by <provider>/<model>", async () => {
  const db = await fresh()
  expect(await listProviders(db)).toEqual([])
  const saved = await saveProviders(db, [
    good,
    {
      ...good,
      name: "local",
      baseUrl: "http://127.0.0.1:11434/v1",
      key: "env:LOCAL_KEY",
      headers: undefined,
    },
  ])
  expect(saved[0]).toEqual({ ...good, baseUrl: "https://api.refuseless.com/v1" })
  expect(saved[1]).not.toHaveProperty("headers")
  expect(await listProviders(db)).toEqual(saved)
  // Only the reference is stored.
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'providers'")
  expect(JSON.parse(row?.value ?? "[]")).toEqual(saved)

  expect(findModel(saved, "refuseless/glm-5")?.model.id).toBe("glm-5")
  expect(findModel(saved, "local/deepseek-v4.1-flash-fast")?.provider.name).toBe("local")
  expect(findModel(saved, "refuseless/nope")).toBeUndefined()
  expect(findModel(saved, "glm-5")).toBeUndefined()
  expect(findModel(saved, "/glm-5")).toBeUndefined()

  await saveProviders(db, [])
  expect(await listProviders(db)).toEqual([])
  // A row this version cannot read serves nothing.
  await db.run("UPDATE kv SET value = '{\"not\":\"a list\"}' WHERE key = 'providers'")
  expect(await listProviders(db)).toEqual([])
})

test("what saveProviders refuses, in plain words", async () => {
  const db = await fresh()
  const refuses = async (input: unknown, message: RegExp) => {
    let thrown: unknown
    try {
      await saveProviders(db, input)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(ProviderError)
    expect((thrown as Error).message).toMatch(message)
  }
  await refuses({}, /the providers are a list/)
  await refuses([null], /a provider is an object/)
  for (const name of ["", "Refuseless", "-x", "a b", "a/b", "x".repeat(32), 7]) {
    await refuses([{ ...good, name }], /not a provider name/)
  }
  await refuses([good, good], /two providers share a name/)
  await refuses([{ ...good, baseUrl: "not a url" }], /refuseless's base URL is not a URL/)
  await refuses(
    [{ ...good, baseUrl: "http://api.refuseless.com/v1" }],
    /https, or http on loopback/,
  )
  await refuses([{ ...good, baseUrl: "ftp://127.0.0.1/v1" }], /https, or http on loopback/)
  await refuses([{ ...good, baseUrl: "https://user:pass@api.example.com/v1" }], /no credentials/)
  await refuses(
    [{ ...good, baseUrl: "https://api.example.com/v1?key=abc" }],
    /no credentials, query/,
  )
  await refuses([{ ...good, api: "openai-responses" }], /"openai-chat" or "anthropic"/)
  // A key is a reference. A literal would be stored, so it is refused.
  for (const key of [
    "sk-live-abcdef",
    "",
    "op://vault/item",
    "env:not a name",
    "fnox:KEY",
    undefined,
  ]) {
    await refuses([{ ...good, key }], /key is a reference/)
  }
  await refuses([{ ...good, headers: ["x"] }], /headers are names and values/)
  await refuses([{ ...good, headers: { "X Bad": "1" } }], /is not a header/)
  await refuses([{ ...good, headers: { "X-Ok": "a\r\nInjected: 1" } }], /is not a header/)
  for (const header of ["Authorization", "x-api-key", "Cookie", "Host"]) {
    await refuses([{ ...good, headers: { [header]: "1" } }], /one throne sets itself/)
  }
  await refuses([{ ...good, models: {} }], /models are a list/)
  await refuses([{ ...good, models: [{ id: "" }] }], /model whose id/)
  await refuses([{ ...good, models: [{ id: "has space" }] }], /model whose id/)
  await refuses([{ ...good, models: [{ id: "a" }, { id: "a" }] }], /lists a model twice/)
  await refuses(
    [{ ...good, models: [{ id: "a", contextWindow: -1 }] }],
    /context window is a whole number/,
  )
  await refuses(
    [{ ...good, models: [{ id: "a", maxOutputTokens: 1.5 }] }],
    /output limit is a whole number/,
  )
  await refuses(
    [{ ...good, models: [{ id: "a", reasoning: "yes" }] }],
    /reasoning is true or false/,
  )
  await refuses(
    [{ ...good, models: [{ id: "a", reasoningEfforts: "high" }] }],
    /reasoning efforts are a list/,
  )
  await refuses(
    [{ ...good, models: [{ id: "a", reasoningEfforts: ["HIGH!"] }] }],
    /reasoning efforts are a list/,
  )
  // Nothing was saved along the way, and an error never quotes a key someone typed in.
  expect(await listProviders(db)).toEqual([])
  try {
    await saveProviders(db, [{ ...good, key: "sk-live-abcdef" }])
  } catch (error) {
    expect((error as Error).message).not.toContain("sk-live-abcdef")
  }
})

test("a key is resolved through its reference and held for ten minutes at most", async () => {
  forgetKeys()
  const [provider] = await saveProviders(await fresh(), [
    { ...good, key: "env:PROVIDERS_TEST_KEY" },
  ])
  if (!provider) throw new Error("no provider")
  let reads = 0
  const resolve = async () => {
    reads += 1
    return ` key-${reads}\n`
  }
  expect(await providerKey(provider, 1000, resolve)).toBe("key-1")
  expect(await providerKey(provider, 1000 + keyLifeMs - 1, resolve)).toBe("key-1")
  expect(await providerKey(provider, 1000 + keyLifeMs, resolve)).toBe("key-2")
  // A changed reference is not answered from the old one's value.
  expect(await providerKey({ ...provider, key: "env:OTHER" }, 1000 + keyLifeMs, resolve)).toBe(
    "key-3",
  )
  forgetKeys(provider.name)
  expect(await providerKey(provider, 1000 + keyLifeMs, resolve)).toBe("key-4")
  expect(keyLifeMs).toBe(600_000)
  forgetKeys()
  await expect(providerKey(provider, 0, async () => "  ")).rejects.toBeInstanceOf(ProviderError)
  // Something that is not a reference is never used as a key.
  await expect(providerKey({ ...provider, key: "sk-literal" }, 0, resolve)).rejects.toBeInstanceOf(
    ProviderError,
  )
})

const stream = (parts: ReadonlyArray<string>): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    },
  })

test("server-sent events are read whatever way the bytes are cut", async () => {
  const read = async (parts: ReadonlyArray<string>) => {
    const out = []
    for await (const event of parseSse(stream(parts))) out.push(event)
    return out
  }
  const text =
    ': a comment\n\nevent: message_start\ndata: {"a":1}\n\ndata: one\ndata: two\r\n\r\ndata:nospace\n\nid: 7\nretry: 5\n\ndata: [DONE]'
  const want = [
    { event: "message_start", data: '{"a":1}' },
    { event: undefined, data: "one\ntwo" },
    { event: undefined, data: "nospace" },
    { event: undefined, data: "[DONE]" },
  ]
  expect(await read([text])).toEqual(want)
  expect(await read([...text])).toEqual(want)
  // A multi-byte character split across two reads.
  const bytes = new TextEncoder().encode("data: café \u{1F600}\n\n")
  const halves = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, 10))
      controller.enqueue(bytes.slice(10, 13))
      controller.enqueue(bytes.slice(13))
      controller.close()
    },
  })
  const got = []
  for await (const event of parseSse(halves)) got.push(event.data)
  expect(got).toEqual(["café \u{1F600}"])
  expect(await read([])).toEqual([])
  expect(sseFrame("ping", { type: "ping" })).toBe('event: ping\ndata: {"type":"ping"}\n\n')
})
