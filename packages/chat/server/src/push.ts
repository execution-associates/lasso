/**
 * The notifier: sends what the store queued in `notifications` to each of the
 * person's subscribed devices, through whichever transport a subscription
 * names. Web Push (RFC 8030, 8291, 8292) is chat's own, written on WebCrypto
 * with no dependency; a host adds others (throne's APNs, for its iPhone app),
 * each reading a subscription's three fields as it defines them.
 *
 * An endpoint is a bearer capability to push to a device: it is never
 * returned, never logged, and deleted only when its push service answers 404
 * or 410.
 */
import type { PushPayload } from "@throne/chat-protocol"
import { invalid } from "./errors.ts"
import type { DeviceAuth, Store } from "./store.ts"

export interface Subscription {
  endpoint: string
  p256dh: string
  auth: string
}

export type SendResult = "sent" | "gone" | "retry"

/** A way to reach a device. `send` reports; it never throws and never logs. */
export interface Transport {
  send(
    sub: Subscription,
    payload: string,
    options: { ttl: number; urgent: boolean },
  ): Promise<SendResult>
}

export interface PushOptions {
  /** The contact a push service may use, a `mailto:` or `https:` URL (VAPID's `sub`). */
  vapidSubject?: string
  /** Tests stand in for the push service here. */
  pushFetch?: typeof fetch
  /**
   * Whether a device takes this notification: the host's own choice per
   * device (throne's admin devices choose by kind). Every device does when unset.
   */
  deviceAccepts?: (deviceId: string, payload: PushPayload) => boolean | Promise<boolean>
  /** Transports besides Web Push, by the name a subscription's `transport` holds. */
  transports?: Record<string, Transport>
}

const b64url = (bytes: ArrayBuffer | Uint8Array): string =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url")
const unb64url = (text: string): Uint8Array<ArrayBuffer> => {
  const buf = Buffer.from(text, "base64url")
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength))
  out.set(buf)
  return out
}
const utf8 = (text: string): Uint8Array<ArrayBuffer> => {
  const src = new TextEncoder().encode(text)
  const out = new Uint8Array(new ArrayBuffer(src.byteLength))
  out.set(src)
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((n, p) => n + p.byteLength, 0)))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"])
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  )
}

/** A device's public key: 65 bytes, an uncompressed P-256 point. */
function p256(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(text)) return undefined
  const bytes = unb64url(text)
  return bytes.byteLength === 65 && bytes[0] === 4 ? bytes : undefined
}

/** RFC 8291: one record of `aes128gcm`, readable only by the device that holds the keys. */
export async function encryptPush(sub: Subscription, plaintext: string): Promise<Uint8Array> {
  const uaPublic = p256(sub.p256dh)
  const authSecret = unb64url(sub.auth)
  if (!uaPublic) throw new Error("bad key")
  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  )
  const local = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair
  const localPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey))
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256),
  )
  const ikm = await hkdf(
    authSecret,
    shared,
    concat(utf8("WebPush: info\0"), uaPublic, localPublic),
    32,
  )
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)))
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16)
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12)
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"])
  // 0x02 ends the last (here, the only) record.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      concat(utf8(plaintext), new Uint8Array([2])),
    ),
  )
  const header = new Uint8Array(new ArrayBuffer(21))
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, 4096)
  header[20] = localPublic.byteLength
  return concat(header, localPublic, sealed)
}

interface Vapid {
  publicKey: string
  privateKey: CryptoKey
}

/**
 * Web Push with VAPID. The key pair is made once and kept in the database: a
 * subscription is bound to the public key it was made with, so the key must
 * never change.
 */
export class WebPush implements Transport {
  private vapid: Promise<Vapid> | undefined

  constructor(
    private readonly store: Store,
    private readonly options: PushOptions = {},
  ) {}

