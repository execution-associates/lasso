import { afterAll, expect, test } from "bun:test"
import { passThrough, upstreamsFromEnv } from "../src/upstream.ts"

const seen: Array<{ path: string; auth: string | null; cookie: string | null; body: string }> = []
const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    seen.push({
      path: url.pathname + url.search,
      auth: request.headers.get("authorization"),
      cookie: request.headers.get("cookie"),
      body: await request.text(),
    })
    if (url.pathname === "/v1/missing") return new Response("no", { status: 404 })
    return Response.json({ ok: true }, { headers: { "set-cookie": "x=1", "x-secret": "leak" } })
  },
})
afterAll(() => fake.stop(true))

process.env.TEST_DOOR_TOKEN = "ga_test_token"
const doors = upstreamsFromEnv({
  LASSO_GATE_URL: `http://127.0.0.1:${fake.port}/v1/`,
  LASSO_GATE_TOKEN: "env:TEST_DOOR_TOKEN",
})

test("a door adds lasso's credential and passes only what it should", async () => {
  const answer = await passThrough(
    new Request("http://localhost/api/gate/threads?limit=5", {
      method: "POST",
      headers: {
        authorization: "Bearer the-browser's-own",
        cookie: "CF_Authorization=secret",
        "content-type": "application/json",
      },
      body: '{"text":"hi"}',
    }),
    doors,
  )
  expect(answer?.status).toBe(200)
  expect(await answer?.json()).toEqual({ ok: true })
  expect(answer?.headers.get("set-cookie")).toBeNull()
  expect(answer?.headers.get("x-secret")).toBeNull()
  expect(seen.at(-1)).toEqual({
    path: "/v1/threads?limit=5",
    auth: "Bearer ga_test_token",
    cookie: null,
    body: '{"text":"hi"}',
  })
})

test("the upstream's status comes through, other paths are not a door's", async () => {
  expect((await passThrough(new Request("http://localhost/api/gate/missing"), doors))?.status).toBe(
    404,
  )
  expect(await passThrough(new Request("http://localhost/api/fleet"), doors)).toBeUndefined()
  expect(await passThrough(new Request("http://localhost/api/gatex"), doors)).toBeUndefined()
})

test("a door that is not configured is absent, and one off loopback is refused", () => {
  expect(upstreamsFromEnv({ LASSO_GATE_URL: "http://127.0.0.1:1/v1" })).toEqual([])
  expect(
    upstreamsFromEnv({ LASSO_LASSO_CHAT_URL: "http://127.0.0.1:1/v1", LASSO_CHAT_TOKEN: "env:X" }),
  ).toEqual([])
  expect(() =>
    upstreamsFromEnv({ LASSO_GATE_URL: "https://example.com/admin", LASSO_GATE_TOKEN: "env:X" }),
  ).toThrow()
})

test("a credential that cannot be read is a 502 that names nothing", async () => {
  const broken = upstreamsFromEnv({
    LASSO_GATE_URL: `http://127.0.0.1:${fake.port}/v1`,
    LASSO_GATE_TOKEN: "env:NOT_SET_ANYWHERE",
  })
  const answer = await passThrough(new Request("http://localhost/api/gate/threads"), broken)
  expect(answer?.status).toBe(502)
  expect(await answer?.text()).not.toContain("NOT_SET_ANYWHERE")
})
