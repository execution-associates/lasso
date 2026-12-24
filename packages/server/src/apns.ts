// Apple's push service (APNs), for throne's iPhone app (mobile/): a transport
// beside Web Push in chat's notifier, so the app's devices take what every
// other device does, through the same PushGate, in the same words
// (@throne/protocol's notice.ts) and under the same tags.
//
// An APNs subscription keeps its three fields as this file reads them: the
// endpoint is the device token, p256dh the APNs environment the app was built
// for, and auth the throne origin the app registered from, which a tap opens.
// The token is a capability to notify that phone: never returned, never logged.
//
// The provider key (a .p8 from the Apple developer account) is the setting
// THRONE_APNS_KEY_P8, a secret that may be a reference (op://, env:); with its
// key id and team id. Nothing is sent while any of the three is unset.
import { createPrivateKey, sign } from "node:crypto"
import { type ClientHttp2Session, connect } from "node:http2"
import type { SendResult, Subscription, Transport } from "@throne/chat-server"
import { askLink } from "@throne/protocol"
import { resolveRef } from "./secrets.ts"

export const apnsTransport = "apns"

/** The bundle id of throne's iPhone app, the topic its pushes go to. */
export const defaultTopic = "com.orangecountyai.Lasso.ios"

export type ApnsEnvironment = "production" | "development"

const hosts: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
}

/** A device token as the app reports it: hex. */
export const isDeviceToken = (token: string): boolean => /^[0-9a-f]{64,200}$/i.test(token)

/** An APNs subscription's fields, by what they mean. */
export const apnsFields = (sub: Subscription) => ({
  token: sub.endpoint,
  environment: (sub.p256dh === "development" ? "development" : "production") as ApnsEnvironment,
  origin: sub.auth,
})

/** What throne pushes (a Notice, chat's bot-ask payload, or `{close}`) as an APNs request. */
export function apnsRequest(
  payload: string,
  origin: string,
):
  | { readonly type: "alert"; readonly body: object; readonly tag: string | undefined }
  | { readonly type: "background"; readonly body: object }
  | undefined {
  let data: Record<string, unknown>
  try {
    data = JSON.parse(payload) as Record<string, unknown>
  } catch {
    return undefined
  }
  const text = (key: string): string | undefined =>
    typeof data[key] === "string" ? (data[key] as string) : undefined
  if (Array.isArray(data.close)) {
    const tags = data.close.filter((tag): tag is string => typeof tag === "string")
    return { type: "background", body: { aps: { "content-available": 1 }, close: tags } }
  }
  // The same reading as throne's service worker (sw.js): a bot's ask from
  // chat's notifier carries its ask id and bot, a Notice its tag and page.
  // An ask opens at its card (askLink).
  const ask = text("type") === "ask" ? text("ask_id") : undefined
  const bot = text("bot")
  const tag = text("tag") ?? (ask ? `ask:${ask}` : undefined)
  const url =
    text("url") ??
    (ask ? askLink(ask) : text("type") && bot ? `/bot/${encodeURIComponent(bot)}` : "/now")
  return {
    type: "alert",
    tag,
    body: {
      aps: {
        alert: { title: text("title") || "throne", body: text("body") ?? "" },
        sound: "default",
        ...(tag ? { "thread-id": tag } : {}),
      },
      url,
      origin,
      ...(tag ? { tag } : {}),
    },
  }
}

interface Credentials {
  readonly keyId: string
  readonly teamId: string
  readonly pem: string
}

export interface ApnsOptions {
  /** The settings as they are now; the environment's THRONE_APNS_* by default. */
  readonly settings?: () => {
    keyId?: string | undefined
    teamId?: string | undefined
    key?: string | undefined
    topic?: string | undefined
  }
  readonly log?: (line: string) => void
  /** Tests stand in for Apple here: one request, its answer. */
  readonly request?: (
    host: string,
    headers: Record<string, string>,
    body: string,
  ) => Promise<{ status: number; reason?: string | undefined }>
}

const fromEnv = () => ({
  keyId: process.env.THRONE_APNS_KEY_ID,
  teamId: process.env.THRONE_APNS_TEAM_ID,
  key: process.env.THRONE_APNS_KEY_P8,
  topic: process.env.THRONE_APNS_TOPIC,
})

/**
 * A .p8 key as a PEM with its line breaks: pasted into a one-line field (a
 * password input drops them) or kept with literal \\n, it is rebuilt from its
 * markers and base64 body.
 */
export const pemOf = (text: string): string => {
  const key = text.trim().replaceAll("\\n", "\n")
  if (key.includes("\n")) return key
  const found = /^-----BEGIN ([A-Z ]+)-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END \1-----$/.exec(key)
  if (!found) return key
  const body = (found[2] ?? "").replace(/\s+/g, "")
  const lines = body.match(/.{1,64}/g) ?? []
  return [`-----BEGIN ${found[1]}-----`, ...lines, `-----END ${found[1]}-----`].join("\n")
}

/** Apple asks for a new provider token at most every 20 minutes and at least every hour. */
const TOKEN_MS = 40 * 60_000

export class Apns implements Transport {
  private readonly sessions = new Map<string, ClientHttp2Session>()
  private token: { readonly for: string; readonly value: string; readonly at: number } | undefined
  /** The key as resolved (an op:// reference is read once, not on every push). */
  private resolved: { readonly for: string; readonly pem: string; readonly at: number } | undefined
  private lastRefusal = ""

