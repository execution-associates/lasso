// A job webhook's signature checks (jobs/hook.ts), against the vectors the
// Standard Webhooks spec and GitHub's docs publish, its limit, and how long it
// waits for a throne still starting. The journeys (e2e/jobs.ts, e2e/bot.ts)
// cover the requests themselves, one sent right after a restart among them.
import { expect, test } from "bun:test"
import {
  HookLimiter,
  type HookDeps,
  serveBotJobHook,
  serveJobHook,
  signedHeaders,
  verifyGithub,
  verifyStandard,
} from "../src/jobs/hook.ts"
import { JobRunner } from "../src/jobs/runner.ts"

const bytes = (text: string) => new TextEncoder().encode(text)

// standard-webhooks/standard-webhooks, libraries' shared test case.
const standard = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
}

const standardHeaders = (signature: string, timestamp = standard.timestamp) =>
  new Headers({
    "webhook-id": standard.id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
  })

test("a Standard Webhooks signature matches the spec's vector, among several, within five minutes", () => {
  const at = standard.timestamp * 1000
  const body = bytes(standard.body)
  expect(verifyStandard(standard.secret, standardHeaders(standard.signature), body, at)).toEqual({
    ok: true,
    delivery: standard.id,
  })
  // Several signatures, space-separated (a key rotation): any one matching is enough.
  const several = `v1,bm90IHRoaXMgb25l v1a,ignored ${standard.signature}`
  expect(verifyStandard(standard.secret, standardHeaders(several), body, at).ok).toBe(true)
  expect(
    verifyStandard(standard.secret, standardHeaders(standard.signature), body, at + 299_000).ok,
  ).toBe(true)

  const refused = (headers: Headers, payload = body, now = at) =>
    verifyStandard(standard.secret, headers, payload, now)
  expect(refused(standardHeaders(standard.signature), bytes('{"test": 2432232315}')).ok).toBe(false)
  expect(refused(standardHeaders("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OF=")).ok).toBe(false)
  expect(refused(standardHeaders(standard.signature), body, at + 301_000)).toEqual({
    ok: false,
    why: "webhook-timestamp is more than five minutes from now",
  })
  expect(refused(standardHeaders(standard.signature), body, at - 301_000).ok).toBe(false)
  // The timestamp is signed: moving it breaks the signature.
  expect(refused(standardHeaders(standard.signature, standard.timestamp + 1)).ok).toBe(false)
  expect(refused(new Headers({ "webhook-signature": standard.signature })).ok).toBe(false)
  // What throne's test send signs, it takes.
  const now = Date.now()
  const made = new Headers(signedHeaders("standard", standard.secret, body, "msg_x", now))
  expect(verifyStandard(standard.secret, made, body, now)).toEqual({ ok: true, delivery: "msg_x" })
})

test("a GitHub signature matches GitHub's documented example and nothing else", () => {
  const secret = "It's a Secret to Everybody"
  const body = bytes("Hello, World!")
  const signed = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17"
  const headers = (signature: string) =>
    new Headers({ "x-hub-signature-256": signature, "x-github-delivery": "72d3162e" })
  expect(verifyGithub(secret, headers(signed), body)).toEqual({ ok: true, delivery: "72d3162e" })
  expect(verifyGithub(secret, headers(signed), bytes("Hello, World?")).ok).toBe(false)
  expect(verifyGithub("another secret", headers(signed), body).ok).toBe(false)
  expect(verifyGithub(secret, headers(signed.slice(0, -1)), body).ok).toBe(false)
  expect(verifyGithub(secret, headers(signed.replace("sha256=", "sha1=")), body).ok).toBe(false)
  expect(verifyGithub(secret, new Headers(), body).ok).toBe(false)
  const made = new Headers(signedHeaders("github", secret, body, "d-1"))
  expect(verifyGithub(secret, made, body)).toEqual({ ok: true, delivery: "d-1" })
})

test("a trigger's limit lets its burst through, then one a second, each trigger its own", () => {
  let now = 0
  const limiter = new HookLimiter({ perMinute: 60, burst: 3 }, () => now)
  expect([1, 2, 3].map(() => limiter.take("a"))).toEqual([0, 0, 0])
  expect(limiter.take("a")).toBe(1)
  expect(limiter.take("b")).toBe(0)
  now += 1000
  expect(limiter.take("a")).toBe(0)
  expect(limiter.take("a")).toBe(1)
})

test("a webhook on a throne still starting waits for its runs to start, and past its bound answers 503", async () => {
  const runner = new JobRunner({} as never)
  // Started while it waits: it goes on at once.
  const waited = runner.ready(5_000)
  const at = Date.now()
  runner.control = {} as never
  expect(await waited).toBe(true)
  expect(Date.now() - at).toBeLessThan(1_000)
  expect(await runner.ready(0)).toBe(true)

  const down = new JobRunner({} as never)
  const trigger = { id: "trg_x", job_id: "job_x" }
  const deps = {
    store: { botWebhook: async () => trigger },
    runner: down,
    limiter: new HookLimiter(),
    readyMs: 50,
  } as unknown as HookDeps
  const answer = await serveBotJobHook(
    new Request("http://throne/hooks/bots/echo/tide", {
      method: "POST",
      headers: { authorization: "Bearer k" },
      body: "{}",
    }),
    new URL("http://throne/hooks/bots/echo/tide"),
    deps,
  )
  expect(answer?.status).toBe(503)
  expect(answer?.headers.get("retry-after")).toBe("30")
})

test("requests that prove nothing are limited apart from the webhook's senders", async () => {
  let started = 0
  const trigger = { id: "trg_x", job_id: "job_x", auth: "bearer" }
  const deps = {
    store: {
      hook: async () => ({ trigger }),
      opens: (_: unknown, key: string) => key === "right",
      fired: async () => {},
    },
    runner: {
      ready: async () => true,
      startRun: async () => ({ id: `run_${++started}`, n: started }),
    },
    limiter: new HookLimiter({ perMinute: 60, burst: 3 }, () => 0),
  } as unknown as HookDeps
  const call = async (key?: string) =>
    (
      await serveJobHook(
        new Request("http://throne/hooks/jobs/trg_x", {
          method: "POST",
          headers: key ? { authorization: `Bearer ${key}` } : {},
          body: "{}",
        }),
        "trg_x",
        deps,
      )
    ).status
  const flood = []
  for (let i = 0; i < 10; i += 1) flood.push(await call(i % 2 ? "wrong" : undefined))
  expect(flood).toEqual([401, 401, 401, 429, 429, 429, 429, 429, 429, 429])
  expect([await call("right"), await call("right"), await call("right")]).toEqual([202, 202, 202])
  // Its senders have a limit of their own.
  expect(await call("right")).toBe(429)
  expect(started).toBe(3)
})
