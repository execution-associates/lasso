/** Push: who is notified of what, when, and that a subscription's endpoint stays where it was put. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { type Harness, harness, openStream, world } from "./helpers.ts"

const LA = "America/Los_Angeles"
let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness({ vapidSubject: "mailto:ops@example.com" })
  w = world(h)
})
afterEach(() => h.close())

const b64url = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString("base64url")
/** A copy on a plain ArrayBuffer, which is what WebCrypto's types take. */
const own = (b: Uint8Array): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(new ArrayBuffer(b.byteLength))
  out.set(b)
  return out
}
const bytes = (text: string) => own(Buffer.from(text, "base64url"))
const utf8 = (text: string) => own(new TextEncoder().encode(text))
const concat = (...parts: Uint8Array[]) => own(Buffer.concat(parts))

/** A browser's side of a subscription: the keys it keeps and what it hands the server. */
async function device(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  type Bytes = Uint8Array<ArrayBuffer>
  const hkdf = async (salt: Bytes, ikm: Bytes, info: Bytes, n: number) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info },
        await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
        n * 8,
      ),
    )
  return {
    subscription: { endpoint, keys: { p256dh: b64url(publicKey), auth: b64url(auth) } },
    /** RFC 8291, from the receiving end: only this device's private key opens the body. */
    async open(received: Uint8Array): Promise<any> {
      const body = own(received)
      const salt = body.slice(0, 16)
      const idLength = body[20] as number
      const serverPublic = body.slice(21, 21 + idLength)
      const sealed = body.slice(21 + idLength)
      const shared = new Uint8Array(
        await crypto.subtle.deriveBits(
          {
            name: "ECDH",
            public: await crypto.subtle.importKey(
              "raw",
              serverPublic,
              { name: "ECDH", namedCurve: "P-256" },
              false,
              [],
            ),
          },
          pair.privateKey,
          256,
        ),
      )
      const ikm = await hkdf(
        auth,
        shared,
        concat(utf8("WebPush: info\0"), publicKey, serverPublic),
        32,
      )
      const key = await crypto.subtle.importKey(
        "raw",
        await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16),
        "AES-GCM",
        false,
        ["decrypt"],
      )
      const plain = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12) },
          key,
          sealed,
        ),
      )
      expect(plain.at(-1)).toBe(2)
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)))
    },
  }
}

const ENDPOINT = "https://push.example.com/send/abc123-secret-capability"
const subscribe = async (token = w.annToken, endpoint = ENDPOINT) => {
  const d = await device(endpoint)
  const r = await h.call(token, "PUT", "/v1/push/subscription", d.subscription)
  expect(r.status).toBe(200)
  return d
}
const ask = (body: Record<string, unknown> = {}) =>
  h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "Pay the invoice?", ...body })
/** Sends what is due, as the runner's pass would. */
const flush = () => h.notifier.flush()
const outbox = () =>
  h.store.db
    .query<{ kind: string; state: string }, []>(
      "SELECT kind, state FROM parley_notifications ORDER BY id",
    )
    .all()
    .map((n) => `${n.kind}:${n.state}`)
/** A message from Ann, taken by the bot: returns what the bot needs to reply. */
async function incoming(text = "hi") {
  const thread = await w.mainThread(w.annToken, "jess")
  await w.send(w.annToken, thread, text)
  const e = await h.claim(w.jess.token)
  return { thread_id: thread, reply_token: e?.meta.reply_token as string }
}
const reply = (key: { thread_id: string; reply_token: string }, text: string, done = true) =>
  h.call(w.jess.token, "POST", "/bot/v1/reply", { ...key, text, done })