  constructor(private readonly options: ApnsOptions = {}) {}

  /** Whether the key, its id and the team are set. */
  configured(): boolean {
    const now = (this.options.settings ?? fromEnv)()
    return Boolean(now.keyId?.trim() && now.teamId?.trim() && now.key?.trim())
  }

  private async credentials(): Promise<Credentials | undefined> {
    const now = (this.options.settings ?? fromEnv)()
    const keyId = now.keyId?.trim()
    const teamId = now.teamId?.trim()
    const key = now.key?.trim()
    if (!keyId || !teamId || !key) return undefined
    if (!this.resolved || this.resolved.for !== key || Date.now() - this.resolved.at >= TOKEN_MS) {
      this.resolved = { for: key, pem: pemOf(await resolveRef(key)), at: Date.now() }
    }
    return { keyId, teamId, pem: this.resolved.pem }
  }

  /** The provider token (an ES256 JWT), made again when it is old or the key changed. */
  private providerToken(credentials: Credentials): string {
    const which = `${credentials.keyId}|${credentials.teamId}|${credentials.pem}`
    if (this.token && this.token.for === which && Date.now() - this.token.at < TOKEN_MS) {
      return this.token.value
    }
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
    const unsigned = `${part({ alg: "ES256", kid: credentials.keyId })}.${part({
      iss: credentials.teamId,
      iat: Math.floor(Date.now() / 1000),
    })}`
    const signature = sign("sha256", Buffer.from(unsigned), {
      key: createPrivateKey(credentials.pem),
      dsaEncoding: "ieee-p1363",
    }).toString("base64url")
    this.token = { for: which, value: `${unsigned}.${signature}`, at: Date.now() }
    return this.token.value
  }

  async send(
    sub: Subscription,
    payload: string,
    options: { ttl: number; urgent: boolean },
  ): Promise<SendResult> {
    const { token, environment, origin } = apnsFields(sub)
    if (!isDeviceToken(token)) return "gone"
    const request = apnsRequest(payload, origin)
    if (!request) return "gone"
    let credentials: Credentials | undefined
    let bearer: string
    try {
      credentials = await this.credentials()
      if (!credentials) return "retry"
      bearer = this.providerToken(credentials)
    } catch (error) {
      this.refused(`the APNs key is not usable (${error instanceof Error ? error.name : "error"})`)
      return "retry"
    }
    const topic = (this.options.settings ?? fromEnv)().topic?.trim() || defaultTopic
    const alert = request.type === "alert"
    const collapse = alert && request.tag && Buffer.byteLength(request.tag) <= 64 ? request.tag : ""
    const headers: Record<string, string> = {
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${bearer}`,
      "apns-topic": topic,
      "apns-push-type": alert ? "alert" : "background",
      // A background push must go at priority 5.
      "apns-priority": alert && options.urgent ? "10" : "5",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + options.ttl),
      ...(collapse ? { "apns-collapse-id": collapse } : {}),
    }
    let answer: { status: number; reason?: string | undefined }
    try {
      answer = await (this.options.request ?? this.post.bind(this))(
        hosts[environment],
        headers,
        JSON.stringify(request.body),
      )
    } catch {
      return "retry"
    }
    if (answer.status === 200) return "sent"
    // Gone: the app was removed, or the token is not one of this topic's and environment's.
    if (
      answer.status === 410 ||
      (answer.status === 400 &&
        (answer.reason === "BadDeviceToken" || answer.reason === "DeviceTokenNotForTopic"))
    ) {
      return "gone"
    }
    this.refused(`APNs answered ${answer.status} ${answer.reason ?? ""}`.trim())
    return "retry"
  }

  /** Says why APNs refused, once per reason, never with the token. */
  private refused(line: string): void {
    if (line === this.lastRefusal) return
    this.lastRefusal = line
    this.options.log?.(`push: ${line}`)
  }

  private session(host: string): ClientHttp2Session {
    const open = this.sessions.get(host)
    if (open && !open.closed && !open.destroyed) return open
    const session = connect(host)
    const forget = () => {
      if (this.sessions.get(host) === session) this.sessions.delete(host)
    }
    session.on("error", forget)
    session.on("close", forget)
    session.on("goaway", forget)
    // An idle connection is let go; the next push opens another.
    session.setTimeout(10 * 60_000, () => session.close())
    session.unref()
    this.sessions.set(host, session)
    return session
  }

  private post(
    host: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<{ status: number; reason?: string | undefined }> {
    return new Promise((resolve, reject) => {
      const stream = this.session(host).request(headers)
      let status = 0
      let text = ""
      stream.setTimeout(15_000, () => {
        stream.close()
        reject(new Error("APNs timed out"))
      })
      stream.on("response", (head) => {
        status = Number(head[":status"] ?? 0)
      })
      stream.setEncoding("utf8")
      stream.on("data", (chunk: string) => {
        text += chunk
      })
      stream.on("end", () => {
        let reason: string | undefined
        try {
          reason = (JSON.parse(text) as { reason?: string }).reason
        } catch {}
        resolve({ status, reason })
      })
      stream.on("error", reject)
      stream.end(body)
    })
  }

  close(): void {
    for (const session of this.sessions.values()) session.close()
    this.sessions.clear()
  }
}
