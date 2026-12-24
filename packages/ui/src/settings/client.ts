// The Settings requests the server does not answer yet. Each is OWED: until
// the server has it, the request is a 404, read here as `absent`, and the
// section that asked says "not available yet". The rest of Settings calls
// the functions in ../client.ts.
import { Meeting } from "@throne/protocol"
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

export const send =
  <A>(decode: (body: unknown) => A) =>
  async (method: string, path: string, body?: unknown): Promise<Reply<A>> => {
    const answer = await request(method, path, body)
    if (!answer.ok) return refused(answer)
    try {
      return { ok: true, value: decode(answer.body) }
    } catch {
      return { ok: false, absent: false, reason: "throne's answer made no sense" }
    }
  }

const ignored = send(() => undefined)
const segment = encodeURIComponent

// ------------------------------------------------------------------ access

/** One bot's Cloudflare Access application, which throne creates and keeps in step. */
export const AccessApp = Schema.Struct({
  /** The bot's name; its path is `<hostname>/b/<name>/`. */
  name: Schema.String,
  /** The application's name in Cloudflare. */
  app: Schema.String,
  /** Whether Cloudflare's copy differs from what throne would set. */
  drifted: Schema.Boolean,
  /** How many of the bot's clients the application admits. */
  clients: Schema.optionalKey(Schema.Number),
})
export type AccessApp = typeof AccessApp.Type

