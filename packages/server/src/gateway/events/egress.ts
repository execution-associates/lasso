import { AsyncLocalStorage } from "node:async_hooks"
import { timingSafeEqual } from "node:crypto"
import { lookup } from "node:dns/promises"
import { request } from "node:https"
import { isIP } from "node:net"
import { checkServerIdentity } from "node:tls"
import ipaddr from "ipaddr.js"
import { RpcError } from "../protocol.ts"
import { nonce } from "./model.ts"
import { sign } from "./signature.ts"

export class TooLarge extends Error {}
export class Throttled extends Error {}

interface TestReceiver {
  resolve: (host: string) => Promise<string[]>
  connect: (address: string) => { address: string; port: number; ca: string }
}

function state(adapter?: TestReceiver) {
  return {
    adapter,
    flights: new Map<string, Promise<void>>(),
    verified: new Map<string, number>(),
    attempts: new Map<string, number[]>(),
    sweep: 0,
  }
}

const live = state()
const fixtures = new AsyncLocalStorage<typeof live>()

// Tests exercise the real TLS client against a loopback fixture. Only the socket
// destination and test CA change, after checking every answer from the resolver.
export function withTestReceiver<T>(adapter: TestReceiver, run: () => Promise<T>): Promise<T> {
  if (process.env.NODE_ENV !== "test") throw new Error("Test receiver outside tests")
  return fixtures.run(state(adapter), run)
}

const limit = 10
function charge(host: string) {
  const cache = fixtures.getStore() ?? live
  const now = Date.now()
  if (cache.sweep <= now) {
    for (const [key, expires] of cache.verified) if (expires <= now) cache.verified.delete(key)
    for (const [key, times] of cache.attempts)
      if (times.at(-1)! <= now - 1000) cache.attempts.delete(key)
    cache.sweep = now + 60_000
  }
  const times = cache.attempts.get(host) ?? []
  while (times.length && times[0]! <= now - 1000) times.shift()
  if (times.length >= limit) throw new Throttled()
  times.push(now)
  cache.attempts.set(host, times)
}

const globalV6 = ipaddr.IPv6.parse("2000::")
const documentation = ipaddr.IPv6.parse("3fff::")
function routable(address: string) {
  if (!isIP(address) || address.includes("%")) return false
  const ip = ipaddr.parse(address)
  if (ip.range() !== "unicast") return false
  // ipaddr.js 2.2 predates RFC 9637. Restrict IPv6 to allocated global
  // unicast space as well: e.g. local-use NAT64 is not a public destination.
  return !(ip instanceof ipaddr.IPv6) || (ip.match(globalV6, 3) && !ip.match(documentation, 20))
}

type Failure =
  | "connection_refused"
  | "timeout"
  | "tls_error"
  | "http_4xx"
  | "http_5xx"
  | "challenge_failed"
function failure(reason: Failure) {
  return new RpcError(-32027, "Callback endpoint error", { reason })
}

