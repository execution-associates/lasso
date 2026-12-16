import { expect, test } from "bun:test"
import { LlmService, llmHealth, sessionGateway } from "../src/llm-service.ts"

const ours = llmHealth("postgresql://lasso@127.0.0.1:5432/lasso")

const answering = (status: number, text: string) =>
  (async () => new Response(text, { status })) as unknown as typeof fetch

test("lasso llm is used only while its own health answer comes back", async () => {
  const url = "http://127.0.0.1:8381"
  const up = new LlmService(url, answering(200, ours), ours)
  expect(up.current()).toBeUndefined()
  expect(await up.check()).toBe(true)
  expect(up.current()).toBe(url)

  // Another server on the port is not the gateway, nor is another lasso's gateway.
  expect(await new LlmService(url, answering(200, "ok"), ours).check()).toBe(false)
  const theirs = llmHealth("postgresql://lasso@127.0.0.1:5433/other")
  expect(theirs).not.toBe(ours)
  expect(await new LlmService(url, answering(200, theirs), ours).check()).toBe(false)
  expect(await new LlmService(url, answering(502, ours), ours).check()).toBe(false)
  const refused = new LlmService(
    url,
    (async () => {
      throw new Error("connection refused")
    }) as unknown as typeof fetch,
    ours,
  )
  expect(await refused.check()).toBe(false)
  expect(refused.current()).toBeUndefined()
})

test("a session goes to lasso llm while it answers, else to lasso's own gateway, and nowhere where lasso serves none", () => {
  const own = "http://127.0.0.1:8290/llm"
  expect(sessionGateway(own, "http://127.0.0.1:8381")).toBe("http://127.0.0.1:8381/llm")
  expect(sessionGateway(own, undefined)).toBe(own)
  expect(sessionGateway(undefined, "http://127.0.0.1:8381")).toBeUndefined()
})