/** Throne's front door: its Cloudflare connection, hostname, admins and client sessions. */
export const AccessState = Schema.Struct({
  /** The Access team domain, `<team>.cloudflareaccess.com`. */
  team: Schema.String,
  account: Schema.String,
  /** Whether throne's API token can manage Access applications. */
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

/** One of the admin's devices that takes Web Push, and the kinds that interrupt it. */
export const PushDevice = Schema.Struct({
  id: Schema.String,
  /** What the browser said it is, such as "Safari on iPhone". */
  name: Schema.String,
  /** When it was added, in epoch milliseconds. */
  added_at: Schema.Number,
  /** Per kind (domain/notify.ts: agent_question, agent_permission, bot_ask, bot_down, bot_recovered, agent_notify), whether it pushes. */
  kinds: Schema.Record(Schema.String, Schema.Boolean),
})
export type PushDevice = typeof PushDevice.Type

export const PushState = Schema.Struct({
  /** Whether this throne's VAPID key is set. It never changes once it is. */
  key: Schema.Boolean,
  /** The VAPID public key a browser subscribes with (base64url), when there is one. */
  public_key: Schema.optionalKey(Schema.NullOr(Schema.String)),
  devices: Schema.Array(PushDevice),
})
export type PushState = typeof PushState.Type

/** OWED: `GET /api/push` answers a `PushState`: the key, and every device with its kinds. */
export const loadPush = () => send(Schema.decodeUnknownSync(PushState))("GET", "/api/push")

/**
 * OWED: `POST /api/push/devices {endpoint, keys: {p256dh, auth}, name}` adds
 * this browser's subscription with the default kinds.
 * Answers `{device: PushDevice}`; the endpoint is never sent back.
 */
export const addDevice = (subscription: unknown, name: string) =>
  send((body) => Schema.decodeUnknownSync(Schema.Struct({ device: PushDevice }))(body).device)(
    "POST",
    "/api/push/devices",
    { ...(subscription as object), name },
  )

/** OWED: `PUT /api/push/devices/:id {kinds}`: the whole map of kinds for that device. Answers anything. */
export const saveKinds = (id: string, kinds: Readonly<Record<string, boolean>>) =>
  ignored("PUT", `/api/push/devices/${segment(id)}`, { kinds })

/** OWED: `DELETE /api/push/devices/:id` forgets a device. Answers anything. */
export const removeDevice = (id: string) => ignored("DELETE", `/api/push/devices/${segment(id)}`)

/** OWED: `POST /api/push/devices/:id/test`, no body: a test notification to that device. Answers anything. */
/** Sends one device a test; how many push services took it (0 or 1). */
export const testDevice = (id: string) =>
  send((body) => Schema.decodeUnknownSync(Schema.Struct({ sent: Schema.Number }))(body).sent)(
    "POST",
    `/api/push/devices/${segment(id)}/test`,
  )

// ------------------------------------------------------------------ naming

/**
 * What throne asks for its own small errands: the titles of new agents (from
 * their prompt) and of terminals (from their command and folder).
 */
/**
 * Naming as the panel edits it, as today's throne's Internal AI: an
 * OpenAI-compatible endpoint (base URL, model and key reference; an empty base
 * URL is none), asked first, then the local agent CLIs; and whether agents and
 * terminals are named.
 */
export const NamingSettings = Schema.Struct({
  baseUrl: Schema.String,
  model: Schema.String,
  /** An environment variable's name or an op:// reference, never the key. */
  key: Schema.String,
  /** `claude`: the CLIs after the endpoint (claude, codex, opencode, omp, pi); `none`: the endpoint alone. */
  fallback: Schema.String,
  /** Whether new agents are named from their prompt. */
  agents: Schema.Boolean,
  /** Whether terminals are named from their command and folder. */
  terminals: Schema.Boolean,
})
export type NamingSettings = typeof NamingSettings.Type

/** A test's answer: the title, how long it took, and who named it (model, or the CLI). */
export const NamingTest = Schema.Struct({
  title: Schema.String,
  ms: Schema.Number,
  source: Schema.optionalKey(Schema.String),
})
export type NamingTest = typeof NamingTest.Type

/** The wire's shape: no endpoint is `llm: null`, and a key kept as `env:NAME`. */
const NamingWire = Schema.Struct({
  llm: Schema.NullOr(
    Schema.Struct({ baseUrl: Schema.String, model: Schema.String, key: Schema.String }),
  ),
  fallback: Schema.String,
  agents: Schema.Boolean,
  terminals: Schema.Boolean,
})

const fromWire = (body: unknown): NamingSettings => {
  const { llm, ...rest } = Schema.decodeUnknownSync(NamingWire)(body)
  return {
    ...rest,
    baseUrl: llm?.baseUrl ?? "",
    model: llm?.model ?? "",
    // Shown as typed: the variable's name alone.
    key: llm?.key.replace(/^env:/, "") ?? "",
  }
}

/** `GET /api/naming` (get_naming) answers the settings. */
export const loadNaming = () => send(fromWire)("GET", "/api/naming")

/** `PUT /api/naming` (update_naming) with the whole settings; answers what it kept. */
export const saveNaming = ({ baseUrl, model, key, ...rest }: NamingSettings) =>
  send(fromWire)("PUT", "/api/naming", {
    ...rest,
    llm: baseUrl.trim() === "" ? null : { baseUrl, model, key },
  })

/** `POST /api/naming/models {baseUrl, key}` (list_naming_models): the endpoint's model ids. */
export const listNamingModels = (baseUrl: string, key: string) =>
  send(
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ models: Schema.Array(Schema.String) }))(body).models,
  )("POST", "/api/naming/models", { baseUrl, key })

/** `POST /api/naming/test {prompt}` (test_naming) names that prompt as a new agent would be; answers `{title, ms}`. */
export const testNaming = (prompt: string) =>
  send(Schema.decodeUnknownSync(NamingTest))("POST", "/api/naming/test", { prompt })

// ---------------------------------------------------------------- machines

/** The Claude API for agents on its monthly credits: references, never keys. */
export const ClaudeApi = Schema.Struct({
  key: Schema.String,
  adminKey: Schema.String,
  grantUsd: Schema.Number,
  cycleDay: Schema.Number,
})
export type ClaudeApi = typeof ClaudeApi.Type
const decodeClaudeApi = Schema.decodeUnknownSync(ClaudeApi)

/** `GET /api/claude-api` (get_claude_api). */
export const loadClaudeApi = () => send(decodeClaudeApi)("GET", "/api/claude-api")

