import { expect, test } from "bun:test"
import { gatewayRelay } from "../src/llm/relay.ts"

interface Seen {
  method: string
  path: string
  headers: Record<string, string>
  body: string
}

const call = async (tool: ReturnType<typeof gatewayRelay>, args: Record<string, unknown>) =>
  JSON.parse(await tool.run(args))

test("a request is carried to the gateway with nothing of the caller's but its body, and answered whole", async () => {
  const seen: Seen[] = []
  const tool = gatewayRelay(async (request, path) => {
    seen.push({
      method: request.method,
      path,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    })
    return new Response("event: message_start\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream", "content-length": "22" },
    })
  })
  const body = JSON.stringify({ model: "codex/gpt-6.3-astra", messages: [] })
  const answered = await call(tool, {
    path: "/v1/messages?beta=true",
    body,
    hand_off: true,
    // What a caller might add is not the gateway's to see.
    authorization: "Bearer private",
    session: { id: "s" },
  })
  expect(answered).toEqual({
    id: answered.id,
    done: true,
    status: 200,
    headers: { "content-type": "text/event-stream" },
    text: "event: message_start\n\n",
  })
  expect(seen).toEqual([
    {
      method: "POST",
      path: "/v1/messages?beta=true",
      headers: { "content-type": "application/json", "x-throne-can-hand-off": "1" },
      body,
    },
  ])
  // An answer lost on the way can be asked for again, until nobody does.
  expect(await call(tool, { id: answered.id })).toEqual(answered)
  const models = await call(tool, { path: "/v1/models" })
  expect(models.done).toBe(true)
  expect(seen[1]).toEqual({ method: "GET", path: "/v1/models", headers: {}, body: "" })
})

test("a slow answer is waited for in short calls, by its id", async () => {
  let release!: (response: Response) => void
  const tool = gatewayRelay(
    () =>
      new Promise<Response>((resolve) => {
        release = resolve
      }),
  )
  const first = await call(tool, { path: "/v1/messages", body: "{}", wait_seconds: 0.01 })
  expect(first).toEqual({ id: first.id, done: false })
  expect(await call(tool, { id: first.id, wait_seconds: 0.01 })).toEqual({
    id: first.id,
    done: false,
  })
  release(new Response("late", { status: 429, headers: { "retry-after": "3" } }))
  expect(await call(tool, { id: first.id, wait_seconds: 5 })).toMatchObject({
    done: true,
    status: 429,
    headers: { "retry-after": "3" },
    text: "late",
  })
})

test("a request nobody asks after is stopped; only the gateway's paths are carried; a failure is an answer", async () => {
  let stopped = false
  const tool = gatewayRelay(
    (request) =>
      new Promise<Response>((_, reject) => {
        request.signal.addEventListener("abort", () => {
          stopped = true
          reject(new Error("aborted"))
        })
      }),
    { idleMs: 10, limit: 1 },
  )
  const first = await call(tool, { path: "/v1/messages", body: "{}", wait_seconds: 0.01 })
  await expect(tool.run({ path: "/v1/messages", body: "{}" })).rejects.toThrow("too many")
  await Bun.sleep(40)
  expect(stopped).toBe(true)
  await expect(tool.run({ id: first.id })).rejects.toThrow("no model request")
  for (const path of ["/v1/fallbacks", "/../api/terminals", "http://elsewhere/v1/messages", ""]) {
    await expect(tool.run({ path })).rejects.toThrow("path is")
  }
  await expect(tool.run({ path: "/v1/messages", body: { model: "x" } })).rejects.toThrow("as text")
  const broken = gatewayRelay(async () => {
    throw new Error("boom")
  })
  expect(await call(broken, { path: "/v1/models" })).toMatchObject({ done: true, status: 502 })
})
