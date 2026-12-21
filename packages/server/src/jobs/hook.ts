// A job's webhook: `POST /hooks/jobs/<trigger>` starts its job with the
// request's body (JSON, else its text) as the run's input and answers
// `202 {run_id}`. Its trigger's auth kind says how a caller proves itself:
// `bearer`, the key in `authorization: Bearer`; `standard`, a Standard
// Webhooks signature (webhook-id, webhook-timestamp within five minutes,
// webhook-signature `v1,<base64 HMAC-SHA256 of "id.timestamp.body">`); or
// `github`, X-Hub-Signature-256 (`sha256=<hex HMAC-SHA256 of the body>`).
// A signed kind's delivery id (webhook-id, X-GitHub-Delivery) is kept a
// while in the database, so a replay is refused (409). Each trigger takes
// `hookRate` requests a minute, past a burst (429 with Retry-After), and
// a body up to `hookBodyCap` (413), cut off as it is read. A request that
// does not prove itself is counted apart, at the same rate: whoever only has
// the address cannot use up what the webhook's senders may send.
import { createHmac, timingSafeEqual } from "node:crypto"
import { sign } from "../gateway/events/signature.ts"
import type { JobRunner } from "./runner.ts"
import { JobError, type JobStore, type Trigger } from "./store.ts"

/** The most a webhook's body may be. */
export const hookBodyCap = 1 << 20

/** Requests a trigger takes: `perMinute` on average, `burst` at once. */
export const hookRate = { perMinute: 60, burst: 20 } as const

/** How far a Standard Webhooks timestamp may be from now. */
const toleranceSeconds = 5 * 60

/** How long a delivery's id is kept to refuse its replay. */
const keepDelivery = {
  // A replay past the timestamp's tolerance is refused for its timestamp.
  standard: 2 * toleranceSeconds * 1000,
  // GitHub's deliveries carry no time: their ids are kept a week.
  github: 7 * 86400_000,
} as const

/** What a webhook that started a run hands on: the run, and the body it was given. */
export interface HookStart {
  readonly trigger: Trigger
  readonly run_id: string
  readonly run_n: number
  /** The body as the run's input: its JSON, else its text, null when empty. */
  readonly input: unknown
  /** The signed delivery's id, when its kind has one. */
  readonly delivery: string | undefined
}

export interface HookDeps {
  readonly store: JobStore
  readonly runner: JobRunner
  readonly limiter: HookLimiter
  /**
   * Told of each run a webhook started, after it started (its answer is not
   * held for it, and what it throws is only logged). A bot job needs none:
   * its run itself hands the bot the body (bot-target.ts).
   */
  readonly started?: (start: HookStart) => void | Promise<void>
  readonly log?: (line: string) => void
  /** How long a webhook waits for runs to start on a lasso just started (`hookReadyMs`). */
  readonly readyMs?: number
}

/**
 * A webhook that reaches a lasso still starting waits this long for its runs
 * to start before it answers 503: a deploy's restart is shorter, so a sender
 * that never retries (GitHub) loses nothing to one.
 */
export const hookReadyMs = 30_000

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers })

/** A token bucket for each trigger, in this process. */
export class HookLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(
    private readonly rate: { perMinute: number; burst: number } = hookRate,
    private readonly now: () => number = Date.now,
  ) {}

  /** Takes one request for `id`: 0 when it may go, else the seconds until one may. */
  take(id: string): number {
    const now = this.now()
    const perMs = this.rate.perMinute / 60_000
    const was = this.buckets.get(id) ?? { tokens: this.rate.burst, at: now }
    const tokens = Math.min(this.rate.burst, was.tokens + (now - was.at) * perMs)
    if (tokens < 1) {
      this.buckets.set(id, { tokens, at: now })
      return Math.max(1, Math.ceil((1 - tokens) / perMs / 1000))
    }
    this.buckets.set(id, { tokens: tokens - 1, at: now })
    if (this.buckets.size > 10_000) this.forgetFull(now, perMs)
    return 0
  }

  private forgetFull(now: number, perMs: number) {
    for (const [id, one] of this.buckets) {
      if (one.tokens + (now - one.at) * perMs >= this.rate.burst) this.buckets.delete(id)
    }
  }
}

