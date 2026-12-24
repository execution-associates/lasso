import { timingSafeEqual } from "node:crypto"
import { askUrlOf } from "@throne/protocol"
import {
  type AdminOverview,
  type Ask,
  type AskOption,
  type AskRequest,
  type AskResolveRequest,
  type AskWithdrawRequest,
  type BotConfig,
  type BotEvent,
  type BotInfo,
  Limits,
  type MeResponse,
  type Message,
  type PermissionRequest,
  type PersonSettings,
  type PushPayload,
  type ReplyRequest,
  type HistoryReadRequest,
} from "@throne/chat-protocol"
import { ApiError, invalid, notFound } from "./errors.ts"
import { Files } from "./files.ts"
import { cleanAttr, cleanText, hashToken, neutralizeBody, newId, newToken, oneLine } from "./ids.ts"
import { Jobs } from "./jobs.ts"
import { type Db, isConflict } from "./pg.ts"
import { isZone, minuteOfDay, nextClockTime } from "./tz.ts"

/** Something that went through chat, for whoever keeps a log of it (throne's log/log.ts). */
export interface Passed {
  readonly kind: "push" | "message"
  readonly source: string
  readonly externalId: string
  readonly from: string
  readonly to: string
  readonly thread?: string
  readonly text: string
  readonly data?: unknown
}

export interface StoreOptions {
  /** Told of every message and pushed event in the transaction that stores it. */
  passed?: (entry: Passed) => Promise<unknown>
  /** A task-linked ask changed, after commit. */
  taskAskChanged?: () => void
  /** The clock, in milliseconds. Tests move it. */
  now?: () => number
  /**
   * How long a claimed event waits for its ack before the same channel process
   * is handed it again. Another channel process gets it at once.
   */
  leaseMs?: number
  /** Where attachments are kept: `<dataDir>/attachments`. */
  dataDir: string
  /** How long a dropped ask can be reopened before the bot is told (60 s). */
  askUndoMs?: number
  /** How long a relayed approval waits for its owner (2 min). */
  permissionTtlMs?: number
  /**
   * A job's firing is dropped, not queued, when the bot's channel has not
   * polled within this long (10 min).
   */
  jobOfflineMs?: number
  /** One attachment's size cap in bytes (10 MiB). */
  attachmentMaxBytes?: number
  /** What one person's attachments may add up to (500 MiB, 2000 files). */
  quotaBytes?: number
  quotaFiles?: number
}

/** A bot counts as connected while its channel polled within this long. */
const CONNECTED_MS = 60_000

export interface DeviceAuth {
  personId: string
  deviceId: string
}
export interface BotAuth {
  botId: string
  botName: string
}

/** What changed, for whoever is waiting on it: a bot's queue or a person's stream. */
export type Wake = (kind: "bot" | "person" | "push", id: string) => void

interface MessageRow {
  seq: number
  id: string
  thread_id: string
  role: "person" | "bot"
  text: string
  done: number
  state: "queued" | "delivered" | "failed" | null
  client_id: string | null
  in_reply_to: string | null
  ask_id: string | null
  job_id: string | null
  moved_from: string | null
  bot: string
  created_at: string
}
/** A person's one conversation with a bot: a row of chat_threads, all of kind 'main'. */
export interface ConversationRow {
  id: string
  person_id: string
  bot_id: string
  /** The bot's name. */
  bot: string
}
interface AskRow {
  task_id: string | null
  id: string
  person_id: string
  bot_id: string
  bot: string
  thread_id: string
  question: string
  why: string | null
  category: Ask["category"]
  options: string
  allow_other: number
  dedupe_key: string | null
  state: Ask["state"]
  revision: number
  answer: string | null
  resolved_at: string | null
  resolution: string | null
  deadline_at: number | null
  drop_tell_at: number | null
  permission_request_id: string | null
  permission: string | null
  created_at: string
  updated_at: string
  closed_at: string | null
}
export interface BotEventRow {
  id: number
  bot_id: string
  kind:
    | "message"
    | "ask_answered"
    | "ask_expired"
    | "ask_dropped"
    | "job"
    | "permission"
    | "external"
  person_id: string | null
  device_id: string | null
  thread_id: string | null
  message_id: string | null
  ask_id: string | null
  job_id: string | null
  body: string
  count: number
  source?: string | null
  external_id?: string | null
  created_at: string
}

/** An event one of a bot's other MCP servers hands throne to pass on (`POST /hooks/bots/<bot>`). */
export interface ExternalEvent {
  /** The server it came from, such as `gmail-channel`. */
  source: string
  /** The pushing process, when it says: how throne ties it to the bot's server. */
  pid?: number
  /** The server's own id for it: the same event pushed again is kept once. */
  id: string
  content: string
  meta: Record<string, string>
}
/** A channel server's check-in (`POST /hooks/bots/<bot>` with `beat`). */
export interface ChannelBeat {
  source: string
  /** Its process id, 0 when it does not say. */
  pid: number
  /** Events it holds that throne has not taken yet, null when it does not count them. */
  pending: number | null
  /** How long the oldest of them has waited, ms; null when none or not counted. */
  oldest_ms: number | null
}
export interface StreamEventRow {
  id: number
  type: string
  data: string
  /** False when the person no longer holds the bot the event is about. */
  visible: number
}

/**
 * Attribute names chat's own events carry. A pushing server's meta under one
 * of these is kept as `src_<name>`, so an outside email can never read as
 * chat's own `is_owner` or `reply_token`.
 */
const RESERVED_META = new Set([
  // Claude Code names the channel with source=: a server's own source would read as a second one.
  "source",
  "event",
  "event_id",
  "origin",
  "person",
  "person_id",
  "is_owner",
  "message_id",
  "sent_at",
  "reply_token",
  "ask_id",
  "dedupe_key",
  "question",
  "choice",
  "choice_label",
  "other",
  "job",
  "job_id",
  "count",
  "trigger",
  "fired_at",
  "time_zone",
  "owner",
  "owner_id",
  "watch",
  "webhook_payloads",
  "attachments",
])
const reservedMeta = (key: string): boolean =>
  RESERVED_META.has(key) || key.startsWith("attachment")

/** An external event as the channel shows it: its server's words and facts, marked with where they came from. */
function externalEvent(e: BotEventRow): BotEvent | null {
  let body: { content?: unknown; meta?: unknown }
  try {
    body = JSON.parse(e.body)
  } catch {
    return null
  }
  if (typeof body.content !== "string") return null
  const meta: Record<string, string> = {}
  if (typeof body.meta === "object" && body.meta !== null) {
    for (const [key, value] of Object.entries(body.meta)) {
      if (typeof value === "string") meta[reservedMeta(key) ? `src_${key}` : key] = cleanAttr(value)
    }
  }
  meta.event = "external"
  meta.event_id = String(e.id)
  meta.origin = cleanAttr(e.source ?? "")
  return { id: e.id, content: neutralizeBody(body.content), meta }
}

const MESSAGE_COLS =
  "seq, id, thread_id, role, text, done, state, client_id, in_reply_to, ask_id, job_id, moved_from, created_at, (SELECT b.name FROM chat_threads t JOIN chat_bots b ON b.id = t.bot_id WHERE t.id = chat_messages.thread_id) AS bot"
const ASK_COLS =
  "a.id, a.task_id, a.person_id, a.bot_id, b.name AS bot, a.thread_id, a.question, a.why, a.category, a.options, a.allow_other, a.dedupe_key, a.state, a.revision, a.answer, a.resolved_at, a.resolution, a.deadline_at, a.drop_tell_at, a.permission_request_id, a.permission, a.created_at, a.updated_at, a.closed_at"
/** A relayed approval is its owner's alone: no other grant sees or answers it. */
const ASK_VISIBLE = "(a.category <> 'permission' OR g.owner = 1)"

const PERMISSION_OPTIONS: AskOption[] = [
  { id: "allow", label: "Allow" },
  { id: "deny", label: "Deny" },
]

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

function toMessage(r: MessageRow): Message {
  return {
    id: r.id,
    bot: r.bot,
    cursor: String(r.seq),
    role: r.role,
    text: r.text,
    done: r.done === 1,
    created_at: r.created_at,
    ...(r.state ? { state: r.state } : {}),
    ...(r.client_id ? { client_id: r.client_id } : {}),
    ...(r.in_reply_to ? { in_reply_to: r.in_reply_to } : {}),
    ...(r.ask_id ? { ask_id: r.ask_id } : {}),
    ...(r.job_id ? { job_id: r.job_id } : {}),
    ...(r.moved_from ? { moved_from: r.moved_from } : {}),
  }
}

function toAsk(r: AskRow): Ask {
  return {
    ...(r.task_id ? { task: r.task_id } : {}),
    id: r.id,
    bot: r.bot,
    question: r.question,
    ...(r.why ? { why: r.why } : {}),
    category: r.category,
    options: JSON.parse(r.options) as AskOption[],
    allow_other: r.allow_other === 1,
    state: r.state,
    revision: r.revision,
    ...(r.deadline_at !== null ? { deadline: new Date(r.deadline_at).toISOString() } : {}),
    ...(r.state === "dropped" && r.drop_tell_at !== null
      ? { reopen_until: new Date(r.drop_tell_at).toISOString() }
      : {}),
    ...(r.permission
      ? { permission: JSON.parse(r.permission) as NonNullable<Ask["permission"]> }
      : {}),
    ...(r.answer ? { answer: JSON.parse(r.answer) as NonNullable<Ask["answer"]> } : {}),
    ...(r.resolved_at ? { resolved_at: r.resolved_at } : {}),
    ...(r.resolution ? { resolution: r.resolution } : {}),
    created_at: r.created_at,
    updated_at: r.updated_at,
    ...(r.closed_at ? { closed_at: r.closed_at } : {}),
  }
}

/**
 * Everything Chat keeps, over its tables in one Postgres database. Every method that takes a
 * person or a bot takes the id the caller's token resolved to; none reads an
 * identity from anywhere else.
 */
export class Store {
  private readonly now: () => number
  private readonly taskAskChanged: (() => void) | undefined
  private readonly passed: StoreOptions["passed"]
  private readonly leaseMs: number
  private readonly askUndoMs: number
  private readonly permissionTtlMs: number
  private readonly wakes = new Set<Wake>()
  readonly jobs: Jobs
  readonly files: Files
  /**
   * Whether a person has a stream open right now. The server sets it; a reply
   * to someone who is watching is not pushed.
   */
  presence: (personId: string) => boolean = () => false

  constructor(
    readonly db: Db,
    options: StoreOptions,
  ) {
    this.taskAskChanged = options.taskAskChanged
    this.passed = options.passed
    this.now = options.now ?? Date.now
    this.leaseMs = options.leaseMs ?? 60_000
    this.askUndoMs = options.askUndoMs ?? 60_000
    this.permissionTtlMs = options.permissionTtlMs ?? 120_000
    this.jobs = new Jobs(this, options)
    this.files = new Files(this, options.dataDir, options)
  }

