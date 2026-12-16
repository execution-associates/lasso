import { expect, test } from "bun:test"
import { LlmService, llmHealth, sessionGateway } from "../src/llm-service.ts"

const answering = (status: number, text: string) =>
  (async () => new Response(text, { status })) as unknown as typeof fetch

test("lasso llm is used only while its own health answer comes back", async () => {
  const url = "http://127.0.0.1:8381"
  const up = new LlmService(url, answering(200, llmHealth))
  expect(up.current()).toBeUndefined()
  expect(await up.check()).toBe(true)
  expect(up.current()).toBe(url)

  // Another server on the port is not the gateway.
  expect(await new LlmService(url, answering(200, "ok")).check()).toBe(false)
  expect(await new LlmService(url, answering(502, llmHealth)).check()).toBe(false)
  const refused = new LlmService(url, (async () => {
    throw new Error("connection refused")
  }) as unknown as typeof fetch)
  expect(await refused.check()).toBe(false)
  expect(refused.current()).toBeUndefined()
})

test("a session goes to lasso llm while it answers, else to lasso's own gateway, and nowhere where lasso serves none", () => {
  const own = "http://127.0.0.1:8290/llm"
  expect(sessionGateway(own, "http://127.0.0.1:8381")).toBe("http://127.0.0.1:8381/llm")
  expect(sessionGateway(own, undefined)).toBe(own)
  expect(sessionGateway(undefined, "http://127.0.0.1:8381")).toBeUndefined()
})