/** The body, read up to `cap` bytes; "too big" as soon as it is past it. */
export async function readCapped(
  request: Request,
  cap = hookBodyCap,
): Promise<Uint8Array | "too big"> {
  const length = request.headers.get("content-length")
  if (length !== null && Number(length) > cap) return "too big"
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > cap) {
      await reader.cancel().catch(() => undefined)
      return "too big"
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export type Verdict =
  | { readonly ok: true; readonly delivery: string }
  | { readonly ok: false; readonly why: string }

/** A Standard Webhooks request's signature checked against `secret` (whsec_…). */
export function verifyStandard(
  secret: string,
  headers: Headers,
  bytes: Uint8Array,
  now: number = Date.now(),
): Verdict {
  const id = headers.get("webhook-id") ?? ""
  const timestamp = headers.get("webhook-timestamp") ?? ""
  const signatures = headers.get("webhook-signature") ?? ""
  if (!/^[\x21-\x7e]{1,256}$/.test(id) || !/^\d{1,12}$/.test(timestamp) || signatures === "") {
    return { ok: false, why: "webhook-id, webhook-timestamp and webhook-signature are needed" }
  }
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > toleranceSeconds) {
    return { ok: false, why: "webhook-timestamp is more than five minutes from now" }
  }
  const expected = Buffer.from(sign(secret, id, timestamp, bytes))
  for (const one of signatures.split(" ")) {
    const given = Buffer.from(one)
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return { ok: true, delivery: id }
    }
  }
  return { ok: false, why: "no webhook-signature matches" }
}

/** A GitHub delivery's X-Hub-Signature-256 checked against its webhook's secret. */
export function verifyGithub(secret: string, headers: Headers, bytes: Uint8Array): Verdict {
  const given = headers.get("x-hub-signature-256") ?? ""
  if (!given.startsWith("sha256=")) return { ok: false, why: "X-Hub-Signature-256 is needed" }
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`)
  const got = Buffer.from(given.toLowerCase())
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) {
    return { ok: false, why: "X-Hub-Signature-256 does not match" }
  }
  return { ok: true, delivery: headers.get("x-github-delivery") ?? "" }
}

/** Signs a request as a webhook of `auth`'s kind would be sent: test_webhook's. */
export function signedHeaders(
  auth: "standard" | "github",
  secret: string,
  bytes: Uint8Array,
  delivery: string,
  now: number = Date.now(),
): Record<string, string> {
  if (auth === "github") {
    return {
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`,
      "x-github-delivery": delivery,
      "x-github-event": "ping",
    }
  }
  const timestamp = String(Math.floor(now / 1000))
  return {
    "webhook-id": delivery,
    "webhook-timestamp": timestamp,
    "webhook-signature": sign(secret, delivery, timestamp, bytes),
  }
}

const bearerOf = (request: Request) => {
  const header = request.headers.get("authorization") ?? ""
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : ""
}

/**
 * `POST /hooks/jobs/<trigger>`: checked as its trigger's auth kind says.
 * `vouched` is lasso's own test send of a bearer webhook (test_webhook),
 * whose key lasso keeps only as a hash: it goes the whole way but the key.
 */
