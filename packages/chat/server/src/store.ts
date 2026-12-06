import type { Database } from "bun:sqlite"
import { timingSafeEqual } from "node:crypto"
import { dirname, join } from "node:path"
import { askUrlOf } from "@lasso/protocol"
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
  type Thread,
  type ThreadReadRequest,
} from "@lasso/chat-protocol"
import { ApiError, invalid, notFound } from "./errors.ts"
import { Files } from "./files.ts"
import { cleanAttr, cleanText, hashToken, neutralizeBody, newId, newToken, oneLine } from "./ids.ts"
import { Jobs } from "./jobs.ts"
import { isZone, minuteOfDay, nextClockTime } from "./tz.ts"

export interface StoreOptions {
  /** The clock, in milliseconds. Tests move it. */
  now?: () => number
  /**
   * How long a claimed event waits for its ack before the same channel process
   * is handed it again. Another channel process gets it at once.
   */
  leaseMs?: number
  /** Where attachments are kept. Default: `chat-data` beside the database. */
  dataDir?: string
  /** How long a dropped ask can be reopened before the bot is told (60 s). */
  askUndoMs?: number
  /** How long a relayed approval waits for its owner (2 min). */
  permissionTtlMs?: number
  /**
   * A job's firing is dropped, not queued, when the bot's channel has not
   * polled within this long (10 min).
   */
  jobOfflineMs?: number
  /** A scheduled firing found this late (the server was down) is skipped (10 min). */
  jobGraceMs?: number
  /**
   * A one-off (`once_at`) found late, because the server was down or the
   * bot's channel was away at its time, still fires once within this long
   * of its time (1 h); past it, it is marked missed and never fires.
   */
  jobOnceGraceMs?: number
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
  created_at: string
}
export interface ThreadRow {
  id: string
  person_id: string
  bot_id: string
  kind: "main" | "thread"
  title: string
  archived_at: string | null
  created_at: string
}
interface AskRow {
  discussion_thread_id: string | null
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
  kind: "message" | "ask_answered" | "ask_expired" | "ask_dropped" | "job" | "permission"
  person_id: string | null
  device_id: string | null
  thread_id: string | null
  message_id: string | null
  ask_id: string | null
  job_id: string | null
  body: string
  count: number
  created_at: string
}
export interface StreamEventRow {
  id: number
  type: string
  data: string
  /** False when the person no longer holds the bot the event is about. */
  visible: number
}

const MESSAGE_COLS =
  "seq, id, thread_id, role, text, done, state, client_id, in_reply_to, ask_id, job_id, created_at"
const ASK_COLS =
  "a.id, a.person_id, a.bot_id, b.name AS bot, a.thread_id, a.question, a.why, a.category, a.options, a.allow_other, a.dedupe_key, a.state, a.revision, a.answer, a.resolved_at, a.resolution, a.deadline_at, a.drop_tell_at, a.permission_request_id, a.permission, a.created_at, a.updated_at, a.closed_at, a.discussion_thread_id"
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
    thread_id: r.thread_id,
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
  }
}

function toThread(t: ThreadRow & { bot: string; owner: number }): Thread {
  return {
    id: t.id,
    bot: t.bot,
    kind: t.kind,
    title: t.title,
    is_owner: t.owner === 1,
    archived: t.archived_at !== null,
    created_at: t.created_at,
  }
}

function toAsk(r: AskRow): Ask {
  return {
    id: r.id,
    bot: r.bot,
    thread_id: r.thread_id,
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
    ...(r.discussion_thread_id ? { discussion_thread_id: r.discussion_thread_id } : {}),
  }
}

/**
 * Everything Chat keeps, over one SQLite database. Every method that takes a
 * person or a bot takes the id the caller's token resolved to; none reads an
 * identity from anywhere else.
 */
export class Store {
  private readonly now: () => number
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
  /**
   * Told after a person's message lands in a thread (never a replay), outside
   * the transaction: lasso names a new thread from it.
   */
  onPersonMessage: (personId: string, threadId: string) => void = () => {}

  constructor(
    readonly db: Database,
    options: StoreOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.leaseMs = options.leaseMs ?? 60_000
    this.askUndoMs = options.askUndoMs ?? 60_000
    this.permissionTtlMs = options.permissionTtlMs ?? 120_000
    this.jobs = new Jobs(this, options)
    this.files = new Files(
      this,
      options.dataDir ?? join(dirname(db.filename || "chat.db"), "chat-data"),
      options,
    )
  }

  onWake(fn: Wake): () => void {
    this.wakes.add(fn)
    return () => this.wakes.delete(fn)
  }

  wake(kind: "bot" | "person" | "push", id: string): void {
    for (const fn of this.wakes) fn(kind, id)
  }

  /** The clock, in milliseconds. */
  clock(): number {
    return this.now()
  }

  iso(): string {
    return new Date(this.now()).toISOString()
  }

  tx<T>(fn: () => T): T {
    return this.db.transaction(fn).immediate()
  }

  // ---- the runner's lock -------------------------------------------------

  /**
   * Takes or renews a named lock for `ttlMs`. One holder at a time: another
   * process gets it only once the holder stopped renewing.
   */
  acquireLock(name: string, holder: string, ttlMs: number): boolean {
    const now = this.now()
    const r = this.db
      .query(
        `INSERT INTO chat_locks (name, holder, expires_at) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
         WHERE chat_locks.holder = excluded.holder OR chat_locks.expires_at <= ?`,
      )
      .run(name, holder, now + ttlMs, now)
    return r.changes > 0
  }

  releaseLock(name: string, holder: string): void {
    this.db.query("DELETE FROM chat_locks WHERE name = ? AND holder = ?").run(name, holder)
  }

  setting(key: string): string | undefined {
    return (
      this.db
        .query<{ value: string }, [string]>("SELECT value FROM chat_settings WHERE key = ?")
        .get(key)?.value ?? undefined
    )
  }