/** `PUT /api/claude-api` (set_claude_api): the API and Admin keys' references, the grant and its renewal day. */
export const saveClaudeApi = (change: {
  readonly key: string
  readonly adminKey: string
  readonly grantUsd: number
  readonly cycleDay: number
}) => send(decodeClaudeApi)("PUT", "/api/claude-api", change)

// ---------------------------------------------------------------- calendar

/** The calendar Now shows its next meeting from: whether a password is saved, never the password. */
export const Calendar = Schema.Struct({
  url: Schema.String,
  user: Schema.String,
  passwordSet: Schema.Boolean,
})
export type Calendar = typeof Calendar.Type
const decodeCalendar = Schema.decodeUnknownSync(Calendar)

/** `GET /api/calendar` (get_calendar). */
export const loadCalendar = () => send(decodeCalendar)("GET", "/api/calendar")

/** `PUT /api/calendar` (set_calendar): the address and the login; the password only when one is typed. */
export const saveCalendar = (change: {
  readonly url: string
  readonly user: string
  readonly password?: string
}) => send(decodeCalendar)("PUT", "/api/calendar", change)

/** `GET /api/calendar/next` (get_next_meeting): the next meeting, null when none is coming. */
export const loadNextMeeting = () =>
  send(
    (body) =>
      Schema.decodeUnknownSync(Schema.Struct({ meeting: Schema.NullOr(Meeting) }))(body).meeting,
  )("GET", "/api/calendar/next")

// --------------------------------------------------------- secrets for agents

/** Where throne's tap sends a secret: one host, one header, `{secret}` where it goes. */
export const SecretSend = Schema.Struct({
  host: Schema.String,
  header: Schema.String,
  template: Schema.String,
})
export type SecretSend = typeof SecretSend.Type

/** A secret throne keeps (list_secrets): what it is, where it goes and how it is read, never its value. */
export const AgentSecret = Schema.Struct({
  name: Schema.String,
  note: Schema.optionalKey(Schema.String),
  /** The op:// reference, as written, when its value is read from 1Password. */
  onePassword: Schema.optionalKey(Schema.String),
  /** The host the tap sends it to as a header. */
  send: Schema.optionalKey(SecretSend),
  /** The jobs whose settings read it. */
  usedBy: Schema.optionalKey(Schema.Array(Schema.String)),
  updatedAt: Schema.String,
  /** When throne last served it. */
  readAt: Schema.optionalKey(Schema.String),
  /** Who throne last served it to: an agent's title, a job's name, "your shell". */
  readBy: Schema.optionalKey(Schema.String),
  served: Schema.Number,
  /** Why 1Password could not give it when throne last asked. */
  problem: Schema.optionalKey(Schema.String),
  /** Served from a linked vault: changed and removed there. */
  linked: Schema.optionalKey(
    Schema.Struct({ link: Schema.String, vault: Schema.String, item: Schema.String }),
  ),
})
export type AgentSecret = typeof AgentSecret.Type
export const AgentSecrets = Schema.Struct({ secrets: Schema.Array(AgentSecret) })
export type AgentSecrets = typeof AgentSecrets.Type
const decodeAgentSecrets = Schema.decodeUnknownSync(AgentSecrets)

/** `GET /api/secrets` (list_secrets). */
export const loadAgentSecrets = () => send(decodeAgentSecrets)("GET", "/api/secrets")

/** `PUT /api/secrets` (set_secret): add one, or change one by its name; an empty value keeps it. */
export const saveAgentSecret = (change: {
  readonly name: string
  readonly value?: string
  readonly note?: string
  /** Where the tap sends it; null stops that; absent keeps it. */
  readonly send?: { host: string; header: string; template: string } | null
}) => send(decodeAgentSecrets)("PUT", "/api/secrets", change)

/** `DELETE /api/secrets/:name` (remove_secret). */
export const removeAgentSecret = (name: string) =>
  send(decodeAgentSecrets)("DELETE", `/api/secrets/${segment(name)}`)