  private keys(): Promise<Vapid> {
    this.vapid ??= (async () => {
      let stored = await this.store.setting("vapid_jwk")
      if (!stored) {
        const pair = (await crypto.subtle.generateKey(
          { name: "ECDSA", namedCurve: "P-256" },
          true,
          ["sign"],
        )) as CryptoKeyPair
        // If another process made one first, that one is kept and used.
        stored = await this.store.settingOnce(
          "vapid_jwk",
          JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)),
        )
      }
      const jwk = JSON.parse(stored) as { x: string; y: string }
      const privateKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"],
      )
      const publicKey = b64url(concat(new Uint8Array([4]), unb64url(jwk.x), unb64url(jwk.y)))
      return { publicKey, privateKey }
    })()
    return this.vapid
  }

  /** What a browser passes as `applicationServerKey` when it subscribes. */
  async publicKey(): Promise<string> {
    return (await this.keys()).publicKey
  }

  async send(
    sub: Subscription,
    payload: string,
    options: { ttl: number; urgent: boolean },
  ): Promise<SendResult> {
    try {
      const vapid = await this.keys()
      const head = b64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })))
      const claims = b64url(
        utf8(
          JSON.stringify({
            aud: new URL(sub.endpoint).origin,
            exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
            sub: this.options.vapidSubject ?? "mailto:chat@localhost",
          }),
        ),
      )
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        vapid.privateKey,
        utf8(`${head}.${claims}`),
      )
      const body = await encryptPush(sub, payload)
      const res = await (this.options.pushFetch ?? fetch)(sub.endpoint, {
        method: "POST",
        headers: {
          Authorization: `vapid t=${head}.${claims}.${b64url(signature)}, k=${vapid.publicKey}`,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(options.ttl),
          Urgency: options.urgent ? "high" : "normal",
        },
        body: body as Uint8Array<ArrayBuffer>,
        // A push service does not redirect; following one could reach anywhere.
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      })
      await res.body?.cancel().catch(() => {})
      if (res.status === 404 || res.status === 410) return "gone"
      return res.status >= 200 && res.status < 300 ? "sent" : "retry"
    } catch {
      return "retry"
    }
  }
}

/**
 * An endpoint is a URL the server will POST to unattended, so only the https
 * URL of a named public host is accepted: no address literal, no local name.
 */
function checkEndpoint(endpoint: string): string {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw invalid("endpoint is not a URL.")
  }
  const host = url.hostname.toLowerCase()
  const literal = /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")
  const local =
    host === "localhost" || !host.includes(".") || /\.(local|localhost|internal|lan)$/.test(host)
  if (url.protocol !== "https:" || url.username || url.password || literal || local) {
    throw invalid("endpoint must be the https URL of a push service.")
  }
  return url.toString()
}

interface Due {
  id: number
  person_id: string
  bot_id: string
  kind: "ask" | "message"
  ref: string
  payload: string
  attempts: number
}

const MAX_ATTEMPTS = 4
const RETRY_MS = 30_000

export class Notifier {
  readonly webpush: WebPush
  private readonly transports: Record<string, Transport>
  private readonly accepts: PushOptions["deviceAccepts"]
  private running: Promise<number> | undefined
  private again = false

  constructor(
    private readonly store: Store,
    options: PushOptions = {},
  ) {
    this.webpush = new WebPush(store, options)
    this.accepts = options.deviceAccepts
    this.transports = { ...options.transports, webpush: this.webpush }
  }

  /** The transport a subscription names; undefined for one this notifier does not have. */
  transport(name: string): Transport | undefined {
    return this.transports[name]
  }

  private get db() {
    return this.store.db
  }

  /** Records where to push this device. One subscription per device; a new one replaces it. */
  async subscribe(
    auth: DeviceAuth,
    req: { transport?: "webpush"; endpoint: string; keys: { p256dh: string; auth: string } },
  ): Promise<void> {
    const endpoint = checkEndpoint(req.endpoint)
    if (!p256(req.keys.p256dh) || !/^[A-Za-z0-9_-]{16,44}$/.test(req.keys.auth)) {
      throw invalid("keys are not a Web Push subscription's p256dh and auth.")
    }
    await this.db.run(
      `INSERT INTO chat_push_subscriptions (device_id, transport, endpoint, p256dh, auth, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (device_id) DO UPDATE SET transport = excluded.transport,
           endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth`,
      auth.deviceId,
      req.transport ?? "webpush",
      endpoint,
      req.keys.p256dh,
      req.keys.auth,
      this.store.iso(),
    )
  }

  async unsubscribe(auth: DeviceAuth): Promise<void> {
    await this.db.run("DELETE FROM chat_push_subscriptions WHERE device_id = ?", auth.deviceId)
  }