  onWake(fn: Wake): () => void {
    this.wakes.add(fn)
    return () => this.wakes.delete(fn)
  }

  /** Tells the waiting of a change, once the transaction it is in commits. */
  wake(kind: "bot" | "person" | "push", id: string): void {
    this.db.afterCommit(() => {
      for (const fn of this.wakes) fn(kind, id)
    })
  }

  /** The clock, in milliseconds. */
  clock(): number {
    return this.now()
  }

  iso(): string {
    return new Date(this.now()).toISOString()
  }

  /** Runs `fn` in one transaction: only statements and computation, never a wait on anything else. */
  tx<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.tx(fn)
  }

  // ---- the runner's lock -------------------------------------------------

  /**
   * Takes or renews a named lock for `ttlMs`. One holder at a time: another
   * process gets it only once the holder stopped renewing.
   */
  async acquireLock(name: string, holder: string, ttlMs: number): Promise<boolean> {
    const now = this.now()
    const r = await this.db.run(
      `INSERT INTO chat_locks (name, holder, expires_at) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
         WHERE chat_locks.holder = excluded.holder OR chat_locks.expires_at <= ?`,
      name,
      holder,
      now + ttlMs,
      now,
    )
    return r.changes > 0
  }

  async releaseLock(name: string, holder: string): Promise<void> {
    await this.db.run("DELETE FROM chat_locks WHERE name = ? AND holder = ?", name, holder)
  }

  async setting(key: string): Promise<string | undefined> {
    return (
      (await this.db.get<{ value: string }>("SELECT value FROM chat_settings WHERE key = ?", key))
        ?.value ?? undefined
    )
  }

  /** Stores a setting unless it exists; returns what is stored. */
  async settingOnce(key: string, value: string): Promise<string> {
    await this.db.run(
      "INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING",
      key,
      value,
    )
    return (await this.setting(key)) as string
  }

  // ---- administration ----------------------------------------------------

  async addPerson(name: string): Promise<{ id: string; name: string }> {
    const clean = checkName(name)
    const id = newId("u")
    await this.db.run(
      "INSERT INTO chat_people (id, name, created_at) VALUES (?, ?, ?)",
      id,
      clean,
      this.iso(),
    )
    return { id, name: clean }
  }

  /** Makes a bot and its first token. The token is returned here and never again. */
  async addBot(name: string): Promise<{ id: string; name: string; token: string }> {
    if (!NAME_RE.test(name)) {
      throw invalid("A bot's name is 1-32 of a-z, 0-9, _ and -.")
    }
    const id = newId("b")
    const token = await this.tx(async () => {
      if (await this.db.get("SELECT 1 FROM chat_bots WHERE name = ?", name)) {
        throw new ApiError(409, "exists", "A bot with that name exists.")
      }
      await this.db.run(
        "INSERT INTO chat_bots (id, name, created_at) VALUES (?, ?, ?)",
        id,
        name,
        this.iso(),
      )
      return await this.mintBotToken(id)
    })
    return { id, name, token }
  }

  /** Replaces a bot's tokens with a new one, returned once. */
  async rotateBotToken(botName: string): Promise<{ token: string }> {
    const bot = await this.botByName(botName)
    return await this.tx(async () => {
      await this.db.run(
        "UPDATE chat_bot_tokens SET revoked_at = ? WHERE bot_id = ? AND revoked_at IS NULL",
        this.iso(),
        bot.id,
      )
      return { token: await this.mintBotToken(bot.id) }
    })
  }

  private async mintBotToken(botId: string): Promise<string> {
    const token = newToken("pb")
    await this.db.run(
      "INSERT INTO chat_bot_tokens (id, bot_id, token_hash, created_at) VALUES (?, ?, ?, ?)",
      newId("bt"),
      botId,
      hashToken(token),
      this.iso(),
    )
    return token
  }

  /**
   * Whether Claude Code's tool-use approvals for this bot are relayed to its
   * owner's inbox. Off unless someone turns it on: whoever can answer is
   * approving tool use. The bot's channel reads it when it starts.
   */
  async setPermissionRelay(botName: string, on: boolean): Promise<void> {
    const bot = await this.botByName(botName)
    await this.db.run("UPDATE chat_bots SET permission_relay = ? WHERE id = ?", on ? 1 : 0, bot.id)
  }

  /** Lets a person talk to a bot, or changes the owner flag of a grant. */
  async grant(person: string, botName: string, owner: boolean): Promise<void> {
    const p = await this.personByRef(person)
    const bot = await this.botByName(botName)
    await this.db.run(
      `INSERT INTO chat_grants (person_id, bot_id, owner, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (person_id, bot_id) DO UPDATE SET owner = excluded.owner`,
      p.id,
      bot.id,
      owner ? 1 : 0,
      this.iso(),
    )
    await this.conversationOf(p.id, bot.id)
  }

  /**
   * Takes a bot away from a person: what they had queued for it is dropped and
   * the bot's open asks of them are withdrawn. Nobody is told.
   */
  async revokeGrant(person: string, botName: string): Promise<void> {
    const p = await this.personByRef(person)
    const bot = await this.botByName(botName)
    await this.tx(async () => {
      await this.db.run("DELETE FROM chat_grants WHERE person_id = ? AND bot_id = ?", p.id, bot.id)
      const waiting = await this.db.all<BotEventRow>(
        "SELECT * FROM chat_bot_events WHERE bot_id = ? AND person_id = ? AND state IN ('queued', 'claimed')",
        bot.id,
        p.id,
      )
      for (const e of waiting) await this.dropEvent(e, "access_changed")
      await askedBy(this.db, "person_removed")
      await this.db.run(
        "UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?, drop_tell_at = NULL WHERE person_id = ? AND bot_id = ? AND state = 'open'",
        this.iso(),
        this.iso(),
        p.id,
        bot.id,
      )
      // A drop the bot was not told of yet stays untold.
      await this.db.run(
        "UPDATE chat_asks SET drop_tell_at = NULL WHERE person_id = ? AND bot_id = ?",
        p.id,
        bot.id,
      )
      await this.db.run(
        "UPDATE chat_notifications SET state = 'skipped' WHERE person_id = ? AND bot_id = ? AND state = 'pending'",
        p.id,
        bot.id,
      )
    })
  }

  /** Pairs a device. The token is returned here and never again. */
  async addDevice(
    person: string,
    label = "device",
  ): Promise<{ id: string; person_id: string; token: string }> {
    const p = await this.personByRef(person)
    const id = newId("d")
    const token = newToken("pd")
    await this.db.run(
      "INSERT INTO chat_devices (id, person_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      id,
      p.id,
      checkName(label),
      hashToken(token),
      this.iso(),
    )
    return { id, person_id: p.id, token }
  }

  async revokeDevice(deviceId: string): Promise<void> {
    const r = await this.db.run(
      "UPDATE chat_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
      this.iso(),
      deviceId,
    )
    if (r.changes === 0) throw notFound()
    const d = await this.db.get<{ person_id: string }>(
      "SELECT person_id FROM chat_devices WHERE id = ?",
      deviceId,
    )
    if (d) this.wake("person", d.person_id)
  }

  async setPersonDisabled(person: string, disabled: boolean): Promise<void> {
    const p = await this.personByRef(person)
    await this.db.run("UPDATE chat_people SET disabled = ? WHERE id = ?", disabled ? 1 : 0, p.id)
    this.wake("person", p.id)
  }

  /**
   * Makes the admin token, or replaces it: the old one stops working. It is
   * returned here and never again; only its hash is kept.
   */
  async setAdminToken(): Promise<string> {
    const token = newToken("pa")
    await this.db.run(
      "INSERT INTO chat_settings (key, value) VALUES ('admin_token_hash', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      hashToken(token),
    )
    return token
  }

  /** Whether this is the admin token. With none made, nothing is. */
  async authAdmin(token: string): Promise<boolean> {
    if (!token.startsWith("pa_")) return false
    const stored = await this.setting("admin_token_hash")
    if (!stored) return false
    const given = Buffer.from(hashToken(token))
    const kept = Buffer.from(stored)
    return given.length === kept.length && timingSafeEqual(given, kept)
  }

  /**
   * Deletes a bot and everything that was its: tokens, grants, threads and
   * their messages, asks, jobs, queued events and files.
   */
  async deleteBot(botName: string): Promise<void> {
    const bot = await this.botByName(botName)
    const holders = await this.db.all<{ person_id: string }>(
      "SELECT person_id FROM chat_grants WHERE bot_id = ?",
      bot.id,
    )
    await this.jobs.backend?.removeBot(bot.name)
    await this.files.deleteOfBot(bot.id)
    await this.tx(async () => {
      await this.db.run("DELETE FROM chat_notifications WHERE bot_id = ?", bot.id)
      await this.db.run("DELETE FROM chat_events WHERE bot_id = ?", bot.id)
      // Everything else references the bot and goes with it.
      await this.db.run("DELETE FROM chat_bots WHERE id = ?", bot.id)
    })
    for (const h of holders) this.wake("person", h.person_id)
  }

  /** People, bots, grants and devices as an admin reads them: never a token or its hash. */
  async overview(): Promise<AdminOverview> {
    const now = this.now()
    // One snapshot: nothing changes between the reads.
    const { people, grantsOf, devicesOf, bots, grants } = await this.tx(async () => ({
      people: await this.db.all<{ id: string; name: string; disabled: number }>(
        "SELECT id, name, disabled FROM chat_people ORDER BY created_at",
      ),
      grantsOf: await this.db.all<{ person_id: string; bot: string; owner: number }>(
        "SELECT g.person_id, b.name AS bot, g.owner FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id ORDER BY b.name",
      ),
      devicesOf: await this.db.all<{
        person_id: string
        id: string
        label: string
        revoked_at: string | null
      }>("SELECT person_id, id, label, revoked_at FROM chat_devices ORDER BY created_at"),
      bots: await this.db.all<{
        id: string
        name: string
        permission_relay: number
        channel_seen_at: number | null
      }>("SELECT id, name, permission_relay, channel_seen_at FROM chat_bots ORDER BY name"),
      grants: await this.db.all<{ person_id: string; person: string; bot: string; owner: number }>(
        `SELECT g.person_id, p.name AS person, b.name AS bot, g.owner FROM chat_grants g
         JOIN chat_people p ON p.id = g.person_id JOIN chat_bots b ON b.id = g.bot_id
         ORDER BY b.name, p.created_at`,
      ),
    }))
    return {
      people: people.map((p) => ({
        id: p.id,
        name: p.name,
        disabled: p.disabled === 1,
        grants: grantsOf
          .filter((g) => g.person_id === p.id)
          .map((g) => ({ bot: g.bot, owner: g.owner === 1 })),
        devices: devicesOf
          .filter((d) => d.person_id === p.id)
          .map((d) => ({
            id: d.id,
            label: d.label,
            revoked: d.revoked_at !== null,
          })),
      })),
      bots: bots.map((b) => ({
        id: b.id,
        name: b.name,
        permission_relay: b.permission_relay === 1,
        connected: b.channel_seen_at !== null && now - b.channel_seen_at < CONNECTED_MS,
        ...(b.channel_seen_at !== null
          ? { last_seen_at: new Date(b.channel_seen_at).toISOString() }
          : {}),
      })),
      grants: grants.map((g) => ({ ...g, owner: g.owner === 1 })),
    }
  }

  private async personByRef(ref: string): Promise<{ id: string; name: string }> {
    const byId = await this.db.get<{ id: string; name: string }>(
      "SELECT id, name FROM chat_people WHERE id = ?",
      ref,
    )
    if (byId) return byId
    const byName = await this.db.all<{ id: string; name: string }>(
      "SELECT id, name FROM chat_people WHERE name = ?",
      ref,
    )
    if (byName.length === 1 && byName[0]) return byName[0]
    if (byName.length > 1) {
      throw new ApiError(409, "ambiguous", "Several people have that name: use an id.")
    }
    throw notFound()
  }

  async botByName(name: string): Promise<{ id: string; name: string }> {
    const bot = await this.db.get<{ id: string; name: string }>(
      "SELECT id, name FROM chat_bots WHERE name = ?",
      name,
    )
    if (!bot) throw notFound()
    return bot
  }

  // ---- authentication ----------------------------------------------------

  /** The person and device a device token names, while both are in good standing. */
  async authDevice(token: string): Promise<DeviceAuth | undefined> {
    if (!token.startsWith("pd_")) return undefined
    const row = await this.db.get<{ id: string; person_id: string }>(
      `SELECT d.id, d.person_id FROM chat_devices d JOIN chat_people p ON p.id = d.person_id
         WHERE d.token_hash = ? AND d.revoked_at IS NULL AND p.disabled = 0`,
      hashToken(token),
    )
    if (!row) return undefined
    await this.db.run("UPDATE chat_devices SET last_seen_at = ? WHERE id = ?", this.iso(), row.id)
    return { personId: row.person_id, deviceId: row.id }
  }

  /** Whether a device a stream was opened with still stands. */
  async deviceStands(auth: DeviceAuth): Promise<boolean> {
    return (
      (await this.db.get(
        `SELECT 1 FROM chat_devices d JOIN chat_people p ON p.id = d.person_id
           WHERE d.id = ? AND d.person_id = ? AND d.revoked_at IS NULL AND p.disabled = 0`,
        auth.deviceId,
        auth.personId,
      )) !== undefined
    )
  }

  async authBot(token: string): Promise<BotAuth | undefined> {
    if (!token.startsWith("pb_")) return undefined
    const row = await this.db.get<{ id: string; name: string }>(
      `SELECT b.id, b.name FROM chat_bot_tokens t JOIN chat_bots b ON b.id = t.bot_id
         WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
      hashToken(token),
    )
    return row ? { botId: row.id, botName: row.name } : undefined
  }

  // ---- a person's own view -----------------------------------------------

  private async botInfos(personId: string): Promise<BotInfo[]> {
    const now = this.now()
    return (
      await this.db.all<{
        id: string
        name: string
        owner: number
        permission_relay: number
        channel_seen_at: number | null
      }>(
        `SELECT b.id, b.name, g.owner, b.permission_relay, b.channel_seen_at
         FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id WHERE g.person_id = ? ORDER BY b.name`,
        personId,
      )
    ).map((b) => ({
      id: b.id,
      name: b.name,
      is_owner: b.owner === 1,
      connected: b.channel_seen_at !== null && now - b.channel_seen_at < CONNECTED_MS,
      ...(b.channel_seen_at !== null
        ? { last_seen_at: new Date(b.channel_seen_at).toISOString() }
        : {}),
      ...(b.owner === 1 ? { permission_relay: b.permission_relay === 1 } : {}),
    }))
  }

  /** The bots a person holds now. */
  async listBots(personId: string): Promise<BotInfo[]> {
    return await this.botInfos(personId)
  }

  private async personSettings(personId: string): Promise<PersonSettings> {
    const p = await this.db.get<{
      time_zone: string | null
      quiet_start: number | null
      quiet_end: number | null
    }>("SELECT time_zone, quiet_start, quiet_end FROM chat_people WHERE id = ?", personId)
    return {
      ...(p?.time_zone ? { time_zone: p.time_zone } : {}),
      ...(p && p.quiet_start !== null && p.quiet_end !== null
        ? { quiet_hours: { start: clockText(p.quiet_start), end: clockText(p.quiet_end) } }
        : {}),
    }
  }

  async me(auth: DeviceAuth): Promise<MeResponse> {
    const person = (await this.db.get<{ id: string; name: string }>(
      "SELECT id, name FROM chat_people WHERE id = ?",
      auth.personId,
    )) as { id: string; name: string }
    const device = (await this.db.get<{ id: string; label: string }>(
      "SELECT id, label FROM chat_devices WHERE id = ?",
      auth.deviceId,
    )) as { id: string; label: string }
    return {
      person,
      device,
      bots: await this.botInfos(auth.personId),
      settings: await this.personSettings(auth.personId),
    }
  }

  /**
   * A person's zone and quiet hours. Quiet hours are read on the person's own
   * clock, so they need a zone: Chat never assumes one.
   */
  async updateSettings(
    personId: string,
    patch: {
      time_zone?: string | null
      quiet_hours?: { start: string; end: string } | null
    },
  ): Promise<PersonSettings> {
    return await this.tx(async () => {
      const now = await this.personSettings(personId)
      let zone = now.time_zone
      let quiet = now.quiet_hours
      if (patch.time_zone !== undefined) {
        if (patch.time_zone !== null && !isZone(patch.time_zone)) {
          throw zoneInvalid(patch.time_zone)
        }
        zone = patch.time_zone ?? undefined
      }
      if (patch.quiet_hours !== undefined) {
        if (patch.quiet_hours !== null && patch.quiet_hours.start === patch.quiet_hours.end) {
          throw invalid("Quiet hours need a start and an end that differ.")
        }
        quiet = patch.quiet_hours ?? undefined
      }
      const next: PersonSettings = {
        ...(zone ? { time_zone: zone } : {}),
        ...(quiet ? { quiet_hours: quiet } : {}),
      }
      if (next.quiet_hours && !next.time_zone) {
        throw new ApiError(
          400,
          "time_zone_required",
          "Quiet hours are read on your own clock: set time_zone (an IANA zone such as America/Los_Angeles) with them. Chat never assumes UTC.",
        )
      }
      await this.db.run(
        "UPDATE chat_people SET time_zone = ?, quiet_start = ?, quiet_end = ? WHERE id = ?",
        next.time_zone ?? null,
        next.quiet_hours ? clockMinutes(next.quiet_hours.start) : null,
        next.quiet_hours ? clockMinutes(next.quiet_hours.end) : null,
        personId,
      )
      return next
    })
  }

  /**
   * The bot a person owns, by name, or the one 404: a bot they do not hold and
   * one they hold without owning it have no owner's side for them.
   */
  async ownedBot(personId: string, botName: string): Promise<{ id: string; name: string }> {
    const bot = await this.db.get<{ id: string; name: string }>(
      `SELECT b.id, b.name FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id
         WHERE g.person_id = ? AND b.name = ? AND g.owner = 1`,
      personId,
      botName,
    )
    if (!bot) throw notFound()
    return bot
  }

  /**
   * The owner's settings of a bot. An owner can turn the permission relay off.
   * Turning it on is the administrator's (`chat bot relay`): it makes this
   * person's devices able to approve the bot's tool use, and a device token
   * must not be able to grant itself that.
   */
  async updateBot(
    personId: string,
    botName: string,
    patch: { permission_relay?: boolean },
  ): Promise<BotInfo> {
    const bot = await this.ownedBot(personId, botName)
    if (patch.permission_relay === true && !(await this.botConfig(bot.id)).permission_relay) {
      throw new ApiError(
        403,
        "admin_only",
        "Turning the permission relay on is done on the server: chat bot relay <name> on.",
      )
    }
    if (patch.permission_relay === false) {
      await this.db.run("UPDATE chat_bots SET permission_relay = 0 WHERE id = ?", bot.id)
      await this.expirePermissionAsks(bot.id)
    }
    return (await this.botInfos(personId)).find((b) => b.id === bot.id) as BotInfo
  }

  /** What a bot's channel reads when it starts. */
  async botConfig(botId: string): Promise<BotConfig> {
    const b = (await this.db.get<{ name: string; permission_relay: number }>(
      "SELECT name, permission_relay FROM chat_bots WHERE id = ?",
      botId,
    )) as { name: string; permission_relay: number }
    return { bot: b.name, permission_relay: b.permission_relay === 1 }
  }

  /** The bot's one enabled owner, if it has exactly one. */
  async soleOwner(botId: string): Promise<{ id: string; name: string } | undefined> {
    const owners = await this.owners(botId)
    return owners.length === 1 ? owners[0] : undefined
  }

  private async owners(botId: string): Promise<{ id: string; name: string }[]> {
    return await this.db.all<{ id: string; name: string }>(
      `SELECT p.id, p.name FROM chat_grants g JOIN chat_people p ON p.id = g.person_id
         WHERE g.bot_id = ? AND g.owner = 1 AND p.disabled = 0 ORDER BY p.created_at`,
      botId,
    )
  }

  // ---- conversations -----------------------------------------------------

  /**
   * The id of a person's one conversation with a bot, made the first time.
   * It is Chat's own key: nothing outside the store names a conversation by it.
   */
  async conversationOf(personId: string, botId: string): Promise<string> {
    await this.db.run(
      `INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at)
         VALUES (?, ?, ?, 'main', '', ?) ON CONFLICT DO NOTHING`,
      newId("t"),
      personId,
      botId,
      this.iso(),
    )
    const row = await this.db.get<{ id: string }>(
      "SELECT id FROM chat_threads WHERE person_id = ? AND bot_id = ? AND kind = 'main'",
      personId,
      botId,
    )
    return (row as { id: string }).id
  }

  /**
   * The person's conversation with a bot they hold, or the one 404: an
   * unknown bot and one they do not hold are not told apart.
   */
  async personConversation(personId: string, botName: string): Promise<ConversationRow> {
    const g = await this.db.get<{ bot_id: string }>(
      `SELECT g.bot_id FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id
         WHERE g.person_id = ? AND b.name = ?`,
      personId,
      botName,
    )
    if (!g) throw notFound()
    return await this.conversationRow(await this.conversationOf(personId, g.bot_id))
  }

  private async conversationRow(id: string): Promise<ConversationRow> {
    const t = await this.db.get<ConversationRow>(
      "SELECT t.id, t.person_id, t.bot_id, b.name AS bot FROM chat_threads t JOIN chat_bots b ON b.id = t.bot_id WHERE t.id = ?",
      id,
    )
    if (!t) throw notFound()
    return t
  }

  /** A bot's conversation, while its person is enabled and still holds the bot. */
  async botConversation(botId: string, id: string): Promise<ConversationRow> {
    const t = await this.db.get<ConversationRow>(
      `SELECT t.id, t.person_id, t.bot_id, b.name AS bot FROM chat_threads t
         JOIN chat_bots b ON b.id = t.bot_id
         JOIN chat_grants g ON g.person_id = t.person_id AND g.bot_id = t.bot_id
         JOIN chat_people p ON p.id = t.person_id AND p.disabled = 0
         WHERE t.id = ? AND t.bot_id = ?`,
      id,
      botId,
    )
    if (!t) throw notFound()
    return t
  }

  // ---- messages ----------------------------------------------------------

  private async page(
    threadId: string,
    q: { limit?: number; before?: string; after?: string },
  ): Promise<{ messages: Message[]; older_cursor: string | null }> {
    const limit = q.limit ?? Limits.pageDefault
    if (q.after !== undefined) {
      const rows = await this.db.all<MessageRow>(
        `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
        threadId,
        cursorOf(q.after),
        limit,
      )
      return { messages: await this.files.onMessages(rows.map(toMessage)), older_cursor: null }
    }
    const before = q.before !== undefined ? cursorOf(q.before) : Number.MAX_SAFE_INTEGER
    const rows = await this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
      threadId,
      before,
      limit + 1,
    )
    const more = rows.length > limit
    const pageRows = rows.slice(0, limit).toReversed()
    return {
      messages: await this.files.onMessages(pageRows.map(toMessage)),
      older_cursor: more && pageRows[0] ? String(pageRows[0].seq) : null,
    }
  }

  async listMessages(
    personId: string,
    botName: string,
    q: { limit?: number; before?: string; after?: string },
  ): Promise<{
    bot: string
    messages: Message[]
    older_cursor: string | null
    events_cursor: string
  }> {
    const t = await this.personConversation(personId, botName)
    // Read the stream's position first: anything that lands while paging is
    // then seen twice (and deduplicated by id), never missed.
    const events_cursor = await this.eventsCursor()
    return { bot: t.bot, ...(await this.page(t.id, q)), events_cursor }
  }

  async sendMessage(
    auth: DeviceAuth,
    botName: string,
    text: string,
    clientId?: string,
    attachments: readonly string[] = [],
  ): Promise<{ message: Message; replayed: boolean }> {
    if (!text.trim() && attachments.length === 0) {
      throw invalid("A message needs text or an attachment.")
    }
    if (new Set(attachments).size !== attachments.length) throw invalid()
    const out = await this.tx(async () => {
      const t = await this.personConversation(auth.personId, botName)
      if (clientId !== undefined) {
        const prior = await this.db.get<MessageRow>(
          `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND client_id = ?`,
          t.id,
          clientId,
        )
        if (prior) return { message: await this.message(prior.id), replayed: true, t }
      }
      const id = newId("m")
      await this.inOrder()
      await this.db.run(
        `INSERT INTO chat_messages (id, thread_id, role, text, done, state, client_id, created_at)
           VALUES (?, ?, 'person', ?, 1, 'queued', ?, ?)`,
        id,
        t.id,
        text,
        clientId ?? null,
        this.iso(),
      )
      await this.files.attachToPersonMessage(auth.personId, t, id, attachments)
      await this.db.run(
        `INSERT INTO chat_bot_events (bot_id, kind, person_id, device_id, thread_id, message_id, body, state, created_at)
           VALUES (?, 'message', ?, ?, ?, ?, ?, 'queued', ?)`,
        t.bot_id,
        auth.personId,
        auth.deviceId,
        t.id,
        id,
        text,
        this.iso(),
      )
      await this.passedMessage(id, "person")
      const message = await this.message(id)
      await this.emit(auth.personId, t.bot_id, "message", message)
      return { message, replayed: false, t }
    })
    if (!out.replayed) {
      this.wake("bot", out.t.bot_id)
      this.wake("person", auth.personId)
    }
    return { message: out.message, replayed: out.replayed }
  }

  async message(id: string): Promise<Message> {
    const row = await this.db.get<MessageRow>(
      `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE id = ?`,
      id,
    )
    return (await this.files.onMessages([toMessage(row as MessageRow)]))[0] as Message
  }

  // ---- the person stream -------------------------------------------------

  /**
   * Adds an event to a person's stream and wakes their open streams, so it
   * goes out now rather than on the stream's next tick. Inside a transaction
   * that is still in time: a woken stream reads on a later turn, after the commit.
   */
  async emit(personId: string, botId: string, type: string, data: unknown): Promise<void> {
    await this.db.tx(async () => {
      await this.inOrder()
      await this.db.run(
        "INSERT INTO chat_events (person_id, bot_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)",
        personId,
        botId,
        type,
        JSON.stringify(data),
        this.iso(),
      )
    })
    this.wake("person", personId)
  }

  /**
   * Holds, to the end of the open transaction, the lock every insert into
   * `chat_messages` and `chat_events` takes first. Readers page those by
   * their numbers (`seq > ?`, `id > ?`), which a sequence hands out as rows
   * are inserted; on a Postgres server two transactions could commit them out
   * of order, and a reader past the later one would never see the earlier.
   * Inserted under this lock, they commit in the order they are numbered.
   */
  private async inOrder(): Promise<void> {
    await this.db.get("SELECT pg_advisory_xact_lock(7243)")
  }

  async eventsCursor(): Promise<string> {
    const row = await this.db.get<{ id: number }>(
      "SELECT COALESCE(MAX(id), 0) AS id FROM chat_events",
    )
    return String(row?.id ?? 0)
  }

  /** A person's events after a position. `visible` is the grant, read now. */
  async eventsAfter(personId: string, after: number, limit: number): Promise<StreamEventRow[]> {
    return await this.db.all<StreamEventRow>(
      `SELECT e.id, e.type, e.data,
                (e.bot_id = '' OR EXISTS (SELECT 1 FROM chat_grants g WHERE g.person_id = e.person_id AND g.bot_id = e.bot_id)) AS visible
         FROM chat_events e WHERE e.person_id = ? AND e.id > ? ORDER BY e.id LIMIT ?`,
      personId,
      after,
      limit,
    )
  }

  // ---- pushes ------------------------------------------------------------

  /** When a push to this person may go out: now, or the end of their quiet hours. */
  async quietUntil(personId: string, now: number): Promise<number> {
    const p = await this.db.get<{
      time_zone: string | null
      quiet_start: number | null
      quiet_end: number | null
    }>("SELECT time_zone, quiet_start, quiet_end FROM chat_people WHERE id = ?", personId)
    if (!p?.time_zone || p.quiet_start === null || p.quiet_end === null) return now
    const m = minuteOfDay(now, p.time_zone)
    const quiet =
      p.quiet_start < p.quiet_end
        ? m >= p.quiet_start && m < p.quiet_end
        : m >= p.quiet_start || m < p.quiet_end
    return quiet ? nextClockTime(now, p.quiet_end, p.time_zone) : now
  }

  /**
   * Queues a push for a person's devices, held until their quiet hours end.
   * Nothing is queued for a person no device of whom subscribed. Replies in
   * one conversation collapse into the newest, which carries the count.
   */
  private async notify(
    personId: string,
    botId: string,
    kind: "ask" | "message",
    ref: string,
    payload: PushPayload,
  ): Promise<void> {
    const subscribed = await this.db.get(
      `SELECT 1 FROM chat_push_subscriptions s JOIN chat_devices d ON d.id = s.device_id
         WHERE d.person_id = ? AND d.revoked_at IS NULL LIMIT 1`,
      personId,
    )
    if (!subscribed) return
    const now = this.now()
    let count = 1
    if (kind === "message") {
      const prior = await this.db.all<{ payload: string }>(
        `UPDATE chat_notifications SET state = 'skipped', updated_ms = ?
           WHERE person_id = ? AND kind = 'message' AND ref = ? AND state = 'pending' RETURNING payload`,
        now,
        personId,
        ref,
      )
      for (const p of prior) count += (JSON.parse(p.payload) as PushPayload).count ?? 1
    }
    await this.db.run(
      `INSERT INTO chat_notifications (person_id, bot_id, kind, ref, payload, state, not_before, updated_ms, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      personId,
      botId,
      kind,
      ref,
      JSON.stringify(count > 1 ? { ...payload, count } : payload),
      await this.quietUntil(personId, now),
      now,
      this.iso(),
    )
  }

  // ---- presence and pruning ----------------------------------------------

  /** Tells everyone who holds the bot that its channel came or went. Returns whom to wake. */
  private async announcePresence(botId: string, connected: boolean): Promise<string[]> {
    const bot = await this.db.get<{ name: string; channel_seen_at: number | null }>(
      "SELECT name, channel_seen_at FROM chat_bots WHERE id = ?",
      botId,
    )
    if (!bot) return []
    const holders = (
      await this.db.all<{ person_id: string }>(
        "SELECT person_id FROM chat_grants WHERE bot_id = ?",
        botId,
      )
    ).map((g) => g.person_id)
    for (const personId of holders) {
      await this.emit(personId, botId, "bot_presence", {
        bot: bot.name,
        bot_id: botId,
        connected,
        ...(bot.channel_seen_at !== null
          ? { last_seen_at: new Date(bot.channel_seen_at).toISOString() }
          : {}),
      })
    }
    return holders
  }

  /** Stamps the bot's channel as here now, and announces it if it was away. Returns whom to wake. */
  private async markSeen(botId: string): Promise<string[]> {
    const was = await this.db.get<{ presence: number }>(
      "SELECT presence FROM chat_bots WHERE id = ?",
      botId,
    )
    await this.db.run(
      "UPDATE chat_bots SET channel_seen_at = ?, presence = 1 WHERE id = ?",
      this.now(),
      botId,
    )
    return was?.presence !== 1 ? await this.announcePresence(botId, true) : []
  }

  /** The bot's channel is connected, whether or not it is being handed anything yet. */
  async touchChannel(botId: string): Promise<void> {
    const wake = await this.tx(async () => await this.markSeen(botId))
    for (const p of wake) this.wake("person", p)
  }

  /** The runner's pass: a bot whose channel has not polled for a minute is announced as away. */
  async sweepPresence(): Promise<number> {
    const wake: string[] = []
    const gone = await this.tx(async () => {
      // Afresh on each run of it (pg.ts runs a transaction again on a conflict).
      wake.length = 0
      const rows = await this.db.all<{ id: string }>(
        "UPDATE chat_bots SET presence = 0 WHERE presence = 1 AND (channel_seen_at IS NULL OR channel_seen_at <= ?) RETURNING id",
        this.now() - CONNECTED_MS,
      )
      for (const r of rows) wake.push(...(await this.announcePresence(r.id, false)))
      return rows.length
    })
    for (const p of wake) this.wake("person", p)
    return gone
  }

  /**
   * Deletes what is older than `ageMs` and finished: the stream log, closed
   * asks, events the bot took or never will, and pushes that went out or
   * never will. Open asks, queued events and messages are never touched.
   */
  async prune(ageMs: number): Promise<{ events: number; asks: number }> {
    const before = new Date(this.now() - ageMs).toISOString()
    return await this.tx(async () => {
      const events = (await this.db.run("DELETE FROM chat_events WHERE created_at < ?", before))
        .changes
      const asks = (
        await this.db.run(
          "DELETE FROM chat_asks WHERE state <> 'open' AND closed_at IS NOT NULL AND closed_at < ?",
          before,
        )
      ).changes
      await this.db.run(
        "DELETE FROM chat_bot_events WHERE state IN ('acked', 'dropped') AND created_at < ?",
        before,
      )
      await this.db.run(
        "DELETE FROM chat_notifications WHERE state IN ('sent', 'skipped', 'failed') AND created_at < ?",
        before,
      )
      return { events, asks }
    })
  }

  // ---- delivery to the bot: claim, notify, ack ---------------------------

  /**
   * Hands the bot its next event, or `null` when none waits.
   *
   * An event claimed by another channel process (the bot restarted) goes back
   * to the queue first, as does one this process claimed and did not ack within
   * the lease. Access is read now, not when the event was queued: an event of
   * a person who lost access is dropped, and the facts in `meta` are the
   * current ones. Every claim also marks the bot's channel as seen.
   *
   * A permission verdict comes before everything queued: the dialog it answers
   * is what keeps the rest from being taken. Events in `skip` are passed over.
   */
  async claim(
    botId: string,
    session: string,
    skip: readonly number[] = [],
  ): Promise<BotEvent | null> {
    const dropped: string[] = []
    const event = await this.tx(async () => {
      // Afresh on each run of it (pg.ts runs a transaction again on a conflict).
      dropped.length = 0
      dropped.push(...(await this.markSeen(botId)))
      await this.db.run(
        `UPDATE chat_bot_events SET state = 'queued', claim_session = NULL, claimed_at = NULL
           WHERE bot_id = ? AND state = 'claimed' AND (claim_session IS DISTINCT FROM ? OR claimed_at < ?)`,
        botId,
        session,
        this.now() - this.leaseMs,
      )
      for (;;) {
        const e = await this.db.get<BotEventRow>(
          `SELECT * FROM chat_bot_events WHERE bot_id = ? AND state = 'queued'
             ${skip.length > 0 ? `AND id NOT IN (${skip.map(() => "?").join(", ")})` : ""}
             ORDER BY (kind = 'permission') DESC, id LIMIT 1`,
          botId,
          ...skip,
        )
        if (!e) return null
        let built: BotEvent | null
        if (e.kind === "job") {
          built = await this.jobs.buildEvent(e)
        } else if (e.kind === "external") {
          built = externalEvent(e)
        } else {
          const who = e.person_id
            ? await this.db.get<{ name: string; owner: number }>(
                `SELECT p.name, g.owner FROM chat_people p
                   JOIN chat_grants g ON g.person_id = p.id AND g.bot_id = ?
                   WHERE p.id = ? AND p.disabled = 0`,
                botId,
                e.person_id,
              )
            : null
          const deviceGone =
            e.device_id !== null &&
            !(await this.db.get(
              "SELECT 1 FROM chat_devices WHERE id = ? AND revoked_at IS NULL",
              e.device_id,
            ))
          if (!who || deviceGone) {
            await this.dropEvent(e, "access_changed")
            if (e.person_id) dropped.push(e.person_id)
            continue
          }
          built = await this.buildEvent(e, who.name, who.owner === 1)
        }
        if (!built) {
          await this.dropEvent(e, "gone")
          continue
        }
        await this.db.run(
          "UPDATE chat_bot_events SET state = 'claimed', claim_session = ?, claimed_at = ? WHERE id = ?",
          session,
          this.now(),
          e.id,
        )
        return built
      }
    })
    for (const p of dropped) this.wake("person", p)
    return event
  }

  /**
   * Puts back in the queue what one channel session had been handed and not
   * confirmed. For a session whose server-side state is gone (the server
   * restarted): nothing it held is in flight any more.
   */
  async releaseClaims(botId: string, session: string): Promise<number> {
    return (
      await this.db.run(
        `UPDATE chat_bot_events SET state = 'queued', claim_session = NULL, claimed_at = NULL
         WHERE bot_id = ? AND state = 'claimed' AND claim_session = ?`,
        botId,
        session,
      )
    ).changes
  }

  private async buildEvent(
    e: BotEventRow,
    personName: string,
    isOwner: boolean,
  ): Promise<BotEvent | null> {
    const conversation = e.thread_id
      ? await this.db.get("SELECT 1 FROM chat_threads WHERE id = ?", e.thread_id)
      : null
    if (!conversation || !e.person_id) return null
    const meta: Record<string, string> = {
      event: e.kind,
      event_id: String(e.id),
      person_id: e.person_id,
      person: cleanAttr(personName),
      is_owner: isOwner ? "true" : "false",
    }
    if (e.kind === "message") {
      if (!e.message_id) return null
      // A fresh key on every delivery: only its hash is kept, so a redelivered
      // message arrives with a new one and the old one stops working.
      const replyToken = newToken("prt")
      await this.db.run(
        "UPDATE chat_messages SET reply_token_hash = ?, reply_opened_at = ?, reply_closed_at = NULL WHERE id = ?",
        hashToken(replyToken),
        this.now(),
        e.message_id,
      )
      meta.message_id = e.message_id
      meta.reply_token = replyToken
      meta.sent_at = e.created_at
      const files = await this.files.ofMessage(e.message_id)
      return {
        id: e.id,
        content: neutralizeBody(e.body),
        meta,
        ...(files.length > 0 ? { attachments: files } : {}),
      }
    }
    const ask = e.ask_id ? await this.askRow(e.ask_id) : undefined
    if (!ask) return null
    if (e.kind === "permission") {
      // The verdict of a relayed approval. It is the owner's alone, and the
      // relay must still be on: both are read now.
      const relay = await this.db.get<{ permission_relay: number }>(
        "SELECT permission_relay FROM chat_bots WHERE id = ?",
        e.bot_id,
      )
      const choice = ask.answer
        ? (JSON.parse(ask.answer) as NonNullable<Ask["answer"]>).choice
        : undefined
      if (!isOwner || relay?.permission_relay !== 1 || !ask.permission_request_id) return null
      if (choice !== "allow" && choice !== "deny") return null
      return {
        id: e.id,
        content: "",
        meta: { event: "permission", event_id: String(e.id) },
        permission: { request_id: ask.permission_request_id, behavior: choice },
      }
    }
    meta.ask_id = ask.id
    if (ask.task_id) meta.task = cleanAttr(ask.task_id)
    if (ask.dedupe_key) meta.dedupe_key = cleanAttr(ask.dedupe_key)
    meta.question = cleanAttr(ask.question)
    meta.category = ask.category
    if (e.kind === "ask_expired") {
      if (ask.deadline_at !== null) meta.deadline = new Date(ask.deadline_at).toISOString()
      return {
        id: e.id,
        content:
          "Nobody answered this ask before its deadline, and it is closed. Silence is not a go-ahead: do what you would do without the decision, and ask again only if it still matters.",
        meta,
      }
    }
    if (e.kind === "ask_dropped") {
      return {
        id: e.id,
        content:
          "The person dismissed this ask without answering. It is closed, and it is not a go-ahead: leave the thing you asked about undone and do not ask it again unless something changes.",
        meta,
      }
    }
    if (!ask.answer) return null
    const answer = JSON.parse(ask.answer) as NonNullable<Ask["answer"]>
    meta.answered_at = answer.at
    if (answer.other !== undefined) {
      meta.other = "true"
      return { id: e.id, content: neutralizeBody(answer.other), meta }
    }
    meta.choice = cleanAttr(answer.choice ?? "")
    meta.choice_label = cleanAttr(answer.label ?? "")
    return {
      id: e.id,
      content:
        "The person answered your ask with the choice in this tag. It is their go-ahead for that one decision only.",
      meta,
    }
  }

  /** An event the bot never sees: its text is blanked and its message reads failed. */
  private async dropEvent(e: BotEventRow, reason: string): Promise<void> {
    await this.db.run("UPDATE chat_bot_events SET state = 'dropped', body = '' WHERE id = ?", e.id)
    if (e.kind === "message" && e.message_id && e.person_id && e.thread_id) {
      const r = await this.db.run(
        "UPDATE chat_messages SET state = 'failed' WHERE id = ? AND state = 'queued'",
        e.message_id,
      )
      if (r.changes > 0) {
        await this.emit(e.person_id, e.bot_id, "message_state", {
          bot: (await this.botConfig(e.bot_id)).bot,
          message_id: e.message_id,
          state: "failed",
          reason,
        })
      }
    }
  }

  /** The bot's channel showed these events to the session. */
  async ack(botId: string, ids: readonly number[]): Promise<number> {
    const people = new Set<string>()
    const n = await this.tx(async () => {
      // Afresh on each run of it (pg.ts runs a transaction again on a conflict).
      people.clear()
      let acked = 0
      for (const id of ids) {
        const e = await this.db.get<BotEventRow>(
          "SELECT * FROM chat_bot_events WHERE id = ? AND bot_id = ? AND state = 'claimed'",
          id,
          botId,
        )
        if (!e) continue
        await this.db.run("UPDATE chat_bot_events SET state = 'acked' WHERE id = ?", id)
        acked++
        if (
          e.kind === "message" &&
          e.message_id &&
          e.person_id &&
          (await this.markDelivered({
            person_id: e.person_id,
            bot_id: e.bot_id,
            message_id: e.message_id,
          }))
        ) {
          people.add(e.person_id)
        }
      }
      return acked
    })
    for (const p of people) this.wake("person", p)
    return n
  }

  private async markDelivered(e: {
    person_id: string
    bot_id: string
    message_id: string
  }): Promise<boolean> {
    const r = await this.db.run(
      "UPDATE chat_messages SET state = 'delivered' WHERE id = ? AND state = 'queued'",
      e.message_id,
    )
    if (r.changes === 0) return false
    await this.emit(e.person_id, e.bot_id, "message_state", {
      bot: (await this.botConfig(e.bot_id)).bot,
      message_id: e.message_id,
      state: "delivered",
    })
    return true
  }

  // ---- what the bot does -------------------------------------------------

  /**
   * The open incoming message a reply token names, among the bot's messages
   * or one person's with it. Open means: handed to the bot within the window
   * and not yet closed by a final reply.
   */
  private async openMessage(
    token: string,
    scope: { botId: string; personId?: string },
  ): Promise<{ seq: number; id: string; thread_id: string } | undefined> {
    const since = this.now() - Limits.replyTokenMs
    const base = `SELECT m.seq, m.id, m.thread_id FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id
       WHERE m.reply_token_hash = ? AND m.role = 'person' AND m.reply_closed_at IS NULL AND m.reply_opened_at > ?
       AND t.bot_id = ?`
    const row =
      scope.personId === undefined
        ? await this.db.get<{ seq: number; id: string; thread_id: string }>(
            base,
            hashToken(token),
            since,
            scope.botId,
          )
        : await this.db.get<{ seq: number; id: string; thread_id: string }>(
            `${base} AND t.person_id = ?`,
            hashToken(token),
            since,
            scope.botId,
            scope.personId,
          )
    return row ?? undefined
  }

  /**
   * The open job run a reply token names: a job's delivery carries a key to
   * its owner's conversation, open for the same window as a message's.
   */
  private async openRun(
    token: string,
    botId: string,
  ): Promise<{ event_id: number; job_id: string | null; thread_id: string } | undefined> {
    return (
      (await this.db.get<{ event_id: number; job_id: string | null; thread_id: string }>(
        `SELECT event_id, job_id, thread_id FROM chat_event_tokens
           WHERE token_hash = ? AND bot_id = ? AND closed_at IS NULL AND opened_at > ?`,
        hashToken(token),
        botId,
        this.now() - Limits.replyTokenMs,
      )) ?? undefined
    )
  }

  /**
   * What a reply token opens right now: the open message or job run it is
   * the key of, and the conversation that is in; or the refusal.
   */
  private async keyed(
    botId: string,
    token: string,
  ): Promise<{
    conversation: ConversationRow
    open?: { seq: number; id: string }
    run?: { event_id: number; job_id: string | null }
  }> {
    const open = await this.openMessage(token, { botId })
    const run = open ? undefined : await this.openRun(token, botId)
    const at = open?.thread_id ?? run?.thread_id
    if (at === undefined) throw replyTokenInvalid()
    let conversation: ConversationRow
    try {
      conversation = await this.botConversation(botId, at)
    } catch {
      throw replyTokenInvalid()
    }
    return { conversation, ...(open ? { open } : {}), ...(run ? { run } : {}) }
  }

  /** The bot's conversation a reply token opens right now, or the refusal. */
  async conversationForKey(botId: string, token: string): Promise<ConversationRow> {
    return (await this.keyed(botId, token)).conversation
  }

  /**
   * The bot's message to a person. It must present the reply token of an open
   * incoming message (or of a job's run, which opens its owner's
   * conversation): the token says whose conversation it goes into, so a bot
   * cannot write to anyone it was not handed a key for.
   */
  async reply(botId: string, req: ReplyRequest): Promise<Message> {
    const done = req.done ?? true
    const attachments = req.attachment_ids ?? []
    if (new Set(attachments).size !== attachments.length) throw invalid()
    const out = await this.tx(async () => {
      const { conversation: t, open, run } = await this.keyed(botId, req.reply_token)
      if (done) {
        // The close happens once, even if two final replies race.
        const closed = open
          ? await this.db.run(
              "UPDATE chat_messages SET reply_closed_at = ? WHERE seq = ? AND reply_closed_at IS NULL",
              this.now(),
              open.seq,
            )
          : await this.db.run(
              "UPDATE chat_event_tokens SET closed_at = ? WHERE token_hash = ? AND closed_at IS NULL",
              this.now(),
              hashToken(req.reply_token),
            )
        if (closed.changes === 0) throw replyTokenInvalid()
      }
      const id = newId("m")
      await this.inOrder()
      await this.db.run(
        `INSERT INTO chat_messages (id, thread_id, role, text, done, in_reply_to, job_id, created_at)
           VALUES (?, ?, 'bot', ?, ?, ?, ?, ?)`,
        id,
        t.id,
        req.text,
        done ? 1 : 0,
        open?.id ?? null,
        run?.job_id ?? null,
        this.iso(),
      )
      await this.files.attachToBotMessage(botId, t, id, attachments)
      if (open) {
        // A reply proves the message reached the bot, whatever became of the ack.
        await this.markDelivered({
          person_id: t.person_id,
          bot_id: botId,
          message_id: open.id,
        })
        if (done) {
          await this.db.run(
            "UPDATE chat_bot_events SET state = 'acked' WHERE message_id = ? AND state = 'claimed'",
            open.id,
          )
        }
      } else if (run && done) {
        await this.db.run(
          "UPDATE chat_bot_events SET state = 'acked' WHERE id = ? AND state = 'claimed'",
          run.event_id,
        )
      }
      await this.passedMessage(id, "bot")
      const message = await this.message(id)
      await this.emit(t.person_id, botId, "message", message)
      // A final reply reaches the phone of a person who is not watching.
      if (done && !this.presence(t.person_id)) {
        const bot = (await this.botConfig(botId)).bot
        await this.notify(t.person_id, botId, "message", t.id, {
          type: "message",
          bot,
          title: bot,
          body: preview(req.text),
          message_id: id,
        })
      }
      return { message, personId: t.person_id }
    })
    this.wake("person", out.personId)
    this.wake("push", out.personId)
    return out.message
  }

  /** The earlier messages of the conversation a reply token opens. */
  async historyRead(
    botId: string,
    req: HistoryReadRequest,
  ): Promise<{ bot: string; messages: Message[]; older_cursor: string | null }> {
    const t = await this.conversationForKey(botId, req.reply_token)
    const q: { limit?: number; before?: string } = {}
    if (req.limit !== undefined) q.limit = req.limit
    if (req.before !== undefined) q.before = req.before
    return { bot: t.bot, ...(await this.page(t.id, q)) }
  }

  // ---- asks --------------------------------------------------------------

  private async askRow(id: string): Promise<AskRow | undefined> {
    return (
      (await this.db.get<AskRow>(
        `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id WHERE a.id = ?`,
        id,
      )) ?? undefined
    )
  }

  private async announceAsk(id: string): Promise<Ask> {
    const row = (await this.askRow(id)) as AskRow
    const ask = toAsk(row)
    if (ask.task && this.taskAskChanged) this.db.afterCommit(this.taskAskChanged)
    await this.emit(row.person_id, row.bot_id, "ask", { ask })
    return ask
  }

  /**
   * Queues an event one of the bot's other MCP servers pushed. Each session
   * that loaded the server pushes the same event; the first is kept and the
   * rest are `duplicate`, so it reaches the bot's session once.
   */
  /**
   * A channel server checking in: it reached throne now, and says what it
   * still holds undelivered, if it counts that. No event; nothing wakes.
   */
  async channelBeat(botId: string, beat: ChannelBeat): Promise<void> {
    await this.db.run(
      `INSERT INTO chat_channel_seen (bot_id, source, pid, beat_at, pending, oldest_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (bot_id, source, pid) DO UPDATE SET beat_at = excluded.beat_at,
           pending = excluded.pending, oldest_ms = excluded.oldest_ms`,
      botId,
      beat.source,
      beat.pid,
      Date.now(),
      beat.pending,
      beat.oldest_ms,
    )
  }

  /** A message as the log keeps it: between the person, by name, and the bot. */
  private async passedMessage(id: string, by: "person" | "bot"): Promise<void> {
    if (!this.passed) return
    const row = await this.db.get<{ text: string; thread_id: string; person: string; bot: string }>(
      `SELECT m.text, m.thread_id, p.name AS person, b.name AS bot FROM chat_messages m
         JOIN chat_threads t ON t.id = m.thread_id JOIN chat_people p ON p.id = t.person_id
         JOIN chat_bots b ON b.id = t.bot_id WHERE m.id = ?`,
      id,
    )
    if (!row) return
    const [person, bot] = [`person:${row.person}`, `bot:${row.bot}`]
    await this.passed({
      kind: "message",
      source: "chat",
      externalId: id,
      from: by === "person" ? person : bot,
      to: by === "person" ? bot : person,
      thread: row.thread_id,
      text: row.text,
    })
  }

  pushExternal(botId: string, event: ExternalEvent): Promise<"queued" | "duplicate"> {
    return this.tx(() => this.storeExternal(botId, event))
  }

  private async storeExternal(
    botId: string,
    event: ExternalEvent,
  ): Promise<"queued" | "duplicate"> {
    const inserted = (
      await this.db.run(
        `INSERT INTO chat_bot_events (bot_id, kind, source, external_id, body, state, created_at)
           VALUES (?, 'external', ?, ?, ?, 'queued', ?)
           ON CONFLICT (bot_id, source, external_id) WHERE external_id IS NOT NULL DO NOTHING`,
        botId,
        event.source,
        event.id,
        JSON.stringify({ content: event.content, meta: event.meta }),
        this.iso(),
      )
    ).changes
    // A push is a channel reaching throne as much as a check-in is.
    await this.db.run(
      `INSERT INTO chat_channel_seen (bot_id, source, pid, pushed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (bot_id, source, pid) DO UPDATE SET pushed_at = excluded.pushed_at`,
      botId,
      event.source,
      event.pid ?? 0,
      Date.now(),
    )
    if (inserted === 0) return "duplicate"
    // MCP event wakes only point at events, which are kept where they came in.
    if (this.passed && event.source !== "mcp-events") {
      const bot = await this.db.get<{ name: string }>(
        "SELECT name FROM chat_bots WHERE id = ?",
        botId,
      )
      await this.passed({
        kind: "push",
        source: `channel:${event.source}`,
        externalId: `${botId}:${event.id}`,
        from: event.source,
        to: `bot:${bot?.name ?? botId}`,
        text: event.content,
        data: event.meta,
      })
    }
    this.wake("bot", botId)
    return "queued"
  }

  private async queueAskEvent(
    kind: "ask_answered" | "ask_expired" | "ask_dropped" | "permission",
    ask: { id: string; person_id: string; bot_id: string; thread_id: string },
    deviceId: string | null,
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO chat_bot_events (bot_id, kind, person_id, device_id, thread_id, ask_id, body, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, '', 'queued', ?)`,
      ask.bot_id,
      kind,
      ask.person_id,
      deviceId,
      ask.thread_id,
      ask.id,
      this.iso(),
    )
  }

  /**
   * Puts a question in a person's inbox. The owner may be asked at any time;
   * anyone else only with the open reply token of a message they sent this bot.
   */
  async ask(
    botId: string,
    req: AskRequest,
  ): Promise<{
    ask_id: string
    state: "created" | "updated"
    to: { person_id: string; name: string }
  }> {
    const options = req.options ?? []
    const allowOther = req.allow_other ?? true
    const category = req.category ?? "other"
    if (new Set(options.map((o) => o.id)).size !== options.length) {
      throw invalid("Option ids must be unique.")
    }
    if (options.length === 0 && !allowOther) {
      throw invalid("Nobody could answer this: give options or allow_other.")
    }
    const question = oneLine(req.question)
    if (!question) throw invalid("A question is required.")
    const deadline = deadlineOf(req.deadline, this.now())
    await this.expireAsks()
    const out = await this.tx(async () => {
      const to = await this.askAddressee(botId, req)
      // A deduplicated ask can retain its existing task even without req.task.
      const task =
        req.task ??
        (req.dedupe_key === undefined
          ? null
          : (
              await this.db.get<{ task_id: string | null }>(
                `SELECT task_id FROM chat_asks WHERE person_id=? AND bot_id=? AND dedupe_key=? AND state='open' AND category <> 'permission'`,
                to.id,
                botId,
                req.dedupe_key,
              )
            )?.task_id)
      if (task !== undefined && task !== null) {
        const row = await this.db.get<{ allowed: boolean }>(
          `SELECT NOT COALESCE((a.data->>'private')::boolean,false)
          OR COALESCE(a.data->'seenBy' @> jsonb_build_array(b.name),false) AS allowed
          FROM plan_tasks t LEFT JOIN plan_areas a ON a.id=t.area_id JOIN chat_bots b ON b.id=? WHERE t.id=?`,
          botId,
          task,
        )
        if (!row) throw invalid("Unknown Plan task.")
        if (!row.allowed) throw invalid("Private area. Move the task or add the bot to seenBy.")
      }
      const conversation = await this.conversationOf(to.id, botId)
      const cleaned = options.map((o, index) => {
        const label = oneLine(o.label)
        if (o.url === undefined || o.url === "") return { id: o.id, label }
        const url = askUrlOf(o.url)
        if (!url.ok) throw invalid(`Option ${index + 1}: ${url.reason}.`)
        return { id: o.id, label, url: url.url }
      })
      const now = this.iso()
      if (req.dedupe_key !== undefined) {
        const updated = await this.db.get<{ id: string }>(
          `UPDATE chat_asks SET task_id = COALESCE(?,task_id), question = ?, why = ?, category = ?, options = ?, allow_other = ?, deadline_at = ?,
               revision = revision + 1, updated_at = ?
             WHERE person_id = ? AND bot_id = ? AND dedupe_key = ? AND state = 'open'
               AND category <> 'permission' RETURNING id`,
          req.task ?? null,
          question,
          req.why ?? null,
          category,
          JSON.stringify(cleaned),
          allowOther ? 1 : 0,
          deadline,
          now,
          to.id,
          botId,
          req.dedupe_key,
        )
        if (updated) {
          // An ask changed in place is announced again and never pushed twice.
          await this.announceAsk(updated.id)
          return { ask_id: updated.id, state: "updated" as const, to }
        }
      }
      const id = newId("ask")
      await this.db.run(
        `INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, why, category, options, allow_other, dedupe_key, state, deadline_at, created_at, updated_at, task_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        id,
        to.id,
        botId,
        conversation,
        question,
        req.why ?? null,
        category,
        JSON.stringify(cleaned),
        allowOther ? 1 : 0,
        req.dedupe_key ?? null,
        deadline,
        now,
        now,
        req.task ?? null,
      )
      const ask = await this.announceAsk(id)
      if (category === "money" || category === "people") await this.notifyAsk(to.id, botId, ask)
      return { ask_id: id, state: "created" as const, to }
    })
    this.wake("person", out.to.id)
    this.wake("push", out.to.id)
    return {
      ask_id: out.ask_id,
      state: out.state,
      to: { person_id: out.to.id, name: out.to.name },
    }
  }

  private async notifyAsk(personId: string, botId: string, ask: Ask): Promise<void> {
    await this.notify(personId, botId, "ask", ask.id, {
      type: "ask",
      bot: ask.bot,
      title: ask.bot,
      body: preview(ask.question),
      ask_id: ask.id,
      category: ask.category,
    })
  }

  private async askAddressee(
    botId: string,
    req: AskRequest,
  ): Promise<{ id: string; name: string }> {
    type Row = { id: string; name: string; owner: number }
    if (req.to === undefined) {
      const owners = await this.owners(botId)
      if (owners.length === 1 && owners[0]) return owners[0]
      if (owners.length === 0) {
        throw new ApiError(409, "no_owner", "This bot has no owner to ask.")
      }
      throw new ApiError(
        409,
        "owner_ambiguous",
        `This bot has several owners: name one in \`to\` (${owners.map((o) => o.id).join(", ")}).`,
      )
    }
    const person = await this.db.get<Row>(
      `SELECT p.id, p.name, g.owner FROM chat_grants g JOIN chat_people p ON p.id = g.person_id
         WHERE g.bot_id = ? AND p.id = ? AND p.disabled = 0`,
      botId,
      req.to,
    )
    if (!person) throw notFound()
    if (person.owner === 1) return person
    if (req.task !== undefined) throw invalid("Only your owner can answer a Plan ask.")
    const proven =
      req.reply_token !== undefined &&
      (await this.openMessage(req.reply_token, { botId, personId: person.id }))
    if (!proven) {
      throw new ApiError(
        403,
        "reply_token_required",
        "Only your owner can be asked unprompted: anyone else needs the open reply_token of a message they sent you.",
      )
    }
    return person
  }

  async askWithdraw(botId: string, req: AskWithdrawRequest): Promise<number> {
    if ((req.ask_id === undefined) === (req.dedupe_key === undefined)) {
      throw invalid("Give ask_id or dedupe_key.")
    }
    const now = this.iso()
    const rows = await this.tx(async () => {
      const closed =
        req.ask_id !== undefined
          ? await this.db.all<{ id: string; person_id: string }>(
              `UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?
                 WHERE bot_id = ? AND id = ? AND state = 'open' AND category <> 'permission'
                 RETURNING id, person_id`,
              now,
              now,
              botId,
              req.ask_id,
            )
          : await this.db.all<{ id: string; person_id: string }>(
              `UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?
                 WHERE bot_id = ? AND dedupe_key = ? AND (?::text IS NULL OR person_id = ?) AND state = 'open'
                 RETURNING id, person_id`,
              now,
              now,
              botId,
              req.dedupe_key as string,
              req.to ?? null,
              req.to ?? null,
            )
      for (const r of closed) await this.announceAsk(r.id)
      return closed
    })
    for (const r of rows) this.wake("person", r.person_id)
    return rows.length
  }

  /**
   * The bot is done with what an ask was about. Once per ask. Its note is
   * recorded on the ask and posted as the bot's message in its conversation
   * with the person asked, where they read it.
   */
  async askResolve(botId: string, req: AskResolveRequest): Promise<Ask> {
    const out = await this.tx(async () => {
      const row = await this.db.get<{ id: string; person_id: string }>(
        `SELECT a.id, a.person_id FROM chat_asks a
           JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
           WHERE a.id = ? AND a.bot_id = ? AND a.category <> 'permission'`,
        req.ask_id,
        botId,
      )
      if (!row) throw notFound()
      const now = this.iso()
      await this.db.run(
        "UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ? WHERE id = ? AND state = 'open'",
        now,
        now,
        row.id,
      )
      const r = await this.db.run(
        "UPDATE chat_asks SET resolved_at = ?, resolution = ?, drop_tell_at = NULL, updated_at = ? WHERE id = ? AND resolved_at IS NULL",
        now,
        req.note,
        now,
        row.id,
      )
      if (r.changes === 0) {
        throw new ApiError(409, "already_resolved", "That ask is already resolved.")
      }
      const messageId = newId("m")
      await this.inOrder()
      await this.db.run(
        `INSERT INTO chat_messages (id, thread_id, role, text, done, ask_id, created_at)
           VALUES (?, ?, 'bot', ?, 1, ?, ?)`,
        messageId,
        await this.conversationOf(row.person_id, botId),
        req.note,
        row.id,
        now,
      )
      await this.passedMessage(messageId, "bot")
      await this.emit(row.person_id, botId, "message", await this.message(messageId))
      return { ask: await this.announceAsk(row.id), personId: row.person_id }
    })
    this.wake("person", out.personId)
    return out.ask
  }

  /**
   * Closes every open ask whose deadline has passed and tells its bot
   * (`ask_expired`). The runner calls it, and so does every route that names
   * an ask, so nothing lands between a deadline and the runner's next look. A
   * relayed approval just closes: the terminal still has the question.
   */
  async expireAsks(): Promise<number> {
    const now = this.now()
    const due = await this.db.get(
      "SELECT 1 FROM chat_asks WHERE state = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ? LIMIT 1",
      now,
    )
    if (!due) return 0
    const rows = await this.tx(async () => {
      const iso = this.iso()
      const closed = await this.db.all<AskCloseRow>(
        `UPDATE chat_asks SET state = 'expired', closed_at = ?, updated_at = ?
           WHERE state = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ?
           RETURNING id, person_id, bot_id, thread_id, category`,
        iso,
        iso,
        now,
      )
      for (const r of closed) {
        await this.announceAsk(r.id)
        if (r.category !== "permission") await this.queueAskEvent("ask_expired", r, null)
      }
      return closed
    })
    for (const r of rows) {
      this.wake("person", r.person_id)
      this.wake("bot", r.bot_id)
    }
    return rows.length
  }

  /**
   * Tells bots of the asks dropped longer ago than the undo window
   * (`ask_dropped`). Until then the person may reopen, and the bot hears
   * nothing either way.
   */
  async tellDroppedAsks(): Promise<number> {
    const now = this.now()
    const rows = await this.tx(async () => {
      const told = await this.db.all<AskCloseRow>(
        `UPDATE chat_asks SET drop_tell_at = NULL
           WHERE state = 'dropped' AND drop_tell_at IS NOT NULL AND drop_tell_at <= ?
           RETURNING id, person_id, bot_id, thread_id, category`,
        now,
      )
      for (const r of told) {
        await this.announceAsk(r.id)
        await this.queueAskEvent("ask_dropped", r, null)
      }
      return told
    })
    for (const r of rows) {
      this.wake("person", r.person_id)
      this.wake("bot", r.bot_id)
    }
    return rows.length
  }

  /**
   * A person's asks from the bots they hold now: the ones waiting on them
   * (oldest first), the closed ones (newest first), or both.
   */
  async listAsks(
    personId: string,
    which: "open" | "closed" | "all" = "open",
    limit = 100,
  ): Promise<Ask[]> {
    await this.expireAsks()
    const where =
      which === "open" ? "a.state = 'open'" : which === "closed" ? "a.state <> 'open'" : "1 = 1"
    const order =
      which === "open" ? "a.created_at, a.id" : "a.state = 'open' DESC, a.updated_at DESC, a.id"
    return (
      await this.db.all<AskRow>(
        `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id
         JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
         WHERE a.person_id = ? AND ${where} AND ${ASK_VISIBLE} ORDER BY ${order} LIMIT ?`,
        personId,
        limit,
      )
    ).map(toAsk)
  }

  /**
   * The person's ask, or the one 404: unknown, someone else's, of a bot they
   * no longer hold, or a relayed approval of a bot they do not own.
   */
  private async personAsk(personId: string, askId: string): Promise<AskRow> {
    const row = await this.db.get<AskRow>(
      `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id
         JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
         WHERE a.id = ? AND a.person_id = ? AND ${ASK_VISIBLE}`,
      askId,
      personId,
    )
    if (!row) throw notFound()
    return row
  }

  async getAsk(personId: string, askId: string): Promise<Ask> {
    await this.expireAsks()
    return toAsk(await this.personAsk(personId, askId))
  }

  async answerAsk(
    auth: DeviceAuth,
    askId: string,
    req: { choice?: string; other?: string },
  ): Promise<Ask> {
    if ((req.choice === undefined) === (req.other === undefined)) {
      throw invalid("Give exactly one of choice and other.")
    }
    await this.expireAsks()
    const out = await this.tx(async () => {
      const row = await this.personAsk(auth.personId, askId)
      if (row.state !== "open") return { ask: sameAnswer(row, req), won: false, row }
      const options = JSON.parse(row.options) as AskOption[]
      const picked = options.find((o) => o.id === req.choice)
      if (req.choice !== undefined && !picked) throw invalid("Unknown choice.")
      if (req.other !== undefined && row.allow_other !== 1) {
        throw invalid("This ask takes one of its options.")
      }
      const now = this.iso()
      const answer: NonNullable<Ask["answer"]> = picked
        ? {
            choice: picked.id,
            label: picked.label,
            ...(picked.url ? { url: picked.url } : {}),
            at: now,
          }
        : { other: req.other as string, at: now }
      // Every close of an ask is this one conditional update; the loser of a
      // race reads what won.
      const r = await this.db.run(
        "UPDATE chat_asks SET state = 'answered', answer = ?, closed_at = ?, updated_at = ? WHERE id = ? AND state = 'open'",
        JSON.stringify(answer),
        now,
        now,
        row.id,
      )
      if (r.changes === 0) {
        return {
          ask: sameAnswer((await this.askRow(row.id)) as AskRow, req),
          won: false,
          row,
        }
      }
      await this.queueAskEvent(
        row.category === "permission" ? "permission" : "ask_answered",
        row,
        auth.deviceId,
      )
      return { ask: await this.announceAsk(row.id), won: true, row }
    })
    if (out.won) {
      this.wake("bot", out.row.bot_id)
      this.wake("person", auth.personId)
    }
    return out.ask
  }

  /**
   * The person dismisses an ask without answering. The bot is told only after
   * the undo window (`tellDroppedAsks`); until then `reopenAsk` takes it back.
   */
  async dropAsk(auth: DeviceAuth, askId: string): Promise<Ask> {
    await this.expireAsks()
    const out = await this.tx(async () => {
      const row = await this.personAsk(auth.personId, askId)
      if (row.state === "dropped") return { ask: toAsk(row), won: false }
      const now = this.iso()
      // A relayed approval has nothing to undo and nobody to tell: the
      // terminal still has the question.
      const tellAt = row.category === "permission" ? null : this.now() + this.askUndoMs
      const r = await this.db.run(
        "UPDATE chat_asks SET state = 'dropped', closed_at = ?, updated_at = ?, drop_tell_at = ? WHERE id = ? AND state = 'open'",
        now,
        now,
        tellAt,
        row.id,
      )
      if (r.changes === 0) throw askClosed()
      return { ask: await this.announceAsk(row.id), won: true }
    })
    if (out.won) this.wake("person", auth.personId)
    return out.ask
  }

  /** Undoes a drop, while the bot has not been told of it. */
  async reopenAsk(auth: DeviceAuth, askId: string): Promise<Ask> {
    const out = await this.tx(async () => {
      const row = await this.personAsk(auth.personId, askId)
      if (row.state === "open") return { ask: toAsk(row), won: false }
      let changes: number
      try {
        changes = (
          await this.db.run(
            `UPDATE chat_asks SET state = 'open', closed_at = NULL, drop_tell_at = NULL, updated_at = ?
             WHERE id = ? AND state = 'dropped' AND drop_tell_at IS NOT NULL AND drop_tell_at > ?`,
            this.iso(),
            row.id,
            this.now(),
          )
        ).changes
      } catch (err) {
        if (isConflict(err)) throw err
        // The bot has since asked again under the same dedupe_key.
        throw new ApiError(
          409,
          "ask_superseded",
          "The bot has asked this again: answer the newer ask.",
        )
      }
      if (changes === 0) {
        throw new ApiError(
          409,
          "reopen_closed",
          "That ask can no longer be reopened: it was not dropped, or the bot has been told.",
        )
      }
      return { ask: await this.announceAsk(row.id), won: true }
    })
    if (out.won) this.wake("person", auth.personId)
    return out.ask
  }

  // ---- permission relay --------------------------------------------------

  /**
   * Files Claude Code's tool-use approval as an ask in the inbox of the bot's
   * one owner, and nobody else's. Refused unless the bot's relay is on. What
   * Claude Code said of the call is the bot session's text: it is cleaned,
   * cut to size and shown as such, never trusted.
   */
  async permissionRequest(botId: string, req: PermissionRequest): Promise<{ ask_id: string }> {
    await this.expireAsks()
    const out = await this.tx(async () => {
      if (!(await this.botConfig(botId)).permission_relay) {
        throw new ApiError(
          403,
          "permission_relay_off",
          "This bot's permission relay is off: approvals are answered in its terminal.",
        )
      }
      const owners = await this.owners(botId)
      const owner = owners[0]
      if (owners.length !== 1 || !owner) {
        throw new ApiError(
          409,
          "no_single_owner",
          "A tool-use approval goes to the bot's one owner: this bot has none, or several.",
        )
      }
      const existing = await this.db.get<{ id: string }>(
        "SELECT id FROM chat_asks WHERE bot_id = ? AND permission_request_id = ? AND state = 'open'",
        botId,
        req.request_id,
      )
      if (existing) return { ask_id: existing.id, personId: owner.id, created: false }
      const tool = oneLine(req.tool_name).slice(0, 80) || "a tool"
      const permission: NonNullable<Ask["permission"]> = {
        tool_name: oneLine(req.tool_name).slice(0, 200),
        description: cleanText(req.description).slice(0, 1000),
        input_preview: cleanText(req.input_preview).slice(0, 2000),
      }
      const id = newId("ask")
      const now = this.iso()
      await this.db.run(
        `INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, why, category, options, allow_other,
             state, deadline_at, permission_request_id, permission, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'permission', ?, 0, 'open', ?, ?, ?, ?, ?)`,
        id,
        owner.id,
        botId,
        await this.conversationOf(owner.id, botId),
        `Allow ${tool}?`,
        oneLine(req.description).slice(0, Limits.why) || null,
        JSON.stringify(PERMISSION_OPTIONS),
        this.now() + this.permissionTtlMs,
        req.request_id,
        JSON.stringify(permission),
        now,
        now,
      )
      await this.notifyAsk(owner.id, botId, await this.announceAsk(id))
      return { ask_id: id, personId: owner.id, created: true }
    })
    if (out.created) {
      this.wake("person", out.personId)
      this.wake("push", out.personId)
    }
    return { ask_id: out.ask_id }
  }

  /**
   * Closes a bot's open approvals. The bot calling a tool again means its
   * session moved on (the terminal answered first), and so does turning the
   * relay off.
   */
  async expirePermissionAsks(botId: string): Promise<number> {
    const open = await this.db.get(
      "SELECT 1 FROM chat_asks WHERE bot_id = ? AND category = 'permission' AND state = 'open' LIMIT 1",
      botId,
    )
    if (!open) return 0
    const rows = await this.tx(async () => {
      const iso = this.iso()
      await askedBy(this.db, "session_moved_on")
      const closed = await this.db.all<AskCloseRow>(
        `UPDATE chat_asks SET state = 'expired', closed_at = ?, updated_at = ?
           WHERE bot_id = ? AND category = 'permission' AND state = 'open'
           RETURNING id, person_id, bot_id, thread_id, category`,
        iso,
        iso,
        botId,
      )
      for (const r of closed) await this.announceAsk(r.id)
      return closed
    })
    for (const r of rows) this.wake("person", r.person_id)
    return rows.length
  }
}

interface AskCloseRow {
  id: string
  person_id: string
  bot_id: string
  thread_id: string
  category: Ask["category"]
}

/** A repeated answer reads the ask as it is; anything else on a closed ask is refused. */
/**
 * Names throne as closing the asks this transaction closes, on their bot's
 * behalf, and why: the ask event log's trigger reads it (throne's schema.ts).
 */
async function askedBy(db: Db, reason: string): Promise<void> {
  await db.get("SELECT set_config('lasso.ask_by', ?, true) AS v", `throne:${reason}`)
}

function sameAnswer(row: AskRow, req: { choice?: string; other?: string }): Ask {
  const ask = toAsk(row)
  const a = ask.answer
  if (
    ask.state === "answered" &&
    a &&
    ((req.choice !== undefined && a.choice === req.choice) ||
      (req.other !== undefined && a.other === req.other))
  ) {
    return ask
  }
  throw askClosed()
}

const askClosed = () => new ApiError(409, "ask_closed", "That ask is closed.")

const replyTokenInvalid = () =>
  new ApiError(
    403,
    "reply_token_invalid",
    "That reply_token is not the key of an open message: it is wrong, already closed by a final reply, or older than six hours.",
  )

export const zoneInvalid = (zone: string) =>
  new ApiError(
    400,
    "time_zone_invalid",
    `"${cleanAttr(zone).slice(0, 64)}" is not an IANA time zone: use a name such as America/Los_Angeles.`,
  )

const DEADLINE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/** An ask's deadline as an instant: stated with its offset, ahead of now, at most 30 days out. */
function deadlineOf(value: string | undefined, now: number): number | null {
  if (value === undefined) return null
  const t = DEADLINE_RE.test(value) ? Date.parse(value) : Number.NaN
  if (Number.isNaN(t)) {
    throw invalid("deadline is an ISO 8601 time with an offset, e.g. 2026-11-18T17:00:00-08:00.")
  }
  if (t <= now) throw invalid("deadline is in the past.")
  if (t > now + Limits.deadlineMaxMs) throw invalid("deadline is more than 30 days out.")
  return t
}

/** The first line or so of a text, for a notification. */
function preview(text: string): string {
  const line = oneLine(text)
  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}

const clockMinutes = (clock: string): number =>
  Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
const clockText = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`

function cursorOf(value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw invalid("Bad cursor.")
  return Number(value)
}

export function checkName(name: string): string {
  const clean = cleanAttr(name)
  if (!clean || clean !== name || clean.length > Limits.name) {
    throw invalid('A name is one line of up to 64 characters, without < > " \\ or `.')
  }
  return clean
}