export async function serveJobHook(
  request: Request,
  triggerId: string,
  deps: HookDeps,
  vouched = false,
): Promise<Response> {
  if (request.method !== "POST") return refuse(405, "POST only")
  const found = await deps.store.hook(triggerId)
  if (!found) return refuse(404, "no such webhook")
  const { trigger } = found
  const limited = (id: string) => {
    const wait = deps.limiter.take(id)
    return wait > 0
      ? refuse(429, "too many requests to this webhook", { "retry-after": String(wait) })
      : undefined
  }
  const unproven = (why: string) => limited(`unproven:${triggerId}`) ?? refuse(401, why)
  const needsKey = "authorization: Bearer <key> is needed, with this webhook's key"
  // A bearer key is checked before a byte of the body is read.
  if (trigger.auth === "bearer" && !vouched && !deps.store.opens(found, bearerOf(request))) {
    return unproven(needsKey)
  }
  const bytes = await readCapped(request)
  if (bytes === "too big") return refuse(413, `a body is at most ${hookBodyCap} bytes`)
  let delivery: string | undefined
  let verified: Verdict | undefined
  if (trigger.auth !== "bearer") {
    const secret = await deps.store.hookSecret(trigger.id)
    if (secret === undefined) return refuse(503, "this webhook's secret cannot be read")
    verified =
      trigger.auth === "standard"
        ? verifyStandard(secret, request.headers, bytes)
        : verifyGithub(secret, request.headers, bytes)
    if (!verified.ok) return unproven(verified.why)
  }
  const over = limited(triggerId)
  if (over) return over
  if (trigger.auth !== "bearer" && verified?.ok && verified.delivery !== "") {
    delivery = verified.delivery
    if (!(await deps.store.claimDelivery(trigger.id, delivery, keepDelivery[trigger.auth]))) {
      return refuse(409, `delivery ${delivery} was already taken: a replay`)
    }
  }
  return startFromHook(bytes, trigger, deps, delivery)
}

const botHookPath = /^\/hooks\/bots\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,64}$/
const chatHookPath = /^\/hooks\/jobs\/j_[A-Za-z0-9_-]{1,64}$/

/**
 * A bot job's earlier address, kept by a webhook trigger with config
 * `{legacy_path}` (store.legacyWebhook): `POST /hooks/bots/<bot>/<job>`,
 * keyed as its callers always sent it, a bearer token or `?key=`, or
 * `POST /hooks/jobs/<j_id>`, a bearer token. Answers nothing (undefined) when
 * no trigger answers that address with that key: chat answers it, 401.
 */
export async function serveBotJobHook(
  request: Request,
  url: URL,
  deps: HookDeps,
): Promise<Response | undefined> {
  if (request.method !== "POST") return undefined
  const legacy = botHookPath.test(url.pathname)
  if (!legacy && !chatHookPath.test(url.pathname)) return undefined
  const key = bearerOf(request) || (legacy ? (url.searchParams.get("key") ?? "") : "")
  if (key === "") return undefined
  const trigger = await deps.store.botWebhook(url.pathname, key)
  if (!trigger) return undefined
  const wait = deps.limiter.take(trigger.id)
  if (wait > 0) {
    return refuse(429, "too many requests to this webhook", { "retry-after": String(wait) })
  }
  const bytes = await readCapped(request)
  if (bytes === "too big") return refuse(413, `a body is at most ${hookBodyCap} bytes`)
  return startFromHook(bytes, trigger, deps, undefined)
}

/** The body as a run's input: its JSON, else its text; null when empty. */
export function hookInput(bytes: Uint8Array): unknown {
  const text = new TextDecoder().decode(bytes)
  if (text === "") return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function startFromHook(
  bytes: Uint8Array,
  trigger: Trigger,
  deps: HookDeps,
  delivery: string | undefined,
): Promise<Response> {
  const input = hookInput(bytes)
  if (!(await deps.runner.ready(deps.readyMs ?? hookReadyMs))) {
    if (delivery !== undefined) await deps.store.releaseDelivery(trigger.id, delivery)
    return refuse(503, "jobs are not running on this lasso yet", { "retry-after": "30" })
  }
  let run
  try {
    run = await deps.runner.startRun(trigger.job_id, {
      trigger_kind: "webhook",
      trigger_id: trigger.id,
      input,
    })
  } catch (error) {
    // Not started: the sender's retry of this delivery is no replay.
    if (delivery !== undefined) await deps.store.releaseDelivery(trigger.id, delivery)
    if (error instanceof JobError) return refuse(error.status, error.message)
    throw error
  }
  await deps.store.fired(trigger.id, Date.now())
  if (deps.started) {
    const log = deps.log ?? console.log
    void Promise.resolve()
      .then(() => deps.started!({ trigger, run_id: run.id, run_n: run.n, input, delivery }))
      .catch((error: unknown) =>
        log(`jobs: ${trigger.id}'s run ${run.id} was not handed on: ${error}`),
      )
  }
  return Response.json({ run_id: run.id, run: run.id, n: run.n }, { status: 202 })
}
