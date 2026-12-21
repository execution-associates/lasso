import { expect, test } from "bun:test"
import { post, Throttled, TooLarge, verify } from "../src/gateway/events/egress.ts"
import { verify as authentic } from "../src/gateway/events/signature.ts"
import { receiver } from "./events-receiver.ts"

const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`
const previous = `whsec_${Buffer.alloc(32, 8).toString("base64")}`
const signal = new AbortController().signal
const grant = (url: string, owner = "user", expires = Date.now() + 60_000) =>
  verify(url, owner, "sub_1", secret, expires, signal)
const deliver = (url: string, body: unknown = { data: "ø" }) =>
  post(url, "sub_1", "msg_example", [secret, previous], body, signal)

test("TLS: signed single-flight challenges scoped to principal, URL and grant; dual signatures bind the exact body", async () => {
  const requests: {
    host: string | null
    id: string | null
    current?: string
    old?: string
    tampered?: string
    challenge?: string
  }[] = []
  await receiver(
    async (request) => {
      const bytes = Buffer.from(await request.arrayBuffer())
      const { challenge } = JSON.parse(bytes.toString())
      requests.push({
        host: request.headers.get("host"),
        id: request.headers.get("X-MCP-Subscription-Id"),
        current: authentic(secret, request.headers, bytes),
        old: authentic(previous, request.headers, bytes),
        tampered: authentic(secret, request.headers, Buffer.concat([bytes, Buffer.from(" ")])),
        challenge,
      })
      return Response.json({ challenge })
    },
    async (url) => {
      await Promise.all([grant(url), grant(url)])
      await grant(url)
      await grant(url, "other")
      await grant(url + "?new", "user", Date.now() - 1)
      await grant(url + "?new")
      await deliver(url)
      expect(requests).toHaveLength(5)
      for (const req of requests) {
        expect(req.host).toBe(new URL(url).host)
        expect(req.id).toBe("sub_1")
        expect(req.tampered).toBeUndefined()
      }
      const challenges = requests.slice(0, 4)
      for (const req of challenges) {
        expect(req.current).toMatch(/^msg_verification_[\w-]+$/)
        expect(req.old).toBeUndefined()
        expect(req.challenge).toMatch(/^[\w-]{43}$/)
      }
      expect(new Set(challenges.map((req) => req.challenge)).size).toBe(4)
      expect(requests.at(-1)).toMatchObject({ current: "msg_example", old: "msg_example" })
    },
  )
})

test("DNS rebinding, mixed answers, special ranges and misleading literal URLs never reach the receiver", async () => {
  let hits = 0
  let answers = ["2606:4700:4700::1111"]
  await receiver(
    async (request) => {
      hits++
      return Response.json(await request.json())
    },
    async (url) => {
      await grant(url)
      for (const ip of [
        "127.0.0.1",
        "10.2.3.4",
        "169.254.169.254",
        "192.0.2.1",
        "::1",
        "fc00::1",
        "fe80::1",
        "::ffff:8.8.8.8",
        "3fff::12",
        "64:ff9b:1::a",
      ]) {
        answers = ["8.8.8.8", ip]
        await expect(deliver(url)).rejects.toMatchObject({
          code: -32027,
          data: { reason: "connection_refused" },
        })
      }
      answers = ["192.168.1.1"]
      await expect(deliver(url)).rejects.toMatchObject({ code: -32027 })
      for (const literal of ["https://0x7f000001/", "https://[::ffff:127.0.0.1]/"]) {
        await expect(deliver(literal)).rejects.toMatchObject({ code: -32027 })
      }
      for (const invalid of [
        url.replace("https:", "http:"),
        url + "#",
        url.replace("//", "//user@"),
        url.replace("//", "//@"),
      ]) {
        await expect(grant(invalid)).rejects.toMatchObject({ code: -32602 })
      }
      expect(hits).toBe(1)
    },
    async () => answers,
  )
})

test("TLS: no redirect, echo replay, overlong challenge or response disclosure; oversized deliveries abandoned", async () => {
  let hits = 0
  let replay = ""
  await receiver(
    async (request) => {
      hits++
      if (hits === 1) return Response.redirect(request.url + "/redirect", 307)
      if (hits === 2) {
        replay = ((await request.json()) as { challenge: string }).challenge
        return Response.json({ challenge: replay, padding: "x".repeat(4096) })
      }
      if (hits === 3) return Response.json({ challenge: replay })
      if (hits === 4) return new Response("sensitive", { status: 503 })
      return new Response(null, { status: 413 })
    },
    async (url) => {
      for (let i = 0; i < 3; i++) {
        await expect(grant(url)).rejects.toMatchObject({
          code: -32027,
          data: { reason: "challenge_failed" },
        })
      }
      await expect(deliver(url)).rejects.toMatchObject({
        code: -32027,
        message: "Callback endpoint error",
        data: { reason: "http_5xx" },
      })
      await expect(deliver(url)).rejects.toBeInstanceOf(TooLarge)
      await expect(deliver(url, "ø".repeat(131072))).rejects.toBeInstanceOf(TooLarge)
      expect(hits).toBe(5)
    },
  )
})

test("TLS: certificate must authenticate the original hostname", async () => {
  let hits = 0
  await receiver(
    async () => {
      hits++
      return new Response(null)
    },
    async (url) => {
      await expect(deliver(url.replace("receiver.", "other."))).rejects.toMatchObject({
        code: -32027,
        data: { reason: "tls_error" },
      })
      expect(hits).toBe(0)
    },
  )
})

test("cancelling in DNS prevents a late answer from opening a socket", async () => {
  const dns = Promise.withResolvers<string[]>()
  let hits = 0
  await receiver(
    async () => {
      hits++
      return new Response(null)
    },
    async (url) => {
      const controller = new AbortController()
      const pending = post(url, "sub_1", "msg_example", [secret], {}, controller.signal)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ code: -32027, data: { reason: "timeout" } })
      dns.resolve(["8.8.8.8"])
      await deliver(url)
      expect(hits).toBe(1)
    },
    () => dns.promise,
  )
})

test("challenges and deliveries share a rolling per-host rate limit across paths", async () => {
  let hits = 0
  await receiver(
    async () => {
      hits++
      return new Response(null)
    },
    async (url) => {
      const pending = Array.from({ length: 10 }, (_, i) => deliver(url + "/" + i))
      await expect(deliver(url)).rejects.toBeInstanceOf(Throttled)
      await expect(grant(url)).rejects.toMatchObject({ code: -32025, data: { max: 10 } })
      await Promise.all(pending)
      expect(hits).toBe(10)
    },
  )
})