  /** Whether this device has a subscription. The subscription itself is never read back. */
  async subscribed(auth: DeviceAuth): Promise<boolean> {
    return (
      (await this.db.get(
        "SELECT 1 FROM chat_push_subscriptions WHERE device_id = ?",
        auth.deviceId,
      )) !== undefined
    )
  }

  /**
   * Sends every notification whose time has come. One pass at a time in this
   * process, and a row is taken with a conditional update, so two processes on
   * one database never send the same one.
   */
  flush(): Promise<number> {
    if (this.running) {
      // Something was queued while a pass was under way: look once more after it.
      this.again = true
      return this.running
    }
    this.running = (async () => {
      let sent = 0
      do {
        this.again = false
        sent += await this.pass()
      } while (this.again)
      return sent
    })().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async pass(): Promise<number> {
    const now = this.store.clock()
    // A pass that died mid-send left rows taken: give them back.
    await this.db.run(
      "UPDATE chat_notifications SET state = 'pending' WHERE state = 'sending' AND updated_ms < ?",
      now - 5 * 60_000,
    )
    const due = await this.db.all<Due>(
      `UPDATE chat_notifications SET state = 'sending', updated_ms = ?
         WHERE state = 'pending' AND not_before <= ?
         RETURNING id, person_id, bot_id, kind, ref, payload, attempts`,
      now,
      now,
    )
    let sent = 0
    for (const n of due.toSorted((a, b) => a.id - b.id)) {
      const state = await this.deliver(n)
      if (state === "sent") sent++
      const at = this.store.clock()
      // A push service that failed is asked again later, each time after a longer wait.
      await this.db.run(
        `UPDATE chat_notifications SET state = ?, attempts = attempts + 1, updated_ms = ?,
           not_before = CASE WHEN ?::text = 'pending' THEN ?::bigint ELSE not_before END WHERE id = ?`,
        state,
        at,
        state,
        at + RETRY_MS * 2 ** n.attempts,
        n.id,
      )
    }
    return sent
  }

  /** What stands now decides: access may have changed, or the ask closed, while this waited. */
  private async current(n: Due): Promise<boolean> {
    const holds = await this.db.get(
      `SELECT 1 FROM chat_grants g JOIN chat_people p ON p.id = g.person_id
         WHERE g.person_id = ? AND g.bot_id = ? AND p.disabled = 0`,
      n.person_id,
      n.bot_id,
    )
    if (!holds) return false
    if (n.kind !== "ask") return true
    await this.store.expireAsks()
    return (
      (await this.db.get("SELECT 1 FROM chat_asks WHERE id = ? AND state = 'open'", n.ref)) !==
      undefined
    )
  }

  private async deliver(n: Due): Promise<"sent" | "skipped" | "pending" | "failed"> {
    if (!(await this.current(n))) return "skipped"
    const subs = await this.db.all<Subscription & { device_id: string; transport: string }>(
      `SELECT s.device_id, s.transport, s.endpoint, s.p256dh, s.auth FROM chat_push_subscriptions s
         JOIN chat_devices d ON d.id = s.device_id WHERE d.person_id = ? AND d.revoked_at IS NULL`,
      n.person_id,
    )
    const payload = JSON.parse(n.payload) as PushPayload
    const accepts = this.accepts
    const taking: typeof subs = []
    for (const sub of subs)
      if (!accepts || (await accepts(sub.device_id, payload))) taking.push(sub)
    if (taking.length === 0) return "skipped"
    const urgent = payload.type === "ask"
    // A relayed approval is worth nothing once its two minutes are up.
    const ttl = payload.category === "permission" ? 120 : 24 * 60 * 60
    let reached = false
    let retry = false
    for (const sub of taking) {
      const result =
        (await this.transports[sub.transport]?.send(sub, n.payload, {
          ttl,
          urgent,
        })) ?? "retry"
      if (result === "sent") reached = true
      else if (result === "retry") retry = true
      // Only a push service saying the subscription is gone removes it.
      else
        await this.db.run("DELETE FROM chat_push_subscriptions WHERE device_id = ?", sub.device_id)
    }
    if (reached) return "sent"
    if (!retry) return "skipped"
    return n.attempts + 1 >= MAX_ATTEMPTS ? "failed" : "pending"
  }
}