describe("Web Push", () => {
  test("a host that says a device does not take a push keeps it from that device", async () => {
    h.close()
    const asked: Array<string> = []
    h = harness({
      deviceAccepts: (deviceId, payload) => {
        asked.push(`${deviceId === "" ? "none" : "device"} ${payload.type}`)
        return false
      },
    })
    w = world(h)
    await subscribe()
    await ask({ category: "money" })
    await flush()
    expect(h.pushes).toHaveLength(0)
    expect(asked).toEqual(["device ask"])
    expect(outbox()).toEqual(["ask:skipped"])
  })

  test("a push is VAPID-signed and readable only by the device it is for", async () => {
    const d = await subscribe()
    const id = (await ask({ category: "money" })).json.ask_id
    await flush()
    expect(h.pushes).toHaveLength(1)
    const push = h.pushes[0] as (typeof h.pushes)[number]
    expect(push.url).toBe(ENDPOINT)
    expect(push.headers["content-encoding"]).toBe("aes128gcm")
    expect(Number(push.headers.ttl)).toBeGreaterThan(0)
    expect(push.headers.urgency).toBe("high")

    // Only the device opens it.
    const payload = await d.open(push.body)
    expect(payload).toMatchObject({
      type: "ask",
      bot: "jess",
      body: "Pay the invoice?",
      ask_id: id,
      category: "money",
    })
    expect(new TextDecoder().decode(push.body)).not.toContain("Pay the invoice")
    const stranger = await device(ENDPOINT)
    await expect(stranger.open(push.body)).rejects.toThrow()

    // The signature is the server's, over this push service and nobody else.
    const [, t, k] = /^vapid t=([^,]+), k=(.+)$/.exec(push.headers.authorization as string) ?? []
    const key = (await h.call(w.annToken, "GET", "/v1/push/key")).json.public_key
    expect(k).toBe(key)
    const [head, claims, signature] = (t as string).split(".") as [string, string, string]
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({
      typ: "JWT",
      alg: "ES256",
    })
    const claim = JSON.parse(Buffer.from(claims, "base64url").toString())
    expect(claim.aud).toBe("https://push.example.com")
    expect(claim.sub).toBe("mailto:ops@example.com")
    expect(claim.exp).toBeGreaterThan(Date.now() / 1000)
    expect(claim.exp).toBeLessThanOrEqual(Date.now() / 1000 + 24 * 60 * 60)
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await crypto.subtle.importKey(
        "raw",
        bytes(key),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      ),
      bytes(signature),
      utf8(`${head}.${claims}`),
    )
    expect(verified).toBe(true)
  })

  test("the server's key never changes, restart or not", async () => {
    const first = (await h.call(w.annToken, "GET", "/v1/push/key")).json.public_key
    expect(bytes(first)).toHaveLength(65)
    expect((await h.call(w.bobToken, "GET", "/v1/push/key")).json.public_key).toBe(first)
    const stored = h.store.setting("vapid_jwk")
    expect(h.store.settingOnce("vapid_jwk", "something else")).toBe(stored as string)
  })

  test("an endpoint is the https URL of a public push service, and the keys a device's", async () => {
    const good = (await device(ENDPOINT)).subscription
    const put = (body: unknown) => h.call(w.annToken, "PUT", "/v1/push/subscription", body)
    for (const endpoint of [
      "http://push.example.com/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://localhost/x",
      "https://intranet/x",
      "https://box.internal/x",
      "https://user:pass@push.example.com/x",
      "file:///etc/passwd",
      "not a url",
    ]) {
      const r = await put({ ...good, endpoint })
      expect(r.status).toBe(400)
      // The refusal does not repeat what was sent.
      expect(r.text).not.toContain(endpoint)
    }
    expect((await put({ ...good, keys: { p256dh: "AAAA", auth: good.keys.auth } })).status).toBe(
      400,
    )
    expect((await put({ ...good, keys: { p256dh: good.keys.p256dh, auth: "x" } })).status).toBe(400)
    expect((await h.call(w.annToken, "GET", "/v1/push/subscription")).json.subscribed).toBe(false)
  })

  test("an endpoint is never read back, by anyone", async () => {
    await subscribe()
    for (const path of ["/v1/push/subscription", "/v1/me", "/v1/bots", "/v1/push/key"]) {
      const r = await h.call(w.annToken, "GET", path)
      expect(r.status).toBe(200)
      expect(r.text).not.toContain("push.example.com")
      expect(r.text).not.toContain("abc123")
    }
    expect((await h.call(w.annToken, "GET", "/v1/push/subscription")).json).toEqual({
      subscribed: true,
    })
    expect(JSON.stringify(h.store.overview())).not.toContain("push.example.com")
  })

  test("only 404 and 410 delete a subscription; any other failure keeps it and tries again", async () => {
    await subscribe()
    const subscribed = async () =>
      (await h.call(w.annToken, "GET", "/v1/push/subscription")).json.subscribed

    for (const code of [500, 429, 403, 400]) {
      h.pushStatus.code = code
      await ask({ category: "money" })
      await flush()
      expect(await subscribed()).toBe(true)
    }
    expect(outbox()).toEqual(["ask:pending", "ask:pending", "ask:pending", "ask:pending"])
    // The service comes back: what waited goes out at its next try.
    h.pushStatus.code = 201
    const before = h.pushes.length
    await flush()
    expect(h.pushes.length).toBe(before)
    h.clock.offset += 60_000
    await flush()
    expect(h.pushes.length - before).toBe(4)
    expect(outbox().every((n) => n === "ask:sent")).toBe(true)

    for (const code of [410, 404]) {
      await subscribe()
      h.pushStatus.code = code
      await ask({ category: "people" })
      await flush()
      expect(await subscribed()).toBe(false)
    }
    // With nowhere to send, nothing is queued at all.
    const queued = outbox().length
    await ask({ category: "money" })
    expect(outbox()).toHaveLength(queued)
  })

  test("a failing service is given up on after a few tries, not forever", async () => {
    await subscribe()
    h.pushStatus.code = 503
    await ask({ category: "money" })
    for (let i = 0; i < 6; i++) {
      await flush()
      h.clock.offset += 10 * 60_000
    }
    expect(outbox()).toEqual(["ask:failed"])
    expect(h.pushes).toHaveLength(4)
  })
})