/** A vault throne links (list_secret_links): served from, and kept in step with. */
export const SecretLink = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  providerLabel: Schema.String,
  vault: Schema.String,
  vaultName: Schema.String,
  item: Schema.optionalKey(Schema.String),
  itemTitle: Schema.optionalKey(Schema.String),
  mode: Schema.Literals(["keys", "logins"]),
  prefix: Schema.optionalKey(Schema.String),
  syncedAt: Schema.optionalKey(Schema.String),
  problem: Schema.optionalKey(Schema.String),
  items: Schema.Number,
  served: Schema.Number,
})
export type SecretLink = typeof SecretLink.Type
export const SecretLinks = Schema.Struct({
  providers: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  links: Schema.Array(SecretLink),
})
export type SecretLinks = typeof SecretLinks.Type
const decodeSecretLinks = Schema.decodeUnknownSync(SecretLinks)

/** `GET /api/secrets/links` (list_secret_links). */
export const loadSecretLinks = () => send(decodeSecretLinks)("GET", "/api/secrets/links")

/** `POST /api/secrets/links` (link_vault). */
export const linkVault = (given: {
  readonly provider: string
  readonly vault: string
  readonly item?: string
  readonly mode: "keys" | "logins"
  readonly prefix?: string
}) => send(() => undefined)("POST", "/api/secrets/links", given)

/** `DELETE /api/secrets/links/:id` (unlink_vault). */
export const unlinkVault = (id: string) =>
  send(() => undefined)("DELETE", `/api/secrets/links/${segment(id)}`)

/** `POST /api/secrets/links/sync` (sync_secret_links). */
export const syncSecretLinks = (id?: string) =>
  send(() => undefined)("POST", "/api/secrets/links/sync", id === undefined ? {} : { id })

// ---------------------------------------------------------------- server

/** One of throne's own settings, as `get_server_settings` shows it: a secret's value never comes. */
export const ServerSetting = Schema.Struct({
  name: Schema.String,
  section: Schema.Literals(["access", "notifications", "machines", "agents"]),
  label: Schema.String,
  hint: Schema.String,
  kind: Schema.Literals(["text", "secret", "switch"]),
  localOnly: Schema.Boolean,
  live: Schema.Boolean,
  value: Schema.optionalKey(Schema.String),
  set: Schema.Boolean,
})
export type ServerSetting = typeof ServerSetting.Type
export const AccessListenerStatus = Schema.Struct({
  address: Schema.NullOr(Schema.String),
  listening: Schema.Boolean,
  from: Schema.NullOr(Schema.Literals(["environment", "settings"])),
  problem: Schema.NullOr(Schema.String),
})
export type AccessListenerStatus = typeof AccessListenerStatus.Type
export const ServerSettings = Schema.Struct({
  settings: Schema.Array(ServerSetting),
  accessListener: Schema.optionalKey(AccessListenerStatus),
  /** Read on this machine's own listener: elsewhere who reaches throne cannot change. */
  local: Schema.optionalKey(Schema.Boolean),
  process: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
})
export type ServerSettings = typeof ServerSettings.Type
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings)

/** `GET /api/server-settings` (get_server_settings). */
export const loadServerSettings = () => send(decodeServerSettings)("GET", "/api/server-settings")

/**
 * `PUT /api/server-settings` (set_server_settings), or for the Access settings
 * `PUT /api/server-settings/access` (set_access_settings), which only this
 * machine's own listener takes.
 */
/**
 * `POST /api/server-settings/access/connect` (connect_access): throne finds or
 * makes its own Access application, then sets the team, audience and port.
 */
export const connectAccess = () =>
  send(decodeServerSettings)("POST", "/api/server-settings/access/connect", {})

export const saveServerSettings = (access: boolean, settings: Readonly<Record<string, string>>) =>
  send(decodeServerSettings)(
    "PUT",
    access ? "/api/server-settings/access" : "/api/server-settings",
    { settings },
  )