function endpoint(url: string) {
  if (
    !/^https:\/\/[^/?#@]+(?:[/?]|$)/i.test(url) ||
    /[\\#\s\p{Cc}]/u.test(url) ||
    !URL.canParse(url)
  )
    throw new RpcError(-32602, "Invalid callback URL")
  return new URL(url)
}

function echoed(data: Buffer, challenge: string) {
  try {
    const value: unknown = JSON.parse(data.toString()).challenge
    if (typeof value !== "string") return false
    const bytes = Buffer.from(value)
    return bytes.length === challenge.length && timingSafeEqual(bytes, Buffer.from(challenge))
  } catch {
    return false
  }
}

async function send(
  url: string,
  subscriptionId: string,
  messageId: string,
  secrets: string[],
  body: unknown,
  signal: AbortSignal,
  challenge?: string,
) {
  const dest = endpoint(url)
  const host = dest.hostname.replace(/^\[|\]$/g, "")
  const bytes = Buffer.from(JSON.stringify(body))
  if (bytes.length > 256 * 1024) throw new TooLarge()
  const adapter = fixtures.getStore()?.adapter
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
  const stop = Promise.withResolvers<never>()
  const cancel = () => stop.reject(failure("timeout"))
  deadline.addEventListener("abort", cancel, { once: true })
  try {
    deadline.throwIfAborted()
    const addresses = isIP(host)
      ? [host]
      : await Promise.race([
          adapter
            ? adapter.resolve(host)
            : lookup(host, { all: true }).then((rows) => rows.map((row) => row.address)),
          stop.promise,
        ])
    if (!addresses.length || !addresses.every(routable)) throw failure("connection_refused")
    deadline.throwIfAborted()
    charge(host.replace(/\.$/, ""))
    const chosen = addresses[0]!
    const fixture = adapter?.connect(chosen)
    const address = fixture?.address ?? chosen
    const timestamp = String(Math.floor(Date.now() / 1000))
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const req = request(
      {
        // Dial the literal even on runtimes which bypass custom lookup. Never
        // reuse an earlier connection or use the IP as the DNS TLS identity.
        hostname: address,
        lookup: (_name, _options, done) => done(null, address, isIP(address)),
        port: fixture?.port ?? (dest.port || 443),
        servername: isIP(host) ? "" : host,
        checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
        rejectUnauthorized: true,
        ca: fixture?.ca,
        agent: false,
        signal: deadline,
        method: "POST",
        path: dest.pathname + dest.search,
        headers: {
          Host: dest.host,
          Connection: "close",
          "Content-Type": "application/json",
          "Content-Length": bytes.length,
          "X-MCP-Subscription-Id": subscriptionId,
          "webhook-id": messageId,
          "webhook-timestamp": timestamp,
          "webhook-signature": secrets
            .map((key) => sign(key, messageId, timestamp, bytes))
            .join(" "),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status < 200 || status >= 300 || !challenge) {
          if (status >= 200 && status < 300) resolve()
          else if (challenge) reject(failure("challenge_failed"))
          else if (status === 413) reject(new TooLarge())
          else
            reject(
              failure(status >= 500 ? "http_5xx" : status >= 400 ? "http_4xx" : "challenge_failed"),
            )
          res.destroy()
          return
        }
        const data = Buffer.allocUnsafe(4096)
        let size = 0
        res.on("error", reject)
        res.on("data", (chunk: Buffer) => {
          if (size + chunk.length > data.length) {
            reject(failure("challenge_failed"))
            res.destroy()
          } else size += chunk.copy(data, size)
        })
        res.on("end", () => {
          if (echoed(data.subarray(0, size), challenge)) resolve()
          else reject(failure("challenge_failed"))
        })
      },
    )
    req.on("error", reject)
    req.end(bytes)
    await Promise.race([promise, stop.promise])
  } catch (error) {
    if (error instanceof RpcError || error instanceof TooLarge || error instanceof Throttled)
      throw error
    const code = (error as NodeJS.ErrnoException)?.code ?? ""
    if (deadline.aborted || code === "ETIMEDOUT") throw failure("timeout")
    if (/TLS|SSL|CERT|ISSUER|SELF_SIGNED|VERIFY/.test(code)) throw failure("tls_error")
    throw failure("connection_refused")
  } finally {
    deadline.removeEventListener("abort", cancel)
  }
}

export function post(
  url: string,
  subscriptionId: string,
  messageId: string,
  secrets: string[],
  body: unknown,
  signal: AbortSignal,
): Promise<void> {
  return send(url, subscriptionId, messageId, secrets, body, signal)
}

export async function verify(
  url: string,
  principal: string,
  id: string,
  secret: string,
  expires: number,
  signal: AbortSignal,
): Promise<void> {
  const cache = fixtures.getStore() ?? live
  const key = JSON.stringify([principal, url])
  if ((cache.verified.get(key) ?? 0) > Date.now()) return
  const pending = cache.flights.get(key)
  if (pending) return pending
  const challenge = nonce()
  const flight = send(
    url,
    id,
    `msg_verification_${nonce()}`,
    [secret],
    { type: "verification", challenge },
    signal,
    challenge,
  )
    .then(() => {
      cache.verified.set(key, expires)
    })
    .catch((error) => {
      if (error instanceof Throttled)
        throw new RpcError(-32025, "Callback rate limit", {
          limit: "deliveriesPerSecond",
          max: limit,
        })
      throw error
    })
    .finally(() => {
      cache.flights.delete(key)
    })
  cache.flights.set(key, flight)
  return flight
}