describe("what is pushed", () => {
  test("asks about money, people and permissions; no other ask", async () => {
    const d = await subscribe()
    await ask({ category: "other" })
    await ask()
    await flush()
    expect(h.pushes).toHaveLength(0)

    await ask({ category: "money", question: "Pay?" })
    await ask({ category: "people", question: "Send to Curtis?" })
    h.store.setPermissionRelay("jess", true)
    await h.call(w.jess.token, "POST", "/bot/v1/permission_request", {
      request_id: "abcde",
      tool_name: "Bash",
      description: "Run it",
      input_preview: "{}",
    })
    await flush()
    const got = await Promise.all(h.pushes.map((p) => d.open(p.body)))
    expect(got.map((p) => [p.category, p.body])).toEqual([
      ["money", "Pay?"],
      ["people", "Send to Curtis?"],
      ["permission", "Allow Bash?"],
    ])
  })

  test("an ask changed in place is not pushed twice", async () => {
    await subscribe()
    await ask({ category: "money", dedupe_key: "inv" })
    await ask({ category: "money", dedupe_key: "inv", question: "Pay the revised invoice?" })
    await flush()
    expect(h.pushes).toHaveLength(1)
  })

  test("a bot's final reply, when the person has no stream open", async () => {
    const d = await subscribe()
    const key = await incoming()
    await reply(key, "On it.", false)
    await flush()
    // An interim note is not worth a phone's attention.
    expect(h.pushes).toHaveLength(0)

    const final = await reply(key, "Your 3pm moved to 4pm.")
    await flush()
    expect(h.pushes).toHaveLength(1)
    expect(await d.open((h.pushes[0] as (typeof h.pushes)[number]).body)).toMatchObject({
      type: "message",
      bot: "jess",
      body: "Your 3pm moved to 4pm.",
      thread_id: key.thread_id,
      message_id: final.json.message.id,
    })
    expect(h.pushes[0]?.headers.urgency).toBe("normal")
  })

  test("someone watching their stream is not pushed the reply they are reading", async () => {
    await subscribe()
    const s = await openStream(h.url, w.annToken)
    await s.next()
    const key = await incoming()
    await reply(key, "Done.")
    await s.until((e) => e.event === "message" && e.data.role === "bot")
    await flush()
    expect(h.pushes).toHaveLength(0)
    expect(outbox()).toEqual([])

    // The stream closes; the next reply is pushed.
    s.close()
    await Bun.sleep(150)
    await reply(await incoming("and again"), "Done again.")
    await flush()
    expect(h.pushes).toHaveLength(1)
  })

  test("a person is pushed only what is theirs, on each of their own devices", async () => {
    const phone = await subscribe(w.annToken, "https://push.example.com/ann-phone")
    const laptopToken = h.store.addDevice(w.ann.id, "ann-laptop").token
    const laptop = await subscribe(laptopToken, "https://push.example.com/ann-laptop")
    await subscribe(w.bobToken, "https://push.example.com/bob-phone")

    await ask({ category: "money" })
    await flush()
    expect(h.pushes.map((p) => p.url).toSorted()).toEqual([
      "https://push.example.com/ann-laptop",
      "https://push.example.com/ann-phone",
    ])
    for (const p of h.pushes) {
      const d = p.url.endsWith("ann-phone") ? phone : laptop
      expect((await d.open(p.body)).type).toBe("ask")
    }
    // A revoked device is no longer pushed.
    const laptopId = h.store.overview().people[0]?.devices.find((x) => x.label === "ann-laptop")
    h.store.revokeDevice(laptopId?.id as string)
    h.pushes.length = 0
    await ask({ category: "money" })
    await flush()
    expect(h.pushes.map((p) => p.url)).toEqual(["https://push.example.com/ann-phone"])
  })
})

