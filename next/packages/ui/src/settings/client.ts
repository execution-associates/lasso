// The Settings requests the server does not answer yet. Each is OWED: until
// the server has it, the request is a 404, read here as `absent`, and the
// section that asked says "not available yet". The rest of Settings calls
// the functions in ../client.ts.
import { Schema } from "effect"
import { type Answer, request } from "../api.ts"

/** What a request came back as: its value, the endpoint missing (`absent`), or why not. */
export type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly absent: boolean; readonly reason: string }

const refused = (answer: Answer & { ok: false }) => ({
  ok: false as const,
  absent: answer.status === 404,
  reason: answer.status === 404 ? "not available yet" : answer.reason,
})

const send =
  <A>(decode: (body: unknown) => A) =>
  async (method: string, path: string, body?: unknown): Promise<Reply<A>> => {
    const answer = await request(method, path, body)
    if (!answer.ok) return refused(answer)
    try {
      return { ok: true, value: decode(answer.body) }
    } catch {
      return { ok: false, absent: false, reason: "lasso's answer made no sense" }
    }
  }

const ignored = send(() => undefined)
const segment = encodeURIComponent

// ------------------------------------------------------------------ access

/** One bot's Cloudflare Access application, which lasso creates and keeps in step. */
export const AccessApp = Schema.Struct({
  /** The bot's name; its path is `<hostname>/b/<name>/`. */
  name: Schema.String,
  /** The application's name in Cloudflare. */
  app: Schema.String,
  /** Whether Cloudflare's copy differs from what lasso would set. */
  drifted: Schema.Boolean,
  /** How many of the bot's clients the application admits. */
  clients: Schema.optionalKey(Schema.Number),
})
export type AccessApp = typeof AccessApp.Type

/** Lasso's front door: its Cloudflare connection, hostname, admins and client sessions. */
export const AccessState = Schema.Struct({
  /** The Access team domain, `<team>.cloudflareaccess.com`. */
  team: Schema.String,
  account: Schema.String,
  /** Whether lasso's API token can manage Access applications. */
  connected: Schema.Boolean,
  hostname: Schema.String,
  /** The emails that reach everything. */
  admins: Schema.Array(Schema.String),
  /** How long a bot's client stays signed in. */
  sessionHours: Schema.Number,
  bots: Schema.Array(AccessApp),
})
export type AccessState = typeof AccessState.Type

/** OWED: `GET /api/access` answers an `AccessState`. */
export const loadAccess = () => send(Schema.decodeUnknownSync(AccessState))("GET", "/api/access")

/** OWED: `POST /api/access/reconnect`, no body: checks the API token again. Answers anything. */
export const reconnectAccess = () => ignored("POST", "/api/access/reconnect")

/** OWED: `POST /api/access/admins {email}` adds an admin. Answers anything. */
export const addAdmin = (email: string) => ignored("POST", "/api/access/admins", { email })

/** OWED: `DELETE /api/access/admins/:email` removes one; the server refuses the last. Answers anything. */
export const removeAdmin = (email: string) =>
  ignored("DELETE", `/api/access/admins/${segment(email)}`)

/** OWED: `PUT /api/access {sessionHours}` sets how long a client stays signed in. Answers anything. */
export const saveSessionHours = (sessionHours: number) =>
  ignored("PUT", "/api/access", { sessionHours })

/** OWED: `POST /api/access/bots/:name/fix`, no body: sets the bot's application back in step. Answers anything. */
export const fixAccessApp = (name: string) =>
  ignored("POST", `/api/access/bots/${segment(name)}/fix`)

// -------------------------------------------------------------------- push

/** One of the admin's devices that takes Web Push. */
export const PushDevice = Schema.Struct({
  id: Schema.String,
  /** What the browser said it is, such as "Safari on iPhone". */
  name: Schema.String,
  /** When it was added, in epoch milliseconds. */
  added_at: Schema.Number,
})
export type PushDevice = typeof PushDevice.Type

export const PushState = Schema.Struct({
  /** Whether this lasso's VAPID key is set. It never changes once it is. */
  key: Schema.Boolean,
  devices: Schema.Array(PushDevice),
})
export type PushState = typeof PushState.Type

/** OWED: `GET /api/push` answers a `PushState`. */
export const loadPush = () => send(Schema.decodeUnknownSync(PushState))("GET", "/api/push")

/** OWED: `DELETE /api/push/devices/:id` forgets a device. Answers anything. */
export const removeDevice = (id: string) => ignored("DELETE", `/api/push/devices/${segment(id)}`)

const sentOf = Schema.decodeUnknownSync(Schema.Struct({ sent: Schema.optionalKey(Schema.Number) }))

/** OWED: `POST /api/push/test`, no body: a test to every device. Answers `{sent?: number}`, how many took it. */
export const testPush = () => send((body) => sentOf(body).sent ?? null)("POST", "/api/push/test")

// ---------------------------------------------------------------- machines

/**
 * OWED: `POST /api/machines {sandbox: name}` makes an isb sandbox with only
 * its own folder mounted and adds it as a machine. Answers anything. Today
 * the endpoint takes only `{target, name?}`, and refuses this body.
 */
export const addSandbox = (name: string) => ignored("POST", "/api/machines", { sandbox: name })