  /** Stores a setting unless it exists; returns what is stored. */
  settingOnce(key: string, value: string): string {
    this.db
      .query("INSERT INTO chat_settings (key, value) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .run(key, value)
    return this.setting(key) as string
  }

  // ---- administration ----------------------------------------------------

  addPerson(name: string): { id: string; name: string } {
    const clean = checkName(name)
    const id = newId("u")
    this.db
      .query("INSERT INTO chat_people (id, name, created_at) VALUES (?, ?, ?)")
      .run(id, clean, this.iso())
    return { id, name: clean }
  }

  /** Makes a bot and its first token. The token is returned here and never again. */
  addBot(name: string): { id: string; name: string; token: string } {
    if (!NAME_RE.test(name)) {
      throw invalid("A bot's name is 1-32 of a-z, 0-9, _ and -.")
    }
    if (this.db.query("SELECT 1 FROM chat_bots WHERE name = ?").get(name)) {
      throw new ApiError(409, "exists", "A bot with that name exists.")
    }
    const id = newId("b")
    const token = this.tx(() => {
      this.db
        .query("INSERT INTO chat_bots (id, name, created_at) VALUES (?, ?, ?)")
        .run(id, name, this.iso())
      return this.mintBotToken(id)
    })
    return { id, name, token }
  }

  /** Replaces a bot's tokens with a new one, returned once. */
  rotateBotToken(botName: string): { token: string } {
    const bot = this.botByName(botName)
    return this.tx(() => {
      this.db
        .query("UPDATE chat_bot_tokens SET revoked_at = ? WHERE bot_id = ? AND revoked_at IS NULL")
        .run(this.iso(), bot.id)
      return { token: this.mintBotToken(bot.id) }
    })
  }

  private mintBotToken(botId: string): string {
    const token = newToken("pb")
    this.db
      .query("INSERT INTO chat_bot_tokens (id, bot_id, token_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(newId("bt"), botId, hashToken(token), this.iso())
    return token
  }

  /**
   * Whether Claude Code's tool-use approvals for this bot are relayed to its
   * owner's inbox. Off unless someone turns it on: whoever can answer is
   * approving tool use. The bot's channel reads it when it starts.
   */
  setPermissionRelay(botName: string, on: boolean): void {
    const bot = this.botByName(botName)
    this.db.query("UPDATE chat_bots SET permission_relay = ? WHERE id = ?").run(on ? 1 : 0, bot.id)
  }

  /** Lets a person talk to a bot, or changes the owner flag of a grant. */
  grant(person: string, botName: string, owner: boolean): void {
    const p = this.personByRef(person)
    const bot = this.botByName(botName)
    this.db
      .query(
        `INSERT INTO chat_grants (person_id, bot_id, owner, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (person_id, bot_id) DO UPDATE SET owner = excluded.owner`,
      )
      .run(p.id, bot.id, owner ? 1 : 0, this.iso())
    this.ensureMainThread(p.id, bot.id)
  }

  /**
   * Takes a bot away from a person: what they had queued for it is dropped and
   * the bot's open asks of them are withdrawn. Nobody is told.
   */
  revokeGrant(person: string, botName: string): void {
    const p = this.personByRef(person)
    const bot = this.botByName(botName)
    this.tx(() => {
      this.db.query("DELETE FROM chat_grants WHERE person_id = ? AND bot_id = ?").run(p.id, bot.id)
      const waiting = this.db
        .query<BotEventRow, [string, string]>(
          "SELECT * FROM chat_bot_events WHERE bot_id = ? AND person_id = ? AND state IN ('queued', 'claimed')",
        )
        .all(bot.id, p.id)
      for (const e of waiting) this.dropEvent(e, "access_changed")
      this.db
        .query(
          "UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?, drop_tell_at = NULL WHERE person_id = ? AND bot_id = ? AND state = 'open'",
        )
        .run(this.iso(), this.iso(), p.id, bot.id)
      // A drop the bot was not told of yet stays untold.
      this.db
        .query("UPDATE chat_asks SET drop_tell_at = NULL WHERE person_id = ? AND bot_id = ?")
        .run(p.id, bot.id)
      this.db
        .query(
          "UPDATE chat_notifications SET state = 'skipped' WHERE person_id = ? AND bot_id = ? AND state = 'pending'",
        )
        .run(p.id, bot.id)
    })
  }

  /** Pairs a device. The token is returned here and never again. */
  addDevice(person: string, label = "device"): { id: string; person_id: string; token: string } {
    const p = this.personByRef(person)
    const id = newId("d")
    const token = newToken("pd")
    this.db
      .query(
        "INSERT INTO chat_devices (id, person_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, p.id, checkName(label), hashToken(token), this.iso())
    return { id, person_id: p.id, token }
  }

  revokeDevice(deviceId: string): void {
    const r = this.db
      .query("UPDATE chat_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(this.iso(), deviceId)
    if (r.changes === 0) throw notFound()
    const d = this.db
      .query<{ person_id: string }, [string]>("SELECT person_id FROM chat_devices WHERE id = ?")
      .get(deviceId)
    if (d) this.wake("person", d.person_id)
  }

  setPersonDisabled(person: string, disabled: boolean): void {
    const p = this.personByRef(person)
    this.db.query("UPDATE chat_people SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, p.id)
    this.wake("person", p.id)
  }

  /**
   * Makes the admin token, or replaces it: the old one stops working. It is
   * returned here and never again; only its hash is kept.
   */
  setAdminToken(): string {
    const token = newToken("pa")
    this.db
      .query(
        "INSERT INTO chat_settings (key, value) VALUES ('admin_token_hash', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .run(hashToken(token))
    return token
  }

  /** Whether this is the admin token. With none made, nothing is. */
  authAdmin(token: string): boolean {
    if (!token.startsWith("pa_")) return false
    const stored = this.setting("admin_token_hash")
    if (!stored) return false
    const given = Buffer.from(hashToken(token))
    const kept = Buffer.from(stored)
    return given.length === kept.length && timingSafeEqual(given, kept)
  }

  /**
   * Deletes a bot and everything that was its: tokens, grants, threads and
   * their messages, asks, jobs, queued events and files.
   */
  deleteBot(botName: string): void {
    const bot = this.botByName(botName)
    const holders = this.db
      .query<{ person_id: string }, [string]>("SELECT person_id FROM chat_grants WHERE bot_id = ?")
      .all(bot.id)
    this.files.deleteOfBot(bot.id)
    this.tx(() => {
      this.db.query("DELETE FROM chat_notifications WHERE bot_id = ?").run(bot.id)
      this.db.query("DELETE FROM chat_events WHERE bot_id = ?").run(bot.id)
      // Everything else references the bot and goes with it.
      this.db.query("DELETE FROM chat_bots WHERE id = ?").run(bot.id)
    })
    for (const h of holders) this.wake("person", h.person_id)
  }

  /** People, bots, grants and devices as an admin reads them: never a token or its hash. */
  overview(): AdminOverview {
    const now = this.now()
    const people = this.db
      .query<{ id: string; name: string; disabled: number }, []>(
        "SELECT id, name, disabled FROM chat_people ORDER BY created_at",
      )
      .all()
    return {
      people: people.map((p) => ({
        id: p.id,
        name: p.name,
        disabled: p.disabled === 1,
        grants: this.db
          .query<{ bot: string; owner: number }, [string]>(
            "SELECT b.name AS bot, g.owner FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id WHERE g.person_id = ? ORDER BY b.name",
          )
          .all(p.id)
          .map((g) => ({ bot: g.bot, owner: g.owner === 1 })),
        devices: this.db
          .query<{ id: string; label: string; revoked_at: string | null }, [string]>(
            "SELECT id, label, revoked_at FROM chat_devices WHERE person_id = ? ORDER BY created_at",
          )
          .all(p.id)
          .map((d) => ({
            id: d.id,
            label: d.label,
            revoked: d.revoked_at !== null,
          })),
      })),
      bots: this.db
        .query<
          { id: string; name: string; permission_relay: number; channel_seen_at: number | null },
          []
        >("SELECT id, name, permission_relay, channel_seen_at FROM chat_bots ORDER BY name")
        .all()
        .map((b) => ({
          id: b.id,
          name: b.name,
          permission_relay: b.permission_relay === 1,
          connected: b.channel_seen_at !== null && now - b.channel_seen_at < CONNECTED_MS,
          ...(b.channel_seen_at !== null
            ? { last_seen_at: new Date(b.channel_seen_at).toISOString() }
            : {}),
        })),
      grants: this.db
        .query<{ person_id: string; person: string; bot: string; owner: number }, []>(
          `SELECT g.person_id, p.name AS person, b.name AS bot, g.owner FROM chat_grants g
           JOIN chat_people p ON p.id = g.person_id JOIN chat_bots b ON b.id = g.bot_id
           ORDER BY b.name, p.created_at`,
        )
        .all()
        .map((g) => ({ ...g, owner: g.owner === 1 })),
    }
  }

  private personByRef(ref: string): { id: string; name: string } {
    const byId = this.db
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM chat_people WHERE id = ?",
      )
      .get(ref)
    if (byId) return byId
    const byName = this.db
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM chat_people WHERE name = ?",
      )
      .all(ref)
    if (byName.length === 1 && byName[0]) return byName[0]
    if (byName.length > 1) {
      throw new ApiError(409, "ambiguous", "Several people have that name: use an id.")
    }
    throw notFound()
  }

  botByName(name: string): { id: string; name: string } {
    const bot = this.db
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM chat_bots WHERE name = ?",
      )
      .get(name)
    if (!bot) throw notFound()
    return bot
  }

  // ---- authentication ----------------------------------------------------

  /** The person and device a device token names, while both are in good standing. */
  authDevice(token: string): DeviceAuth | undefined {
    if (!token.startsWith("pd_")) return undefined
    const row = this.db
      .query<{ id: string; person_id: string }, [string]>(
        `SELECT d.id, d.person_id FROM chat_devices d JOIN chat_people p ON p.id = d.person_id
         WHERE d.token_hash = ? AND d.revoked_at IS NULL AND p.disabled = 0`,
      )
      .get(hashToken(token))
    if (!row) return undefined
    this.db.query("UPDATE chat_devices SET last_seen_at = ? WHERE id = ?").run(this.iso(), row.id)
    return { personId: row.person_id, deviceId: row.id }
  }

  /** Whether a device a stream was opened with still stands. */
  deviceStands(auth: DeviceAuth): boolean {
    return (
      this.db
        .query(
          `SELECT 1 FROM chat_devices d JOIN chat_people p ON p.id = d.person_id
           WHERE d.id = ? AND d.person_id = ? AND d.revoked_at IS NULL AND p.disabled = 0`,
        )
        .get(auth.deviceId, auth.personId) !== null
    )
  }

  authBot(token: string): BotAuth | undefined {
    if (!token.startsWith("pb_")) return undefined
    const row = this.db
      .query<{ id: string; name: string }, [string]>(
        `SELECT b.id, b.name FROM chat_bot_tokens t JOIN chat_bots b ON b.id = t.bot_id
         WHERE t.token_hash = ? AND t.revoked_at IS NULL`,
      )
      .get(hashToken(token))
    return row ? { botId: row.id, botName: row.name } : undefined
  }

  // ---- a person's own view -----------------------------------------------

  private botInfos(personId: string): BotInfo[] {
    const now = this.now()
    return this.db
      .query<
        {
          id: string
          name: string
          owner: number
          permission_relay: number
          channel_seen_at: number | null
        },
        [string]
      >(
        `SELECT b.id, b.name, g.owner, b.permission_relay, b.channel_seen_at
         FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id WHERE g.person_id = ? ORDER BY b.name`,
      )
      .all(personId)
      .map((b) => ({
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
  listBots(personId: string): BotInfo[] {
    return this.botInfos(personId)
  }

  private personSettings(personId: string): PersonSettings {
    const p = this.db
      .query<
        { time_zone: string | null; quiet_start: number | null; quiet_end: number | null },
        [string]
      >("SELECT time_zone, quiet_start, quiet_end FROM chat_people WHERE id = ?")
      .get(personId)
    return {
      ...(p?.time_zone ? { time_zone: p.time_zone } : {}),
      ...(p && p.quiet_start !== null && p.quiet_end !== null
        ? { quiet_hours: { start: clockText(p.quiet_start), end: clockText(p.quiet_end) } }
        : {}),
    }
  }

  me(auth: DeviceAuth): MeResponse {
    const person = this.db
      .query<{ id: string; name: string }, [string]>(
        "SELECT id, name FROM chat_people WHERE id = ?",
      )
      .get(auth.personId) as { id: string; name: string }
    const device = this.db
      .query<{ id: string; label: string }, [string]>(
        "SELECT id, label FROM chat_devices WHERE id = ?",
      )
      .get(auth.deviceId) as { id: string; label: string }
    return {
      person,
      device,
      bots: this.botInfos(auth.personId),
      settings: this.personSettings(auth.personId),
    }
  }

  /**
   * A person's zone and quiet hours. Quiet hours are read on the person's own
   * clock, so they need a zone: Chat never assumes one.
   */
  updateSettings(
    personId: string,
    patch: {
      time_zone?: string | null
      quiet_hours?: { start: string; end: string } | null
    },
  ): PersonSettings {
    return this.tx(() => {
      const now = this.personSettings(personId)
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
      this.db
        .query("UPDATE chat_people SET time_zone = ?, quiet_start = ?, quiet_end = ? WHERE id = ?")
        .run(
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
  ownedBot(personId: string, botName: string): { id: string; name: string } {
    const bot = this.db
      .query<{ id: string; name: string }, [string, string]>(
        `SELECT b.id, b.name FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id
         WHERE g.person_id = ? AND b.name = ? AND g.owner = 1`,
      )
      .get(personId, botName)
    if (!bot) throw notFound()
    return bot
  }

  /**
   * The owner's settings of a bot. An owner can turn the permission relay off.
   * Turning it on is the administrator's (`chat bot relay`): it makes this
   * person's devices able to approve the bot's tool use, and a device token
   * must not be able to grant itself that.
   */
  updateBot(personId: string, botName: string, patch: { permission_relay?: boolean }): BotInfo {
    const bot = this.ownedBot(personId, botName)
    if (patch.permission_relay === true && !this.botConfig(bot.id).permission_relay) {
      throw new ApiError(
        403,
        "admin_only",
        "Turning the permission relay on is done on the server: chat bot relay <name> on.",
      )
    }
    if (patch.permission_relay === false) {
      this.db.query("UPDATE chat_bots SET permission_relay = 0 WHERE id = ?").run(bot.id)
      this.expirePermissionAsks(bot.id)
    }
    return this.botInfos(personId).find((b) => b.id === bot.id) as BotInfo
  }

  /** What a bot's channel reads when it starts. */
  botConfig(botId: string): BotConfig {
    const b = this.db
      .query<{ name: string; permission_relay: number }, [string]>(
        "SELECT name, permission_relay FROM chat_bots WHERE id = ?",
      )
      .get(botId) as { name: string; permission_relay: number }
    return { bot: b.name, permission_relay: b.permission_relay === 1 }
  }

  /** The bot's one enabled owner, if it has exactly one. */
  soleOwner(botId: string): { id: string; name: string } | undefined {
    const owners = this.owners(botId)
    return owners.length === 1 ? owners[0] : undefined
  }

  private owners(botId: string): { id: string; name: string }[] {
    return this.db
      .query<{ id: string; name: string }, [string]>(
        `SELECT p.id, p.name FROM chat_grants g JOIN chat_people p ON p.id = g.person_id
         WHERE g.bot_id = ? AND g.owner = 1 AND p.disabled = 0 ORDER BY p.created_at`,
      )
      .all(botId)
  }

  // ---- threads -----------------------------------------------------------

  ensureMainThread(personId: string, botId: string): string {
    this.db
      .query(
        `INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at)
         VALUES (?, ?, ?, 'main', '', ?) ON CONFLICT DO NOTHING`,
      )
      .run(newId("t"), personId, botId, this.iso())
    const row = this.db
      .query<{ id: string }, [string, string]>(
        "SELECT id FROM chat_threads WHERE person_id = ? AND bot_id = ? AND kind = 'main'",
      )
      .get(personId, botId)
    return (row as { id: string }).id
  }

  /** A person's threads with the bots they hold now; archived ones only when asked. */
  listThreads(personId: string, archived = false): Thread[] {
    return this.db
      .query<ThreadRow & { bot: string; owner: number }, [string, number]>(
        `SELECT t.*, b.name AS bot, g.owner FROM chat_threads t
         JOIN chat_grants g ON g.person_id = t.person_id AND g.bot_id = t.bot_id
         JOIN chat_bots b ON b.id = t.bot_id
         WHERE t.person_id = ? AND (? = 1 OR t.archived_at IS NULL)
         ORDER BY t.kind = 'main' DESC, t.created_at, t.id`,
      )
      .all(personId, archived ? 1 : 0)
      .map(toThread)
  }

  private threadView(threadId: string): Thread {
    const t = this.db
      .query<ThreadRow & { bot: string; owner: number }, [string]>(
        `SELECT t.*, b.name AS bot, g.owner FROM chat_threads t
         JOIN chat_grants g ON g.person_id = t.person_id AND g.bot_id = t.bot_id
         JOIN chat_bots b ON b.id = t.bot_id WHERE t.id = ?`,
      )
      .get(threadId)
    if (!t) throw notFound()
    return toThread(t)
  }

  getThread(personId: string, threadId: string): Thread {
    return this.threadView(this.personThread(personId, threadId).id)
  }

  /**
   * Renames or archives a thread the person opened. The main thread is the
   * standing one: it keeps its place and has no title.
   */
  updateThread(
    personId: string,
    threadId: string,
    patch: { title?: string; archived?: boolean },
  ): Thread {
    const thread = this.tx(() => {
      const t = this.personThread(personId, threadId)
      if (t.kind === "main") {
        throw new ApiError(409, "main_thread", "The main thread cannot be renamed or archived.")
      }
      if (patch.title !== undefined) {
        // A person's title is theirs: nothing names the thread over it.
        this.db
          .query("UPDATE chat_threads SET title = ?, title_by = 'person' WHERE id = ?")
          .run(oneLine(patch.title), t.id)
      }
      if (patch.archived !== undefined) {
        this.db
          .query("UPDATE chat_threads SET archived_at = ? WHERE id = ?")
          .run(patch.archived ? (t.archived_at ?? this.iso()) : null, t.id)
      }
      const view = this.threadView(t.id)
      this.emit(personId, t.bot_id, "thread", { thread: view })
      return view
    })
    this.wake("person", personId)
    return thread
  }

  /**
   * What a thread is named from: its first person message and the first reply
   * after it, cut short; with no person message yet, the bot's first. `provisional` is whether it was never titled by a
   * person, the AI or its maker, so naming it by itself is allowed.
   */
  namingMaterial(threadId: string): {
    personId: string
    kind: "main" | "thread"
    provisional: boolean
    text: string
  } | null {
    const t = this.db
      .query<ThreadRow & { title_by: string | null }, [string]>(
        "SELECT * FROM chat_threads WHERE id = ?",
      )
      .get(threadId)
    if (!t) return null
    const first = this.db
      .query<{ text: string; seq: number }, [string]>(
        "SELECT text, seq FROM chat_messages WHERE thread_id = ? AND role = 'person' AND text <> '' ORDER BY seq LIMIT 1",
      )
      .get(t.id)
    const reply = first
      ? this.db
          .query<{ text: string }, [string, number]>(
            "SELECT text FROM chat_messages WHERE thread_id = ? AND role = 'bot' AND text <> '' AND seq > ? ORDER BY seq LIMIT 1",
          )
          .get(t.id, first.seq)
      : null
    // A thread the bot opened (an ask's) has said something before the person has.
    const opening = first
      ? null
      : this.db
          .query<{ text: string }, [string]>(
            "SELECT text FROM chat_messages WHERE thread_id = ? AND role = 'bot' AND text <> '' ORDER BY seq LIMIT 1",
          )
          .get(t.id)
    const text = [
      first ? `Person: ${first.text.slice(0, 1500)}` : "",
      reply ? `Bot: ${reply.text.slice(0, 1000)}` : "",
      opening ? `Bot: ${opening.text.slice(0, 1500)}` : "",
    ]
      .filter(Boolean)
      .join("\n\n")
    return { personId: t.person_id, kind: t.kind, provisional: t.title_by === null, text }
  }

  /**
   * Titles a thread by its AI name. Without `force` only a provisional title
   * is replaced, so a person's rename always stands; `force` is the person
   * asking for it. Null when nothing changed.
   */
  aiTitleThread(threadId: string, title: string, force = false): Thread | null {
    const out = this.tx(() => {
      const t = this.db
        .query<ThreadRow, [string]>("SELECT * FROM chat_threads WHERE id = ?")
        .get(threadId)
      if (!t || t.kind !== "thread") return null
      const changed = this.db
        .query(
          `UPDATE chat_threads SET title = ?, title_by = 'ai'
           WHERE id = ? AND (? = 1 OR title_by IS NULL)`,
        )
        .run(oneLine(title), t.id, force ? 1 : 0).changes
      if (changed === 0) return null
      const view = this.threadView(t.id)
      this.emit(t.person_id, t.bot_id, "thread", { thread: view })
      return { view, personId: t.person_id }
    })
    if (!out) return null
    this.wake("person", out.personId)
    return out.view
  }

  createThread(personId: string, botName: string, title?: string): Thread {
    const g = this.db
      .query<{ bot_id: string; owner: number }, [string, string]>(
        `SELECT g.bot_id, g.owner FROM chat_grants g JOIN chat_bots b ON b.id = g.bot_id
         WHERE g.person_id = ? AND b.name = ?`,
      )
      .get(personId, botName)
    if (!g) throw notFound()
    const t: Thread = {
      id: newId("t"),
      bot: botName,
      kind: "thread",
      title: oneLine(title ?? ""),
      is_owner: g.owner === 1,
      archived: false,
      created_at: this.iso(),
    }
    this.db
      .query(
        "INSERT INTO chat_threads (id, person_id, bot_id, kind, title, title_by, created_at) VALUES (?, ?, ?, 'thread', ?, ?, ?)",
      )
      // A title given when it is made is the maker's; none is named from its first message.
      .run(t.id, personId, g.bot_id, t.title, t.title === "" ? null : "person", t.created_at)
    return t
  }

  /**
   * The person's thread, or the one 404: an unknown id, another person's
   * thread and a thread of a bot they no longer hold are not told apart.
   */
  personThread(personId: string, threadId: string): ThreadRow {
    const t = this.db
      .query<ThreadRow, [string, string]>(
        `SELECT t.* FROM chat_threads t
         JOIN chat_grants g ON g.person_id = t.person_id AND g.bot_id = t.bot_id
         WHERE t.id = ? AND t.person_id = ?`,
      )
      .get(threadId, personId)
    if (!t) throw notFound()
    return t
  }

  /** A bot's thread, while its person is enabled and still holds the bot. */
  botThread(botId: string, threadId: string): ThreadRow {
    const t = this.db
      .query<ThreadRow, [string, string]>(
        `SELECT t.* FROM chat_threads t
         JOIN chat_grants g ON g.person_id = t.person_id AND g.bot_id = t.bot_id
         JOIN chat_people p ON p.id = t.person_id AND p.disabled = 0
         WHERE t.id = ? AND t.bot_id = ?`,
      )
      .get(threadId, botId)
    if (!t) throw notFound()
    return t
  }

  // ---- messages ----------------------------------------------------------

  private page(
    threadId: string,
    q: { limit?: number; before?: string; after?: string },
  ): { messages: Message[]; older_cursor: string | null } {
    const limit = q.limit ?? Limits.pageDefault
    if (q.after !== undefined) {
      const rows = this.db
        .query<MessageRow, [string, number, number]>(
          `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
        )
        .all(threadId, cursorOf(q.after), limit)
      return { messages: this.files.onMessages(rows.map(toMessage)), older_cursor: null }
    }
    const before = q.before !== undefined ? cursorOf(q.before) : Number.MAX_SAFE_INTEGER
    const rows = this.db
      .query<MessageRow, [string, number, number]>(
        `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
      )
      .all(threadId, before, limit + 1)
    const more = rows.length > limit
    const pageRows = rows.slice(0, limit).toReversed()
    return {
      messages: this.files.onMessages(pageRows.map(toMessage)),
      older_cursor: more && pageRows[0] ? String(pageRows[0].seq) : null,
    }
  }

  listMessages(
    personId: string,
    threadId: string,
    q: { limit?: number; before?: string; after?: string },
  ): {
    thread_id: string
    messages: Message[]
    older_cursor: string | null
    events_cursor: string
  } {
    const t = this.personThread(personId, threadId)
    // Read the stream's position first: anything that lands while paging is
    // then seen twice (and deduplicated by id), never missed.
    const events_cursor = this.eventsCursor()
    return { thread_id: t.id, ...this.page(t.id, q), events_cursor }
  }

  sendMessage(
    auth: DeviceAuth,
    threadId: string,
    text: string,
    clientId?: string,
    attachments: readonly string[] = [],
  ): { message: Message; replayed: boolean } {
    if (!text.trim() && attachments.length === 0) {
      throw invalid("A message needs text or an attachment.")
    }
    if (new Set(attachments).size !== attachments.length) throw invalid()
    const out = this.tx(() => {
      const t = this.personThread(auth.personId, threadId)
      if (clientId !== undefined) {
        const prior = this.db
          .query<MessageRow, [string, string]>(
            `SELECT ${MESSAGE_COLS} FROM chat_messages WHERE thread_id = ? AND client_id = ?`,
          )
          .get(t.id, clientId)
        if (prior) return { message: this.message(prior.id), replayed: true, t }
      }
      const id = newId("m")
      this.db
        .query(
          `INSERT INTO chat_messages (id, thread_id, role, text, done, state, client_id, created_at)
           VALUES (?, ?, 'person', ?, 1, 'queued', ?, ?)`,
        )
        .run(id, t.id, text, clientId ?? null, this.iso())
      this.files.attachToPersonMessage(auth.personId, t, id, attachments)
      // Writing in an archived thread brings it back.
      if (t.archived_at !== null) {
        this.db.query("UPDATE chat_threads SET archived_at = NULL WHERE id = ?").run(t.id)
        this.emit(auth.personId, t.bot_id, "thread", { thread: this.threadView(t.id) })
      }
      this.db
        .query(
          `INSERT INTO chat_bot_events (bot_id, kind, person_id, device_id, thread_id, message_id, body, state, created_at)
           VALUES (?, 'message', ?, ?, ?, ?, ?, 'queued', ?)`,
        )
        .run(t.bot_id, auth.personId, auth.deviceId, t.id, id, text, this.iso())
      const message = this.message(id)
      this.emit(auth.personId, t.bot_id, "message", message)
      return { message, replayed: false, t }
    })
    if (!out.replayed) {
      this.wake("bot", out.t.bot_id)
      this.wake("person", auth.personId)
      try {
        this.onPersonMessage(auth.personId, out.t.id)
      } catch {
        // Naming is a nicety: it never fails a message.
      }
    }
    return { message: out.message, replayed: out.replayed }
  }

  message(id: string): Message {
    const row = this.db
      .query<MessageRow, [string]>(`SELECT ${MESSAGE_COLS} FROM chat_messages WHERE id = ?`)
      .get(id)
    return this.files.onMessages([toMessage(row as MessageRow)])[0] as Message
  }

  // ---- the person stream -------------------------------------------------

  /**
   * Adds an event to a person's stream and wakes their open streams, so it
   * goes out now rather than on the stream's next tick. Inside a transaction
   * that is still in time: a woken stream reads on a later turn, after the commit.
   */
  emit(personId: string, botId: string, type: string, data: unknown): void {
    this.db
      .query(
        "INSERT INTO chat_events (person_id, bot_id, type, data, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(personId, botId, type, JSON.stringify(data), this.iso())
    this.wake("person", personId)
  }

  eventsCursor(): string {
    const row = this.db
      .query<{ id: number }, []>("SELECT COALESCE(MAX(id), 0) AS id FROM chat_events")
      .get()
    return String(row?.id ?? 0)
  }

  /** A person's events after a position. `visible` is the grant, read now. */
  eventsAfter(personId: string, after: number, limit: number): StreamEventRow[] {
    return this.db
      .query<StreamEventRow, [string, number, number]>(
        `SELECT e.id, e.type, e.data,
                (e.bot_id = '' OR EXISTS (SELECT 1 FROM chat_grants g WHERE g.person_id = e.person_id AND g.bot_id = e.bot_id)) AS visible
         FROM chat_events e WHERE e.person_id = ? AND e.id > ? ORDER BY e.id LIMIT ?`,
      )
      .all(personId, after, limit)
  }

  // ---- pushes ------------------------------------------------------------

  /** When a push to this person may go out: now, or the end of their quiet hours. */
  quietUntil(personId: string, now: number): number {
    const p = this.db
      .query<
        { time_zone: string | null; quiet_start: number | null; quiet_end: number | null },
        [string]
      >("SELECT time_zone, quiet_start, quiet_end FROM chat_people WHERE id = ?")
      .get(personId)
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
   * one thread collapse into the newest, which carries the count.
   */
  private notify(
    personId: string,
    botId: string,
    kind: "ask" | "message",
    ref: string,
    payload: PushPayload,
  ): void {
    const subscribed = this.db
      .query(
        `SELECT 1 FROM chat_push_subscriptions s JOIN chat_devices d ON d.id = s.device_id
         WHERE d.person_id = ? AND d.revoked_at IS NULL LIMIT 1`,
      )
      .get(personId)
    if (!subscribed) return
    const now = this.now()
    let count = 1
    if (kind === "message") {
      const prior = this.db
        .query<{ payload: string }, [number, string, string]>(
          `UPDATE chat_notifications SET state = 'skipped', updated_ms = ?
           WHERE person_id = ? AND kind = 'message' AND ref = ? AND state = 'pending' RETURNING payload`,
        )
        .all(now, personId, ref)
      for (const p of prior) count += (JSON.parse(p.payload) as PushPayload).count ?? 1
    }
    this.db
      .query(
        `INSERT INTO chat_notifications (person_id, bot_id, kind, ref, payload, state, not_before, updated_ms, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        personId,
        botId,
        kind,
        ref,
        JSON.stringify(count > 1 ? { ...payload, count } : payload),
        this.quietUntil(personId, now),
        now,
        this.iso(),
      )
  }

  // ---- presence and pruning ----------------------------------------------

  /** Tells everyone who holds the bot that its channel came or went. Returns whom to wake. */
  private announcePresence(botId: string, connected: boolean): string[] {
    const bot = this.db
      .query<{ name: string; channel_seen_at: number | null }, [string]>(
        "SELECT name, channel_seen_at FROM chat_bots WHERE id = ?",
      )
      .get(botId)
    if (!bot) return []
    const holders = this.db
      .query<{ person_id: string }, [string]>("SELECT person_id FROM chat_grants WHERE bot_id = ?")
      .all(botId)
      .map((g) => g.person_id)
    for (const personId of holders) {
      this.emit(personId, botId, "bot_presence", {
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
  private markSeen(botId: string): string[] {
    const was = this.db
      .query<{ presence: number }, [string]>("SELECT presence FROM chat_bots WHERE id = ?")
      .get(botId)
    this.db
      .query("UPDATE chat_bots SET channel_seen_at = ?, presence = 1 WHERE id = ?")
      .run(this.now(), botId)
    return was?.presence !== 1 ? this.announcePresence(botId, true) : []
  }

  /** The bot's channel is connected, whether or not it is being handed anything yet. */
  touchChannel(botId: string): void {
    const wake = this.tx(() => this.markSeen(botId))
    for (const p of wake) this.wake("person", p)
  }

  /** The runner's pass: a bot whose channel has not polled for a minute is announced as away. */
  sweepPresence(): number {
    const wake: string[] = []
    const gone = this.tx(() => {
      const rows = this.db
        .query<{ id: string }, [number]>(
          "UPDATE chat_bots SET presence = 0 WHERE presence = 1 AND (channel_seen_at IS NULL OR channel_seen_at <= ?) RETURNING id",
        )
        .all(this.now() - CONNECTED_MS)
      for (const r of rows) wake.push(...this.announcePresence(r.id, false))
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
  prune(ageMs: number): { events: number; asks: number } {
    const before = new Date(this.now() - ageMs).toISOString()
    return this.tx(() => {
      const events = this.db
        .query("DELETE FROM chat_events WHERE created_at < ?")
        .run(before).changes
      const asks = this.db
        .query(
          "DELETE FROM chat_asks WHERE state <> 'open' AND closed_at IS NOT NULL AND closed_at < ?",
        )
        .run(before).changes
      this.db
        .query("DELETE FROM chat_bot_events WHERE state IN ('acked', 'dropped') AND created_at < ?")
        .run(before)
      this.db
        .query(
          "DELETE FROM chat_notifications WHERE state IN ('sent', 'skipped', 'failed') AND created_at < ?",
        )
        .run(before)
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
   */
  claim(botId: string, session: string): BotEvent | null {
    const dropped: string[] = []
    const event = this.tx(() => {
      dropped.push(...this.markSeen(botId))
      this.db
        .query(
          `UPDATE chat_bot_events SET state = 'queued', claim_session = NULL, claimed_at = NULL
           WHERE bot_id = ? AND state = 'claimed' AND (claim_session IS NOT ? OR claimed_at < ?)`,
        )
        .run(botId, session, this.now() - this.leaseMs)
      for (;;) {
        const e = this.db
          .query<BotEventRow, [string]>(
            "SELECT * FROM chat_bot_events WHERE bot_id = ? AND state = 'queued' ORDER BY id LIMIT 1",
          )
          .get(botId)
        if (!e) return null
        let built: BotEvent | null
        if (e.kind === "job") {
          built = this.jobs.buildEvent(e)
        } else {
          const who = e.person_id
            ? this.db
                .query<{ name: string; owner: number }, [string, string]>(
                  `SELECT p.name, g.owner FROM chat_people p
                   JOIN chat_grants g ON g.person_id = p.id AND g.bot_id = ?
                   WHERE p.id = ? AND p.disabled = 0`,
                )
                .get(botId, e.person_id)
            : null
          const deviceGone =
            e.device_id !== null &&
            !this.db
              .query("SELECT 1 FROM chat_devices WHERE id = ? AND revoked_at IS NULL")
              .get(e.device_id)
          if (!who || deviceGone) {
            this.dropEvent(e, "access_changed")
            if (e.person_id) dropped.push(e.person_id)
            continue
          }
          built = this.buildEvent(e, who.name, who.owner === 1)
        }
        if (!built) {
          this.dropEvent(e, "gone")
          continue
        }
        this.db
          .query(
            "UPDATE chat_bot_events SET state = 'claimed', claim_session = ?, claimed_at = ? WHERE id = ?",
          )
          .run(session, this.now(), e.id)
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
  releaseClaims(botId: string, session: string): number {
    return this.db
      .query(
        `UPDATE chat_bot_events SET state = 'queued', claim_session = NULL, claimed_at = NULL
         WHERE bot_id = ? AND state = 'claimed' AND claim_session = ?`,
      )
      .run(botId, session).changes
  }

  private buildEvent(e: BotEventRow, personName: string, isOwner: boolean): BotEvent | null {
    const thread = e.thread_id
      ? this.db
          .query<ThreadRow, [string]>("SELECT * FROM chat_threads WHERE id = ?")
          .get(e.thread_id)
      : null
    if (!thread || !e.person_id) return null
    const meta: Record<string, string> = {
      event: e.kind,
      event_id: String(e.id),
      person_id: e.person_id,
      person: cleanAttr(personName),
      is_owner: isOwner ? "true" : "false",
      thread_id: thread.id,
      thread_kind: thread.kind,
    }
    if (thread.title) meta.thread_title = cleanAttr(thread.title)
    if (e.kind === "message") {
      if (!e.message_id) return null
      // A fresh key on every delivery: only its hash is kept, so a redelivered
      // message arrives with a new one and the old one stops working.
      const replyToken = newToken("prt")
      this.db
        .query(
          "UPDATE chat_messages SET reply_token_hash = ?, reply_opened_at = ?, reply_closed_at = NULL WHERE id = ?",
        )
        .run(hashToken(replyToken), this.now(), e.message_id)
      meta.message_id = e.message_id
      meta.reply_token = replyToken
      meta.sent_at = e.created_at
      const files = this.files.ofMessage(e.message_id)
      return {
        id: e.id,
        content: neutralizeBody(e.body),
        meta,
        ...(files.length > 0 ? { attachments: files } : {}),
      }
    }
    const ask = e.ask_id ? this.askRow(e.ask_id) : undefined
    if (!ask) return null
    if (e.kind === "permission") {
      // The verdict of a relayed approval. It is the owner's alone, and the
      // relay must still be on: both are read now.
      const relay = this.db
        .query<{ permission_relay: number }, [string]>(
          "SELECT permission_relay FROM chat_bots WHERE id = ?",
        )
        .get(e.bot_id)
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
  private dropEvent(e: BotEventRow, reason: string): void {
    this.db.query("UPDATE chat_bot_events SET state = 'dropped', body = '' WHERE id = ?").run(e.id)
    if (e.kind === "message" && e.message_id && e.person_id && e.thread_id) {
      const r = this.db
        .query("UPDATE chat_messages SET state = 'failed' WHERE id = ? AND state = 'queued'")
        .run(e.message_id)
      if (r.changes > 0) {
        this.emit(e.person_id, e.bot_id, "message_state", {
          thread_id: e.thread_id,
          message_id: e.message_id,
          state: "failed",
          reason,
        })
      }
    }
  }

  /** The bot's channel showed these events to the session. */
  ack(botId: string, ids: readonly number[]): number {
    const people = new Set<string>()
    const n = this.tx(() => {
      let acked = 0
      for (const id of ids) {
        const e = this.db
          .query<BotEventRow, [number, string]>(
            "SELECT * FROM chat_bot_events WHERE id = ? AND bot_id = ? AND state = 'claimed'",
          )
          .get(id, botId)
        if (!e) continue
        this.db.query("UPDATE chat_bot_events SET state = 'acked' WHERE id = ?").run(id)
        acked++
        if (
          e.kind === "message" &&
          e.message_id &&
          e.person_id &&
          e.thread_id &&
          this.markDelivered({
            person_id: e.person_id,
            bot_id: e.bot_id,
            thread_id: e.thread_id,
            message_id: e.message_id,
          })
        ) {
          people.add(e.person_id)
        }
      }
      return acked
    })
    for (const p of people) this.wake("person", p)
    return n
  }

  private markDelivered(e: {
    person_id: string
    bot_id: string
    thread_id: string
    message_id: string
  }): boolean {
    const r = this.db
      .query("UPDATE chat_messages SET state = 'delivered' WHERE id = ? AND state = 'queued'")
      .run(e.message_id)
    if (r.changes === 0) return false
    this.emit(e.person_id, e.bot_id, "message_state", {
      thread_id: e.thread_id,
      message_id: e.message_id,
      state: "delivered",
    })
    return true
  }

  // ---- what the bot does -------------------------------------------------

  /**
   * The open incoming message a reply token names, within one thread or among
   * one person's threads with the bot. Open means: handed to the bot within
   * the window and not yet closed by a final reply.
   */
  private openMessage(
    token: string,
    scope: { threadId: string } | { botId: string; personId: string },
  ): { seq: number; id: string; thread_id: string } | undefined {
    const since = this.now() - Limits.replyTokenMs
    const base = `SELECT m.seq, m.id, m.thread_id FROM chat_messages m JOIN chat_threads t ON t.id = m.thread_id
       WHERE m.reply_token_hash = ? AND m.role = 'person' AND m.reply_closed_at IS NULL AND m.reply_opened_at > ?`
    const row =
      "threadId" in scope
        ? this.db
            .query<{ seq: number; id: string; thread_id: string }, [string, number, string]>(
              `${base} AND m.thread_id = ?`,
            )
            .get(hashToken(token), since, scope.threadId)
        : this.db
            .query<
              { seq: number; id: string; thread_id: string },
              [string, number, string, string]
            >(`${base} AND t.bot_id = ? AND t.person_id = ?`)
            .get(hashToken(token), since, scope.botId, scope.personId)
    return row ?? undefined
  }

  /**
   * The open job run a reply token names: a job's delivery carries a key to
   * its owner's main thread, open for the same window as a message's.
   */
  private openRun(
    token: string,
    botId: string,
    threadId: string,
  ): { event_id: number; job_id: string | null } | undefined {
    return (
      this.db
        .query<{ event_id: number; job_id: string | null }, [string, string, string, number]>(
          `SELECT event_id, job_id FROM chat_event_tokens
           WHERE token_hash = ? AND bot_id = ? AND thread_id = ? AND closed_at IS NULL AND opened_at > ?`,
        )
        .get(hashToken(token), botId, threadId, this.now() - Limits.replyTokenMs) ?? undefined
    )
  }

  /** The bot's thread a reply token opens right now, or the refusal. */
  threadForKey(botId: string, threadId: string, token: string): ThreadRow {
    const t = this.botThread(botId, threadId)
    if (!this.openMessage(token, { threadId: t.id }) && !this.openRun(token, botId, t.id)) {
      throw replyTokenInvalid()
    }
    return t
  }

  /**
   * The bot's message to a person. It must name one of the bot's threads and
   * present the reply token of an open incoming message of that thread (or of
   * a job's run, which opens its owner's main thread), so a bot cannot write
   * into a thread it was not handed a key to.
   */
  reply(botId: string, req: ReplyRequest): Message {
    const done = req.done ?? true
    const attachments = req.attachment_ids ?? []
    if (new Set(attachments).size !== attachments.length) throw invalid()
    const out = this.tx(() => {
      const t = this.botThread(botId, req.thread_id)
      const open = this.openMessage(req.reply_token, { threadId: t.id })
      const run = open ? undefined : this.openRun(req.reply_token, botId, t.id)
      if (!open && !run) throw replyTokenInvalid()
      if (done) {
        // The close happens once, even if two final replies race.
        const closed = open
          ? this.db
              .query(
                "UPDATE chat_messages SET reply_closed_at = ? WHERE seq = ? AND reply_closed_at IS NULL",
              )
              .run(this.now(), open.seq)
          : this.db
              .query(
                "UPDATE chat_event_tokens SET closed_at = ? WHERE token_hash = ? AND closed_at IS NULL",
              )
              .run(this.now(), hashToken(req.reply_token))
        if (closed.changes === 0) throw replyTokenInvalid()
      }
      const id = newId("m")
      this.db
        .query(
          `INSERT INTO chat_messages (id, thread_id, role, text, done, in_reply_to, job_id, created_at)
           VALUES (?, ?, 'bot', ?, ?, ?, ?, ?)`,
        )
        .run(id, t.id, req.text, done ? 1 : 0, open?.id ?? null, run?.job_id ?? null, this.iso())
      this.files.attachToBotMessage(botId, t, id, attachments)
      if (open) {
        // A reply proves the message reached the bot, whatever became of the ack.
        this.markDelivered({
          person_id: t.person_id,
          bot_id: botId,
          thread_id: t.id,
          message_id: open.id,
        })
        if (done) {
          this.db
            .query(
              "UPDATE chat_bot_events SET state = 'acked' WHERE message_id = ? AND state = 'claimed'",
            )
            .run(open.id)
        }
      } else if (run && done) {
        this.db
          .query("UPDATE chat_bot_events SET state = 'acked' WHERE id = ? AND state = 'claimed'")
          .run(run.event_id)
      }
      if (t.archived_at !== null) {
        this.db.query("UPDATE chat_threads SET archived_at = NULL WHERE id = ?").run(t.id)
        this.emit(t.person_id, botId, "thread", { thread: this.threadView(t.id) })
      }
      const message = this.message(id)
      this.emit(t.person_id, botId, "message", message)
      // A final reply reaches the phone of a person who is not watching.
      if (done && !this.presence(t.person_id)) {
        const bot = this.botConfig(botId).bot
        this.notify(t.person_id, botId, "message", t.id, {
          type: "message",
          bot,
          title: bot,
          body: preview(req.text),
          thread_id: t.id,
          message_id: id,
        })
      }
      return { message, personId: t.person_id }
    })
    this.wake("person", out.personId)
    this.wake("push", out.personId)
    return out.message
  }

  threadRead(
    botId: string,
    req: ThreadReadRequest,
  ): { thread_id: string; messages: Message[]; older_cursor: string | null } {
    const t = this.threadForKey(botId, req.thread_id, req.reply_token)
    const q: { limit?: number; before?: string } = {}
    if (req.limit !== undefined) q.limit = req.limit
    if (req.before !== undefined) q.before = req.before
    return { thread_id: t.id, ...this.page(t.id, q) }
  }

  // ---- asks --------------------------------------------------------------

  private askRow(id: string): AskRow | undefined {
    return (
      this.db
        .query<AskRow, [string]>(
          `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id WHERE a.id = ?`,
        )
        .get(id) ?? undefined
    )
  }

  private announceAsk(id: string): Ask {
    const row = this.askRow(id) as AskRow
    const ask = toAsk(row)
    this.emit(row.person_id, row.bot_id, "ask", { ask })
    return ask
  }

  private queueAskEvent(
    kind: "ask_answered" | "ask_expired" | "ask_dropped" | "permission",
    ask: { id: string; person_id: string; bot_id: string; thread_id: string },
    deviceId: string | null,
  ): void {
    this.db
      .query(
        `INSERT INTO chat_bot_events (bot_id, kind, person_id, device_id, thread_id, ask_id, body, state, created_at)
         VALUES (?, ?, ?, ?, ?, ?, '', 'queued', ?)`,
      )
      .run(ask.bot_id, kind, ask.person_id, deviceId, ask.thread_id, ask.id, this.iso())
  }

  /**
   * Puts a question in a person's inbox. The owner may be asked at any time;
   * anyone else only with the open reply token of a message they sent this bot.
   */
  ask(
    botId: string,
    req: AskRequest,
  ): {
    ask_id: string
    state: "created" | "updated"
    to: { person_id: string; name: string }
  } {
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
    this.expireAsks()
    const out = this.tx(() => {
      const to = this.askAddressee(botId, req)
      const threadId = this.askFiledIn(botId, to.id, req.thread_id)
      const cleaned = options.map((o, index) => {
        const label = oneLine(o.label)
        if (o.url === undefined || o.url === "") return { id: o.id, label }
        const url = askUrlOf(o.url)
        if (!url.ok) throw invalid(`Option ${index + 1}: ${url.reason}.`)
        return { id: o.id, label, url: url.url }
      })
      const now = this.iso()
      if (req.dedupe_key !== undefined) {
        const updated = this.db
          .query<
            { id: string },
            [
              string | null,
              string,
              string | null,
              string,
              string,
              number,
              number | null,
              string,
              string,
              string,
              string,
            ]
          >(
            `UPDATE chat_asks SET thread_id = COALESCE(?, thread_id), question = ?, why = ?, category = ?, options = ?, allow_other = ?, deadline_at = ?,
               revision = revision + 1, updated_at = ?
             WHERE person_id = ? AND bot_id = ? AND dedupe_key = ? AND state = 'open'
               AND category <> 'permission' RETURNING id`,
          )
          .get(
            // Asked again without a thread, the ask stays where it is.
            req.thread_id === undefined ? null : threadId,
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
          this.announceAsk(updated.id)
          return { ask_id: updated.id, state: "updated" as const, to }
        }
      }
      const id = newId("ask")
      this.db
        .query(
          `INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, why, category, options, allow_other, dedupe_key, state, deadline_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        )
        .run(
          id,
          to.id,
          botId,
          threadId,
          question,
          req.why ?? null,
          category,
          JSON.stringify(cleaned),
          allowOther ? 1 : 0,
          req.dedupe_key ?? null,
          deadline,
          now,
          now,
        )
      const ask = this.announceAsk(id)
      if (category === "money" || category === "people") this.notifyAsk(to.id, botId, ask)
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

  private notifyAsk(personId: string, botId: string, ask: Ask): void {
    this.notify(personId, botId, "ask", ask.id, {
      type: "ask",
      bot: ask.bot,
      title: ask.bot,
      body: preview(ask.question),
      thread_id: ask.thread_id,
      ask_id: ask.id,
      category: ask.category,
    })
  }

  /**
   * Where an ask is filed: the thread the bot named, which must be one of its
   * threads with that person, or else their main thread.
   */
  private askFiledIn(botId: string, personId: string, threadId: string | undefined): string {
    if (threadId === undefined) return this.ensureMainThread(personId, botId)
    const t = this.botThread(botId, threadId)
    if (t.person_id !== personId) {
      throw invalid("That thread is not with the person you are asking.")
    }
    return t.id
  }

  private askAddressee(botId: string, req: AskRequest): { id: string; name: string } {
    type Row = { id: string; name: string; owner: number }
    if (req.to === undefined) {
      const owners = this.owners(botId)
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
    const person = this.db
      .query<Row, [string, string]>(
        `SELECT p.id, p.name, g.owner FROM chat_grants g JOIN chat_people p ON p.id = g.person_id
         WHERE g.bot_id = ? AND p.id = ? AND p.disabled = 0`,
      )
      .get(botId, req.to)
    if (!person) throw notFound()
    if (person.owner === 1) return person
    const proven =
      req.reply_token !== undefined &&
      this.openMessage(req.reply_token, { botId, personId: person.id })
    if (!proven) {
      throw new ApiError(
        403,
        "reply_token_required",
        "Only your owner can be asked unprompted: anyone else needs the open reply_token of a message they sent you.",
      )
    }
    return person
  }

  askWithdraw(botId: string, req: AskWithdrawRequest): number {
    if ((req.ask_id === undefined) === (req.dedupe_key === undefined)) {
      throw invalid("Give ask_id or dedupe_key.")
    }
    const now = this.iso()
    const rows = this.tx(() => {
      const closed =
        req.ask_id !== undefined
          ? this.db
              .query<{ id: string; person_id: string }, [string, string, string, string]>(
                `UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?
                 WHERE bot_id = ? AND id = ? AND state = 'open' AND category <> 'permission'
                 RETURNING id, person_id`,
              )
              .all(now, now, botId, req.ask_id)
          : this.db
              .query<
                { id: string; person_id: string },
                [string, string, string, string, string | null, string | null]
              >(
                `UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ?
                 WHERE bot_id = ? AND dedupe_key = ? AND (? IS NULL OR person_id = ?) AND state = 'open'
                 RETURNING id, person_id`,
              )
              .all(now, now, botId, req.dedupe_key as string, req.to ?? null, req.to ?? null)
      for (const r of closed) this.announceAsk(r.id)
      return closed
    })
    for (const r of rows) this.wake("person", r.person_id)
    return rows.length
  }

  /**
   * The bot is done with what an ask was about. Once per ask. Its note is
   * recorded on the ask and posted as the bot's message in the thread the ask
   * was filed on, where the person reads it.
   */
  askResolve(botId: string, req: AskResolveRequest): Ask {
    const out = this.tx(() => {
      const row = this.db
        .query<{ id: string; person_id: string; thread_id: string }, [string, string]>(
          `SELECT a.id, a.person_id, a.thread_id FROM chat_asks a
           JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
           WHERE a.id = ? AND a.bot_id = ? AND a.category <> 'permission'`,
        )
        .get(req.ask_id, botId)
      if (!row) throw notFound()
      const now = this.iso()
      this.db
        .query(
          "UPDATE chat_asks SET state = 'withdrawn', closed_at = ?, updated_at = ? WHERE id = ? AND state = 'open'",
        )
        .run(now, now, row.id)
      const r = this.db
        .query(
          "UPDATE chat_asks SET resolved_at = ?, resolution = ?, drop_tell_at = NULL, updated_at = ? WHERE id = ? AND resolved_at IS NULL",
        )
        .run(now, req.note, now, row.id)
      if (r.changes === 0) {
        throw new ApiError(409, "already_resolved", "That ask is already resolved.")
      }
      const messageId = newId("m")
      this.db
        .query(
          `INSERT INTO chat_messages (id, thread_id, role, text, done, ask_id, created_at)
           VALUES (?, ?, 'bot', ?, 1, ?, ?)`,
        )
        .run(messageId, row.thread_id, req.note, row.id, now)
      this.emit(row.person_id, botId, "message", this.message(messageId))
      return { ask: this.announceAsk(row.id), personId: row.person_id }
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
  expireAsks(): number {
    const now = this.now()
    const due = this.db
      .query(
        "SELECT 1 FROM chat_asks WHERE state = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ? LIMIT 1",
      )
      .get(now)
    if (!due) return 0
    const rows = this.tx(() => {
      const iso = this.iso()
      const closed = this.db
        .query<AskCloseRow, [string, string, number]>(
          `UPDATE chat_asks SET state = 'expired', closed_at = ?, updated_at = ?
           WHERE state = 'open' AND deadline_at IS NOT NULL AND deadline_at <= ?
           RETURNING id, person_id, bot_id, thread_id, category`,
        )
        .all(iso, iso, now)
      for (const r of closed) {
        this.announceAsk(r.id)
        if (r.category !== "permission") this.queueAskEvent("ask_expired", r, null)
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
  tellDroppedAsks(): number {
    const now = this.now()
    const rows = this.tx(() => {
      const told = this.db
        .query<AskCloseRow, [number]>(
          `UPDATE chat_asks SET drop_tell_at = NULL
           WHERE state = 'dropped' AND drop_tell_at IS NOT NULL AND drop_tell_at <= ?
           RETURNING id, person_id, bot_id, thread_id, category`,
        )
        .all(now)
      for (const r of told) {
        this.announceAsk(r.id)
        this.queueAskEvent("ask_dropped", r, null)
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
  listAsks(personId: string, which: "open" | "closed" | "all" = "open", limit = 100): Ask[] {
    this.expireAsks()
    const where =
      which === "open" ? "a.state = 'open'" : which === "closed" ? "a.state <> 'open'" : "1 = 1"
    const order =
      which === "open" ? "a.created_at, a.id" : "a.state = 'open' DESC, a.updated_at DESC, a.id"
    return this.db
      .query<AskRow, [string, number]>(
        `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id
         JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
         WHERE a.person_id = ? AND ${where} AND ${ASK_VISIBLE} ORDER BY ${order} LIMIT ?`,
      )
      .all(personId, limit)
      .map(toAsk)
  }

  /**
   * The person's ask, or the one 404: unknown, someone else's, of a bot they
   * no longer hold, or a relayed approval of a bot they do not own.
   */
  private personAsk(personId: string, askId: string): AskRow {
    const row = this.db
      .query<AskRow, [string, string]>(
        `SELECT ${ASK_COLS} FROM chat_asks a JOIN chat_bots b ON b.id = a.bot_id
         JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
         WHERE a.id = ? AND a.person_id = ? AND ${ASK_VISIBLE}`,
      )
      .get(askId, personId)
    if (!row) throw notFound()
    return row
  }

  /**
   * The ask's own discussion thread, made the first time it is asked for:
   * titled from the question and started with the ask as its card shows it,
   * so the main thread it was filed on is left alone. The same thread every
   * time after, while it is not deleted; the person must still hold the bot.
   */
  askThread(personId: string, askId: string): Thread {
    const out = this.tx(() => {
      const row = this.personAsk(personId, askId)
      if (row.discussion_thread_id) {
        const kept = this.db
          .query<{ id: string }, [string, string]>(
            "SELECT id FROM chat_threads WHERE id = ? AND person_id = ?",
          )
          .get(row.discussion_thread_id, personId)
        if (kept) return { thread: this.threadView(kept.id), made: false, botId: row.bot_id }
      }
      const now = this.iso()
      const threadId = newId("t")
      const title = oneLine(row.question).slice(0, 80)
      this.db
        .query(
          "INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at) VALUES (?, ?, ?, 'thread', ?, ?)",
        )
        .run(threadId, personId, row.bot_id, title, now)
      const text = row.why ? `${row.question}\n\n${row.why}` : row.question
      this.db
        .query(
          `INSERT INTO chat_messages (id, thread_id, role, text, done, ask_id, created_at)
           VALUES (?, ?, 'bot', ?, 1, ?, ?)`,
        )
        .run(newId("m"), threadId, text, row.id, now)
      this.db
        .query("UPDATE chat_asks SET discussion_thread_id = ?, updated_at = ? WHERE id = ?")
        .run(threadId, now, row.id)
      return { thread: this.threadView(threadId), made: true, botId: row.bot_id }
    })
    if (out.made) {
      this.emit(personId, out.botId, "thread", { thread: out.thread })
      this.wake("person", personId)
    }
    return out.thread
  }

  getAsk(personId: string, askId: string): Ask {
    this.expireAsks()
    return toAsk(this.personAsk(personId, askId))
  }

  answerAsk(auth: DeviceAuth, askId: string, req: { choice?: string; other?: string }): Ask {
    if ((req.choice === undefined) === (req.other === undefined)) {
      throw invalid("Give exactly one of choice and other.")
    }
    this.expireAsks()
    const out = this.tx(() => {
      const row = this.personAsk(auth.personId, askId)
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
      const r = this.db
        .query(
          "UPDATE chat_asks SET state = 'answered', answer = ?, closed_at = ?, updated_at = ? WHERE id = ? AND state = 'open'",
        )
        .run(JSON.stringify(answer), now, now, row.id)
      if (r.changes === 0) {
        return {
          ask: sameAnswer(this.askRow(row.id) as AskRow, req),
          won: false,
          row,
        }
      }
      this.queueAskEvent(
        row.category === "permission" ? "permission" : "ask_answered",
        row,
        auth.deviceId,
      )
      return { ask: this.announceAsk(row.id), won: true, row }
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
  dropAsk(auth: DeviceAuth, askId: string): Ask {
    this.expireAsks()
    const out = this.tx(() => {
      const row = this.personAsk(auth.personId, askId)
      if (row.state === "dropped") return { ask: toAsk(row), won: false }
      const now = this.iso()
      // A relayed approval has nothing to undo and nobody to tell: the
      // terminal still has the question.
      const tellAt = row.category === "permission" ? null : this.now() + this.askUndoMs
      const r = this.db
        .query(
          "UPDATE chat_asks SET state = 'dropped', closed_at = ?, updated_at = ?, drop_tell_at = ? WHERE id = ? AND state = 'open'",
        )
        .run(now, now, tellAt, row.id)
      if (r.changes === 0) throw askClosed()
      return { ask: this.announceAsk(row.id), won: true }
    })
    if (out.won) this.wake("person", auth.personId)
    return out.ask
  }

  /** Undoes a drop, while the bot has not been told of it. */
  reopenAsk(auth: DeviceAuth, askId: string): Ask {
    const out = this.tx(() => {
      const row = this.personAsk(auth.personId, askId)
      if (row.state === "open") return { ask: toAsk(row), won: false }
      let changes: number
      try {
        changes = this.db
          .query(
            `UPDATE chat_asks SET state = 'open', closed_at = NULL, drop_tell_at = NULL, updated_at = ?
             WHERE id = ? AND state = 'dropped' AND drop_tell_at IS NOT NULL AND drop_tell_at > ?`,
          )
          .run(this.iso(), row.id, this.now()).changes
      } catch {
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
      return { ask: this.announceAsk(row.id), won: true }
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
  permissionRequest(botId: string, req: PermissionRequest): { ask_id: string } {
    this.expireAsks()
    const out = this.tx(() => {
      if (!this.botConfig(botId).permission_relay) {
        throw new ApiError(
          403,
          "permission_relay_off",
          "This bot's permission relay is off: approvals are answered in its terminal.",
        )
      }
      const owners = this.owners(botId)
      const owner = owners[0]
      if (owners.length !== 1 || !owner) {
        throw new ApiError(
          409,
          "no_single_owner",
          "A tool-use approval goes to the bot's one owner: this bot has none, or several.",
        )
      }
      const existing = this.db
        .query<{ id: string }, [string, string]>(
          "SELECT id FROM chat_asks WHERE bot_id = ? AND permission_request_id = ? AND state = 'open'",
        )
        .get(botId, req.request_id)
      if (existing) return { ask_id: existing.id, personId: owner.id, created: false }
      const tool = oneLine(req.tool_name).slice(0, 80) || "a tool"
      const permission: NonNullable<Ask["permission"]> = {
        tool_name: oneLine(req.tool_name).slice(0, 200),
        description: cleanText(req.description).slice(0, 1000),
        input_preview: cleanText(req.input_preview).slice(0, 2000),
      }
      const id = newId("ask")
      const now = this.iso()
      this.db
        .query(
          `INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, why, category, options, allow_other,
             state, deadline_at, permission_request_id, permission, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'permission', ?, 0, 'open', ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          owner.id,
          botId,
          this.ensureMainThread(owner.id, botId),
          `Allow ${tool}?`,
          oneLine(req.description).slice(0, Limits.why) || null,
          JSON.stringify(PERMISSION_OPTIONS),
          this.now() + this.permissionTtlMs,
          req.request_id,
          JSON.stringify(permission),
          now,
          now,
        )
      this.notifyAsk(owner.id, botId, this.announceAsk(id))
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
  expirePermissionAsks(botId: string): number {
    const open = this.db
      .query(
        "SELECT 1 FROM chat_asks WHERE bot_id = ? AND category = 'permission' AND state = 'open' LIMIT 1",
      )
      .get(botId)
    if (!open) return 0
    const rows = this.tx(() => {
      const iso = this.iso()
      const closed = this.db
        .query<AskCloseRow, [string, string, string]>(
          `UPDATE chat_asks SET state = 'expired', closed_at = ?, updated_at = ?
           WHERE bot_id = ? AND category = 'permission' AND state = 'open'
           RETURNING id, person_id, bot_id, thread_id, category`,
        )
        .all(iso, iso, botId)
      for (const r of closed) this.announceAsk(r.id)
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
    "That reply_token is not the key of an open message in this thread: it is wrong, already closed by a final reply, or older than six hours.",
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