describe("quiet hours", () => {
  const setClock = (iso: string) => {
    h.clock.offset = Date.parse(iso) - Date.now()
  }
  const quiet = (token = w.annToken) =>
    h.call(token, "PUT", "/v1/me/settings", {
      time_zone: LA,
      quiet_hours: { start: "22:00", end: "07:00" },
    })

  test("a push is held through the person's night, on their own clock, and sent when it ends", async () => {
    const d = await subscribe()
    await quiet()
    // 23:30 in Los Angeles is 06:30 UTC: quiet for Ann, whatever the server's clock says.
    setClock("2026-06-02T06:30:00Z")
    await ask({ category: "money", question: "Pay the night invoice?" })
    await h.runner.tick()
    expect(h.pushes).toHaveLength(0)
    expect(outbox()).toEqual(["ask:pending"])

    setClock("2026-06-02T13:59:00Z") // 06:59 in Los Angeles
    await h.runner.tick()
    expect(h.pushes).toHaveLength(0)

    setClock("2026-06-02T14:00:30Z") // 07:00:30: the night is over
    await h.runner.tick()
    expect(h.pushes).toHaveLength(1)
    expect((await d.open((h.pushes[0] as (typeof h.pushes)[number]).body)).body).toBe(
      "Pay the night invoice?",
    )
  })

  test("a person who lost the bot while a push was held is not pushed it", async () => {
    await subscribe()
    await quiet()
    setClock("2026-06-02T06:30:00Z")
    await ask({ category: "money" })
    await reply(await incoming(), "A reply in the night.")
    h.store.revokeGrant(w.ann.id, "jess")
    setClock("2026-06-02T14:01:00Z")
    await h.runner.tick()
    expect(h.pushes).toHaveLength(0)
  })

  test("outside them a push goes at once, and each person's hours are their own", async () => {
    await subscribe()
    await subscribe(w.bobToken, "https://push.example.com/bob-phone")
    await quiet()
    setClock("2026-06-02T19:00:00Z") // noon in Los Angeles
    await ask({ category: "money" })
    await flush()
    expect(h.pushes).toHaveLength(1)

    // Ann's night is not Bob's: he has set none.
    setClock("2026-06-03T06:30:00Z")
    const thread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.bobToken, thread, "hi")
    const e = await h.claim(w.jess.token)
    await reply({ thread_id: thread, reply_token: e?.meta.reply_token as string }, "Hello Bob.")
    await ask({ category: "money" })
    await flush()
    expect(h.pushes.map((p) => p.url)).toEqual([ENDPOINT, "https://push.example.com/bob-phone"])
  })

  test("replies held overnight arrive as one push per thread, with a count; a held ask since answered does not arrive", async () => {
    const d = await subscribe()
    await quiet()
    setClock("2026-06-02T06:30:00Z")
    for (const text of ["First.", "Second.", "Third."]) {
      await reply(await incoming(), text)
    }
    const answered = (await ask({ category: "people" })).json.ask_id
    await h.call(w.annToken, "POST", `/v1/asks/${answered}/answer`, { other: "ok" })

    setClock("2026-06-02T14:01:00Z")
    await h.runner.tick()
    expect(h.pushes).toHaveLength(1)
    expect(await d.open((h.pushes[0] as (typeof h.pushes)[number]).body)).toMatchObject({
      type: "message",
      body: "Third.",
      count: 3,
    })
  })
})
