// Bot liveness alerts: whether each bot that is meant to be running can do
// its job, decided on the runner's tick from what throne already sees (its
// terminal, herdr-core's status for it, chat's record of its channel's
// polls, its queued chat events, its own health checks), and alerts on the
// transitions. docs/development.md's "Bot alerts" describes it.
//
// Health states:
//
//   ok        up and hearing its channel
//   starting  inside the start grace of the supervisor's last launch
//   stopped   stopped by the person, or not kept running and not running: never alerts
//   gone      no live terminal: the bot is not running
//   shell     a terminal, but Claude Code reports nothing in it and its channel is silent
//   deaf      up, but cannot hear its channel (it stopped polling, an event
//             waits undelivered, a health check fails, one of its other
//             channels cannot reach throne: channel-watch.ts)
//   unknown   herdr-core is not connected: down only after 3 × down_after
//
// A hold (hold_until) is a deliberate outage: the supervisor does not relaunch
// the bot, nothing about it pages anybody, a heartbeat pauses its monitor. A
// start or restart throne was asked for (Save & restart, restart_bot, a
// migration's cutover) is a deliberate outage too, for `restartGraceMs`.
// Only the runner lease's holder evaluates and sends; every throne on the
// database reads the stored result.
import type { Db } from "@throne/chat-server/pg"
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { presentName, stillFailing, type Fleet } from "@throne/protocol"

// ---- settings ---------------------------------------------------------------

/** The global half, kv `alerts`. Durations are seconds. */
export interface AlertSettings {
  enabled: boolean
  /** throne's own push to the admin's devices (kinds bot_down, bot_recovered). */
  push: boolean
  /** Whether a recovery is pushed too; off, it only closes the down notification and its Inbox card. */
  push_recovered: boolean
  channels: Array<number>
  down_after: number
  up_after: number
  remind_every: number
  remind_max: number
  handle_within: number
  /** Makes an alert's link to the bot absolute, e.g. https://throne.example.com; "" sends none. */
  link_base: string
}

export const alertDefaults: AlertSettings = {
  enabled: true,
  push: true,
  push_recovered: false,
  channels: [],
  down_after: 120,
  up_after: 60,
  remind_every: 0,
  remind_max: 6,
  handle_within: 300,
  link_base: "",
}

export interface HealthCheck {
  name: string
  url: string
  json_field?: string
}

/** A bot's own half, bots.alerts: mode "" inherits, "off" routes nothing, "custom" routes `channels`. */
export interface BotAlerts {
  mode?: "" | "off" | "custom"
  channels?: Array<number>
  down_after?: number
  up_after?: number
  remind_every?: number
  handle_within?: number
  health_checks?: Array<HealthCheck>
}

export class AlertError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

// Any C0 control character or DEL.
const hasControl = (s: string) =>
  [...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)

const dur = (name: string, v: unknown, lo: number, hi: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) {
    throw new AlertError(`${name} must be ${lo}-${hi} seconds`)
  }
  return v
}

export function checkUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw === "") throw new AlertError("a URL is required")
  if (raw.length > 2048 || hasControl(raw)) throw new AlertError("the URL is not usable")
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new AlertError("the URL must be http:// or https://")
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.host === "") {
    throw new AlertError("the URL must be http:// or https://")
  }
  return raw
}

export function validateSettings(s: AlertSettings): AlertSettings {
  dur("down_after", s.down_after, 0, 86400)
  dur("up_after", s.up_after, 0, 86400)
  if (s.remind_every !== 0) dur("remind_every", s.remind_every, 300, 7 * 86400)
  if (!Number.isInteger(s.remind_max) || s.remind_max < 0 || s.remind_max > 100) {
    throw new AlertError("remind_max must be 0-100")
  }
  dur("handle_within", s.handle_within, 60, 86400)
  if (!Array.isArray(s.channels) || s.channels.length > 32) {
    throw new AlertError("at most 32 default channels")
  }
  const base = String(s.link_base ?? "")
    .trim()
    .replace(/\/+$/, "")
  if (base !== "") checkUrl(base)
  return {
    ...s,
    enabled: s.enabled !== false,
    push: s.push !== false,
    push_recovered: s.push_recovered === true,
    link_base: base,
  }
}

const checkNameRule = /^[A-Za-z0-9 _.-]{1,40}$/
const jsonFieldRule = /^[A-Za-z0-9_]{1,64}$/

export function normalizeBotAlerts(a: BotAlerts): BotAlerts {
  const mode = (a.mode as string | undefined) === "inherit" ? "" : (a.mode ?? "")
  if (mode !== "" && mode !== "off" && mode !== "custom") {
    throw new AlertError("alerts mode must be inherit, off or custom")
  }
  const out: BotAlerts = {}
  if (mode !== "") out.mode = mode
  if (mode === "custom") {
    const channels = a.channels ?? []
    if (channels.length > 32) throw new AlertError("at most 32 alert channels")
    out.channels = channels
  }
  if (a.down_after !== undefined) out.down_after = dur("down_after", a.down_after, 0, 86400)
  if (a.up_after !== undefined) out.up_after = dur("up_after", a.up_after, 0, 86400)
  if (a.remind_every !== undefined) {
    out.remind_every =
      a.remind_every === 0 ? 0 : dur("remind_every", a.remind_every, 300, 7 * 86400)
  }
  if (a.handle_within !== undefined) {
    out.handle_within = dur("handle_within", a.handle_within, 60, 86400)
  }
  const checks = a.health_checks ?? []
  if (checks.length > 8) throw new AlertError("at most 8 health checks")
  if (checks.length > 0) {
    out.health_checks = checks.map((c, i) => {
      const name = String(c.name ?? "").trim() || `check ${i + 1}`
      if (!checkNameRule.test(name)) {
        throw new AlertError(
          `health check name ${JSON.stringify(name)} must be 1-40 letters, digits, spaces, _ . or -`,
        )
      }
      const url = String(c.url ?? "").trim()
      try {
        checkUrl(url)
      } catch (error) {
        throw new AlertError(`health check ${name}: ${(error as Error).message}`)
      }
      const field = String(c.json_field ?? "").trim()
      if (field !== "" && !jsonFieldRule.test(field)) {
        throw new AlertError(`health check ${name}: json_field must be a plain field name`)
      }
      return field === "" ? { name, url } : { name, url, json_field: field }
    })
  }
  return out
}

/** The effective configuration for one bot; durations in milliseconds. */
export interface AlertConfig {
  enabled: boolean
  mode: string
  channels: ReadonlyArray<number>
  downAfter: number
  upAfter: number
  remindEvery: number
  remindMax: number
  handleWithin: number
  checks: ReadonlyArray<HealthCheck>
}

export function effectiveConfig(g: AlertSettings, a: BotAlerts | null): AlertConfig {
  const c: AlertConfig = {
    enabled: g.enabled,
    mode: a?.mode ?? "",
    channels: g.channels,
    downAfter: g.down_after * 1000,
    upAfter: g.up_after * 1000,
    remindEvery: g.remind_every * 1000,
    remindMax: g.remind_max,
    handleWithin: g.handle_within * 1000,
    checks: a?.health_checks ?? [],
  }
  if (!a) return c
  if (a.mode === "off") c.channels = []
  if (a.mode === "custom") c.channels = a.channels ?? []
  if (a.down_after !== undefined) c.downAfter = a.down_after * 1000
  if (a.up_after !== undefined) c.upAfter = a.up_after * 1000
  if (a.remind_every !== undefined) c.remindEvery = a.remind_every * 1000
  if (a.handle_within !== undefined) c.handleWithin = a.handle_within * 1000
  return c
}

// ---- hold ---------------------------------------------------------------------

/** 0: not held; -1: until released; else epoch seconds. */
export const isHeld = (holdUntil: number, nowMs: number): boolean =>
  holdUntil === -1 || (holdUntil > 0 && holdUntil * 1000 > nowMs)

export interface HoldInput {
  minutes?: number | undefined
  until?: string | undefined
  reason?: string | undefined
}

export function resolveHold(input: HoldInput, nowMs: number): { until: number; reason: string } {
  const reason = String(input.reason ?? "").trim()
  if ([...reason].length > 200 || hasControl(reason)) {
    throw new AlertError("reason must be at most 200 characters on one line")
  }
  const minutes = input.minutes ?? 0
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 60 * 24 * 90) {
    throw new AlertError("minutes must be 1-129600")
  }
  if (minutes > 0 && input.until) throw new AlertError("give minutes or until, not both")
  if (minutes > 0) return { until: Math.floor(nowMs / 1000) + minutes * 60, reason }
  if (input.until) {
    const t = Date.parse(input.until)
    if (Number.isNaN(t)) throw new AlertError("until must be an RFC 3339 time")
    if (t <= nowMs) throw new AlertError("until must be in the future")
    return { until: Math.floor(t / 1000), reason }
  }
  return { until: -1, reason }
}

export interface HoldInfo {
  held: boolean
  /** absent while held: until released */
  until?: string
  reason?: string
}

export function holdView(holdUntil: number, reason: string | null, nowMs: number): HoldInfo {
  if (!isHeld(holdUntil, nowMs)) return { held: false }
  return {
    held: true,
    ...(holdUntil > 0 ? { until: new Date(holdUntil * 1000).toISOString() } : {}),
    ...(reason ? { reason } : {}),
  }
}

// ---- signals and evaluation ------------------------------------------------------

/** How long a launch may take before the bot is judged. */
export const startGraceMs = 90_000
/** A start or restart throne was asked for is neutral this long, whatever the bot shows meanwhile. */
export const restartGraceMs = 180_000
/** A bot throne reached within this long hears: chat looks for its terminal every few seconds. */
export const channelFreshMs = 75_000

export interface Signals {
  stopped: boolean
  /** Why it reads stopped: by the person, or not kept running. */
  stoppedWhy?: string
  hostErr?: string
  starting: boolean
  /** A live terminal carries its label. */
  terminal: boolean
  /** Claude Code reports a status in it. */
  reporting: boolean
  /** throne-chat is one of its channels; channelAge is ms since chat last reached its terminal, -1 never. */
  channel: boolean
  channelAge: number
  /** A chat event queued or claimed longer than handle_within ago (its id), else 0. */
  queued: number
  /** The channel server that pushed that event, when one did. */
  queuedFrom?: string
  /** Its other channels that cannot reach throne, each naming the channel (channel-watch.ts). */
  channels?: ReadonlyArray<string>
  /** Its health checks that failed, with why. */
  checks: ReadonlyArray<string>
  /** Why its last launch failed. */
  launchError?: string
}

export interface Health {
  state: string
  reason?: string
}

const ago = (ms: number) => `${Math.round(ms / 1000)}s`

export function evalHealth(s: Signals): Health {
  if (s.stopped) return { state: "stopped", ...(s.stoppedWhy ? { reason: s.stoppedWhy } : {}) }
  if (s.hostErr) return { state: "unknown", reason: `throne cannot see it: ${s.hostErr}` }
  if (!s.terminal && s.starting) return { state: "starting" }
  if (!s.terminal) {
    return {
      state: "gone",
      reason:
        "no terminal: the bot is not running" +
        (s.launchError ? `; its last launch failed: ${s.launchError}` : ""),
    }
  }
  const hears = s.channel && s.channelAge >= 0 && s.channelAge <= channelFreshMs
  if (!s.reporting && !hears) {
    if (s.starting) return { state: "starting" }
    return { state: "shell", reason: "its terminal is there but Claude Code reports nothing in it" }
  }
  const deaf: Array<string> = []
  if (s.channel && !s.starting && !hears) {
    deaf.push(
      s.channelAge < 0
        ? "throne-chat has never reached its terminal"
        : `throne-chat last reached its terminal ${ago(s.channelAge)} ago`,
    )
  }
  if (s.queued > 0)
    deaf.push(
      s.queuedFrom
        ? `an event ${s.queuedFrom} pushed (chat event ${s.queued}) is still waiting to be delivered`
        : `chat event ${s.queued} is still waiting to be delivered`,
    )
  deaf.push(...s.checks)
  // A launch's channels are still starting inside its grace: judged after it.
  if (!s.starting) deaf.push(...(s.channels ?? []))
  if (deaf.length > 0) return { state: "deaf", reason: deaf.join("; ") }
  // Inside the grace, a bot already reporting and hearing is up: only a channel
  // that has not polled yet keeps it starting.
  if (s.starting && s.channel && !hears) return { state: "starting" }
  return { state: "ok" }
}

// ---- the alert state machine -----------------------------------------------------

export interface AlertState {
  bot: string
  state: string
  reason: string
  since: string
  down: boolean
  down_since: string
  down_reason: string
  last_sent_at: string
  reminders: number
  bad_since: string
  good_since: string
}

export type AlertEventType = "down" | "recovered" | "reminder" | "test" | JobAlertType
/** A job's run failed, a job has not succeeded in its time, or a run is taking too long (jobs/alerts.ts). */
export type JobAlertType = "job_failed" | "job_late" | "job_slow"

const iso = (ms: number) => new Date(ms).toISOString()
const parse = (s: string) => (s ? Date.parse(s) : Number.NaN)

export const blankState = (bot: string): AlertState => ({
  bot,
  state: "",
  reason: "",
  since: "",
  down: false,
  down_since: "",
  down_reason: "",
  last_sent_at: "",
  reminders: 0,
  bad_since: "",
  good_since: "",
})

/**
 * Moves one bot's alert state on by one evaluation and returns the event to
 * send, if any. A bad state must last down_after before "down"; a down bot
 * must be good for up_after before "recovered". starting is neutral: it
 * neither starts nor clears a window, so a crash loop still pages. A stop or
 * a hold resolves an outage at once, and nothing about a held bot pages.
 */
export function stepAlert(
  prev: AlertState,
  h: Health,
  held: boolean,
  cfg: AlertConfig,
  now: number,
): { state: AlertState; event: AlertEventType | null } {
  const st = { ...prev }
  const stamp = iso(now)
  if (st.state !== h.state) st.since = stamp
  st.state = h.state
  st.reason = h.reason ?? ""
  let bad = false
  if (h.state === "gone" || h.state === "shell" || h.state === "deaf") bad = !held
  else if (h.state === "unknown") {
    bad = st.bad_since !== "" && now - parse(st.bad_since) >= 3 * cfg.downAfter
    if (st.bad_since === "") st.bad_since = stamp
  }
  const neutral = h.state === "starting" || (h.state === "unknown" && !bad)
  const resolved = h.state === "stopped" || held

  if (!st.down) {
    if (bad) {
      if (st.bad_since === "") st.bad_since = stamp
      if (now - parse(st.bad_since) >= cfg.downAfter) {
        st.down = true
        st.down_since = st.bad_since
        st.down_reason = st.reason
        st.last_sent_at = stamp
        st.reminders = 0
        st.good_since = ""
        return { state: st, event: "down" }
      }
    } else if (!neutral) {
      st.bad_since = ""
    }
    return { state: st, event: null }
  }
  if (resolved) {
    st.down = false
    st.bad_since = ""
    st.good_since = ""
    st.last_sent_at = stamp
    return { state: st, event: "recovered" }
  }
  if (bad) {
    st.good_since = ""
    st.down_reason = st.reason
    if (
      cfg.remindEvery > 0 &&
      st.reminders < cfg.remindMax &&
      now - parse(st.last_sent_at) >= cfg.remindEvery
    ) {
      st.reminders++
      st.last_sent_at = stamp
      return { state: st, event: "reminder" }
    }
    return { state: st, event: null }
  }
  if (neutral) return { state: st, event: null }
  if (st.good_since === "") st.good_since = stamp
  if (now - parse(st.good_since) >= cfg.upAfter) {
    st.down = false
    st.bad_since = ""
    st.good_since = ""
    st.last_sent_at = stamp
    return { state: st, event: "recovered" }
  }
  return { state: st, event: null }
}

// ---- events -----------------------------------------------------------------------

/** What a channel is told; also the webhook body. */
export interface AlertEvent {
  id: string
  type: AlertEventType | "ping"
  bot?: string
  machine?: string
  state?: string
  reason?: string
  since?: string
  at: string
  downtime_sec?: number
  /** A job's alert: the job's name and the run it is about. */
  job?: string
  run?: string
  /** The bot's (or the job's run's) page in throne; url is it under link_base. */
  path?: string
  url?: string
}

export function humanDuration(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
  return `${Math.floor(s / 86400)}d`
}

export function subject(ev: AlertEvent): string {
  if (ev.type === "test") return "throne: test alert"
  if (ev.type === "job_failed") return `job ${ev.job} failed`
  if (ev.type === "job_late") return `job ${ev.job} has not succeeded in time`
  if (ev.type === "job_slow") return `job ${ev.job} is taking too long`
  if (ev.type === "recovered") return `${ev.bot} recovered`
  if (ev.type === "reminder") return `${ev.bot} is still ${ev.state}`
  return `${ev.bot} is ${ev.state}`
}

export function detail(ev: AlertEvent): Array<string> {
  if (ev.type === "test") {
    return ["This is a test from throne's bot alerts. If you can read it, the channel works."]
  }
  const out: Array<string> = []
  if (ev.reason) out.push(ev.reason)
  if (ev.job) {
    if (ev.url) out.push(ev.url)
    return out
  }
  if (ev.type === "recovered" && ev.downtime_sec) {
    out.push(`Down for ${humanDuration(ev.downtime_sec * 1000)}.`)
  }
  if (ev.type !== "recovered" && ev.since) out.push(`Down since ${ev.since}.`)
  if (ev.machine) out.push(`Machine: ${ev.machine}`)
  if (ev.url) out.push(ev.url)
  return out
}

// ---- kinds ---------------------------------------------------------------------------

export interface AlertField {
  key: string
  label: string
  secret?: boolean
  required?: boolean
  help?: string
  default?: string
  options?: ReadonlyArray<string>
}

type Values = Record<string, string>
type Send = (v: Values, ev: AlertEvent, signal: AbortSignal) => Promise<void>

interface Kind {
  id: string
  label: string
  help: string
  fields: ReadonlyArray<AlertField>
  validate: (v: Values) => void
  /** A hint safe to show: never a secret. */
  target: (v: Values) => string
  send: Send
}

export const hostHint = (raw: string | undefined): string => {
  try {
    const u = new URL(raw ?? "")
    return `${u.protocol}//${u.host}`
  } catch {
    return ""
  }
}

/** Every request a channel makes: 10 s, never following a redirect, the answer read to 4 KiB. */
export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<string> {
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": "application/json", "user-agent": "throne", ...headers },
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })
  } catch (error) {
    // Never the URL: a webhook's URL is its credential.
    const why = error instanceof Error ? error.name : "error"
    throw new Error(
      why === "TimeoutError" || why === "AbortError" ? "timed out" : `could not connect (${why})`,
    )
  }
  const text = (await response.text().catch(() => "")).slice(0, 4096)
  if (response.status < 200 || response.status > 299) {
    throw new Error(`HTTP ${response.status} ${text.trim().slice(0, 200)}`.trim())
  }
  return text
}

/** X-Lasso-Signature: the timestamp is inside the MAC, so a receiver can refuse a replay. */
export const webhookSignature = (secret: string, timestamp: string, body: string): string =>
  `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`

const sendWebhook: Send = async (v, ev, signal) => {
  const body = JSON.stringify(ev)
  const ts = String(Math.floor(Date.now() / 1000))
  const h: Record<string, string> = {
    "x-lasso-event": ev.type,
    "x-lasso-delivery": ev.id,
    "x-lasso-timestamp": ts,
  }
  if (v.signing_secret) h["x-lasso-signature"] = webhookSignature(v.signing_secret, ts, body)
  if (v.authorization) h.authorization = v.authorization
  await postJson(v.url ?? "", body, h, signal)
}

const chatEscape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/** Slack and Mattermost incoming webhooks both take `text` as markdown. */
const sendSlack: Send = async (v, ev, signal) => {
  const icon = {
    down: ":red_circle:",
    reminder: ":red_circle:",
    recovered: ":large_green_circle:",
    test: ":white_check_mark:",
    ping: "",
    job_failed: ":red_circle:",
    job_late: ":large_orange_circle:",
    job_slow: ":large_orange_circle:",
  }[ev.type]
  const lines = [`${icon} *${chatEscape(subject(ev))}*`, ...detail(ev).map(chatEscape)]
  await postJson(v.webhook_url ?? "", { text: lines.join("\n") }, {}, signal)
}

const sendDiscord: Send = async (v, ev, signal) => {
  const color = {
    down: 0xd93025,
    reminder: 0xd93025,
    recovered: 0x1e8e3e,
    test: 0x5865f2,
    ping: 0,
    job_failed: 0xd93025,
    job_late: 0xf29900,
    job_slow: 0xf29900,
  }[ev.type]
  const u = new URL(v.webhook_url ?? "")
  u.searchParams.set("wait", "true")
  await postJson(
    u.toString(),
    {
      embeds: [
        {
          title: subject(ev),
          description: detail(ev).join("\n"),
          color,
          timestamp: ev.at,
          ...(ev.url ? { url: ev.url } : {}),
        },
      ],
      allowed_mentions: { parse: [] },
    },
    {},
    signal,
  )
}

const heartbeatHeaders = (v: Values): Record<string, string> =>
  v.ping_secret ? { authorization: `Bearer ${v.ping_secret}` } : {}

const heartbeatSub = (v: Values, path: string) => `${(v.url ?? "").replace(/\/+$/, "")}/${path}`

export async function heartbeatPing(v: Values, ev: AlertEvent, signal: AbortSignal): Promise<void> {
  await postJson(
    v.url ?? "",
    { status: "up", bot: ev.bot, state: ev.state, since: ev.since },
    heartbeatHeaders(v),
    signal,
  )
}

/** A transition on a heartbeat: a ping on recovery (or a test), else the reason to <url>/report. */
const sendHeartbeat: Send = async (v, ev, signal) => {
  if (ev.type === "recovered" || ev.type === "test") return heartbeatPing(v, ev, signal)
  await postJson(
    heartbeatSub(v, "report"),
    { status: "down", bot: ev.bot, state: ev.state, reason: ev.reason, since: ev.since },
    heartbeatHeaders(v),
    signal,
  )
}

/**
 * Pauses the monitor (the reason as its report) or resumes it. A resume of a
 * bot that is up pings before and after: a ping to a paused Monicron monitor
 * refreshes its window without resuming it, so the resumed monitor never
 * meets a stale last ping.
 */
export async function heartbeatSetPaused(
  v: Values,
  paused: boolean,
  up: boolean,
  ev: AlertEvent,
  reason: string,
  signal: AbortSignal,
): Promise<void> {
  const h = heartbeatHeaders(v)
  if (paused) {
    await postJson(
      heartbeatSub(v, "pause"),
      { report: { status: "paused", bot: ev.bot, reason, at: ev.at } },
      h,
      signal,
    )
    return
  }
  if (up) await heartbeatPing(v, ev, signal)
  await postJson(heartbeatSub(v, "resume"), {}, h, signal)
  if (up) await heartbeatPing(v, ev, signal)
}

const botNameRule = /^[a-z0-9][a-z0-9-]{0,30}$/

export const alertKinds: ReadonlyArray<Kind> = [
  {
    id: "webhook",
    label: "Webhook",
    help: 'A signed JSON POST to any URL. Verify X-Lasso-Signature: sha256=HMAC-SHA256(secret, X-Lasso-Timestamp + "." + body).',
    fields: [
      { key: "url", label: "URL", secret: true, required: true },
      {
        key: "signing_secret",
        label: "Signing secret",
        secret: true,
        help: "Signs every request; leave empty to send unsigned.",
      },
      {
        key: "authorization",
        label: "Authorization header",
        secret: true,
        help: "Sent as is, e.g. Bearer …",
      },
    ],
    validate: (v) => void checkUrl(v.url),
    target: (v) => hostHint(v.url),
    send: sendWebhook,
  },
  {
    id: "slack",
    label: "Slack or Mattermost",
    help: "An incoming webhook: Slack's, or Mattermost's (Integrations › Incoming Webhooks), which takes the same message.",
    fields: [{ key: "webhook_url", label: "Webhook URL", secret: true, required: true }],
    validate: (v) => void checkUrl(v.webhook_url),
    target: (v) => hostHint(v.webhook_url),
    send: sendSlack,
  },
  {
    id: "discord",
    label: "Discord",
    help: "A Discord channel webhook.",
    fields: [{ key: "webhook_url", label: "Webhook URL", secret: true, required: true }],
    validate: (v) => void checkUrl(v.webhook_url),
    target: (v) => hostHint(v.webhook_url),
    send: sendDiscord,
  },
  {
    id: "heartbeat",
    label: "Heartbeat",
    help: "Pinged while one bot is up, so its monitor (Monicron, healthchecks.io) goes down when the bot or throne does. On an outage it also posts the reason to <url>/report. While the bot is stopped or held, a Monicron monitor is paused (<url>/pause, which needs the ping secret) instead of going down.",
    fields: [
      { key: "bot", label: "Bot", required: true },
      { key: "every", label: "Ping every (seconds)", default: "60" },
      {
        key: "on_hold",
        label: "While stopped or held",
        default: "pause",
        options: ["pause", "silent"],
        help: "pause: pause the monitor (Monicron's <url>/pause and /resume). silent: stop pinging, so the monitor goes down.",
      },
      { key: "url", label: "Ping URL", secret: true, required: true },
      {
        key: "ping_secret",
        label: "Ping secret",
        secret: true,
        help: "Sent as Authorization: Bearer on every request. Monicron requires it once the monitor has one, and always to pause.",
      },
    ],
    validate: (v) => {
      if (!botNameRule.test(v.bot ?? "")) throw new AlertError("bot must be a bot's name")
      const every = Number(v.every)
      if (!Number.isInteger(every) || every < 30 || every > 86400) {
        throw new AlertError("ping every must be 30-86400 seconds")
      }
      if (v.on_hold === "pause" && !v.ping_secret) {
        throw new AlertError(
          "pausing the monitor needs its ping secret (or set while stopped or held to silent)",
        )
      }
      checkUrl(v.url)
    },
    target: (v) => `${v.bot} → ${hostHint(v.url)}`,
    send: sendHeartbeat,
  },
]

const kindOf = (id: string) => alertKinds.find((k) => k.id === id)

/** Each kind's form, as clients render it. */
export const kindForms = () =>
  alertKinds.map(({ id, label, help, fields }) => ({ id, label, help, fields }))

/**
 * An error as it may be logged and stored: never a URL (a webhook's URL is
 * its credential) and never a secret's value.
 */
export function scrub(error: unknown, secrets: Record<string, string> = {}): string {
  if (!error) return ""
  let s = error instanceof Error ? error.message : String(error)
  for (const v of Object.values(secrets)) if (v.length >= 4) s = s.replaceAll(v, "[redacted]")
  s = s.replace(/https?:\/\/\S+/g, (m) => hostHint(m) || "[url]")
  return s.length > 300 ? `${s.slice(0, 300)}…` : s
}

// ---- secrets at rest ------------------------------------------------------------

/** AES-256-GCM under a 32-byte key in a 0600 file of throne's state, made when there is none. */
export class Sealer {
  private key: Buffer | undefined
  constructor(private readonly file: string) {}

  private get(): Buffer {
    if (this.key) return this.key
    if (!existsSync(this.file)) {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      // Two sealers on one key file (alerts', secrets'): the first to write it wins.
      try {
        writeFileSync(this.file, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      }
    }
    chmodSync(this.file, 0o600)
    const key = Buffer.from(readFileSync(this.file, "utf8").trim(), "base64")
    if (key.length !== 32) throw new Error(`${this.file} is not a 32-byte key`)
    this.key = key
    return key
  }

  seal(plain: string): string {
    const nonce = randomBytes(12)
    const c = createCipheriv("aes-256-gcm", this.get(), nonce)
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()])
    return `v1:${Buffer.concat([nonce, body, c.getAuthTag()]).toString("base64")}`
  }

  open(sealed: string): string {
    if (!sealed.startsWith("v1:")) throw new Error("unknown format")
    const raw = Buffer.from(sealed.slice(3), "base64")
    if (raw.length < 28) throw new Error("too short")
    const d = createDecipheriv("aes-256-gcm", this.get(), raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(raw.length - 16))
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")
  }
}

// ---- channels --------------------------------------------------------------------

export interface AlertChannel {
  id: number
  name: string
  kind: string
  config: Record<string, string>
  enabled: boolean
  /** The secret fields that are set; their values are never returned. */
  secrets_set: Array<string>
  target: string
  last_test_at: string
  last_error: string
  created_at: string
  updated_at: string
}

interface Stored extends AlertChannel {
  secrets: Record<string, string>
}

export interface ChannelInput {
  name?: string | undefined
  kind?: string | undefined
  enabled?: boolean | undefined
  /** The complete plain fields; absent keeps them. */
  config?: Record<string, string> | undefined
  /** Only what changes: a key left out keeps its value, "" clears it. */
  secrets?: Record<string, string> | undefined
}

const valuesOf = (c: { kind: string; config: Values; secrets: Values }): Values => {
  const v: Values = { ...c.config, ...c.secrets }
  for (const f of kindOf(c.kind)?.fields ?? []) {
    if (!v[f.key] && f.default) v[f.key] = f.default
  }
  return v
}

const publicOf = (c: Stored): AlertChannel => {
  const { secrets, ...rest } = c
  return {
    ...rest,
    secrets_set: Object.keys(secrets)
      .filter((k) => secrets[k])
      .sort(),
    target: kindOf(c.kind)?.target(valuesOf(c)) ?? "",
  }
}

/** The channel an input describes over `base` (none for a create). */
export function applyInput(input: ChannelInput, base?: Stored): Stored {
  const c: Stored = base
    ? { ...base, config: { ...base.config }, secrets: { ...base.secrets } }
    : {
        id: 0,
        name: "",
        kind: String(input.kind ?? ""),
        config: {},
        enabled: true,
        secrets_set: [],
        target: "",
        last_test_at: "",
        last_error: "",
        created_at: "",
        updated_at: "",
        secrets: {},
      }
  if (base && input.kind && input.kind !== base.kind) {
    throw new AlertError("a channel's kind cannot change; make a new one")
  }
  const k = kindOf(c.kind)
  if (!k) throw new AlertError(`kind must be ${alertKinds.map((one) => one.id).join(", ")}`)
  if (input.name !== undefined) c.name = String(input.name).trim()
  if (c.name === "") c.name = k.label
  if ([...c.name].length > 60 || hasControl(c.name)) {
    throw new AlertError("name must be at most 60 characters on one line")
  }
  if (input.enabled !== undefined) c.enabled = input.enabled
  if (input.config !== undefined) c.config = {}
  for (const [key, raw] of Object.entries(input.config ?? {})) {
    const f = k.fields.find((one) => one.key === key)
    if (!f || f.secret) throw new AlertError(`${k.label} has no setting ${JSON.stringify(key)}`)
    const v = String(raw).trim()
    if (v.length > 1024 || hasControl(v)) throw new AlertError(`${f.label} is not usable`)
    if (v !== "") c.config[key] = v
  }
  for (const [key, raw] of Object.entries(input.secrets ?? {})) {
    const f = k.fields.find((one) => one.key === key)
    if (!f?.secret) throw new AlertError(`${k.label} has no secret ${JSON.stringify(key)}`)
    const v = String(raw).trim()
    if (v.length > 4096 || hasControl(v)) throw new AlertError(`${f.label} is not usable`)
    if (v === "") delete c.secrets[key]
    else c.secrets[key] = v
  }
  const v = valuesOf(c)
  for (const f of k.fields) {
    if (f.required && !v[f.key]) throw new AlertError(`${k.label} needs ${f.label.toLowerCase()}`)
    if (f.options && v[f.key] && !f.options.includes(v[f.key] as string)) {
      throw new AlertError(`${f.label} must be one of ${f.options.join(", ")}`)
    }
  }
  k.validate(v)
  return c
}

// ---- the engine ------------------------------------------------------------------

/** One bot as the engine reads it. */
export interface BotRow {
  name: string
  machine: string | null
  autostart: boolean
  /** Stopped by the person. */
  held: boolean
  hold_until: number
  hold_reason: string | null
  /** throne-chat is one of its channels. */
  chatChannel: boolean
  alerts: BotAlerts | null
}

export interface Delivery {
  id: number
  at: string
  bot: string
  channel_id: number
  channel_name: string
  channel_kind: string
  event: string
  status: string
  error: string
  attempts: number
}

export interface Notice {
  title: string
  body: string
  tag: string
  url: string
}

export interface AlertDeps {
  db: Db
  /** The key file channel secrets are sealed under. */
  keyFile: string
  fleet: () => Fleet
  /** When the supervisor last launched the bot, epoch ms. */
  launchedAt: (bot: string) => number | undefined
  launchError: (bot: string) => string | undefined
  /** Whether a launch of the bot is on its way now. */
  launching?: (bot: string) => boolean
  /** When throne was last asked to start or restart the bot (not the supervisor's own relaunch), epoch ms. */
  askedAt?: (bot: string) => number | undefined
  /** Its other channels that cannot reach throne, each naming the channel; never waits. */
  channelProblems?: (bot: string) => ReadonlyArray<string>
  /** The admin's devices: throne's own push, by kind. */
  push?: (kind: "bot_down" | "bot_recovered", notice: Notice) => Promise<number>
  now?: () => number
  /** The waits before each delivery attempt (0, 10 s, 60 s). */
  retryDelays?: ReadonlyArray<number>
  log?: (line: string) => void
}

const SETTINGS_KEY = "alerts"

export class Alerts {
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly sealer: Sealer
  private ticking = false
  /** Deliveries and heartbeats in flight, so tests can wait for them. */
  private readonly pending = new Set<Promise<unknown>>()
  // Each heartbeat: its last request, whether one is in flight, its last
  // failure, and the pause it last set (absent: unknown, so a restart
  // re-asserts it once; Monicron's pause and resume are idempotent).
  private readonly hbLast = new Map<number, number>()
  private readonly hbRunning = new Set<number>()
  private readonly hbFailing = new Map<number, string>()
  private readonly hbPaused = new Map<number, boolean>()
  private readonly checks = new Map<string, { at: number; running: boolean; failure: string }>()

  constructor(private readonly deps: AlertDeps) {
    this.now = deps.now ?? Date.now
    this.log = deps.log ?? (() => undefined)
    this.sealer = new Sealer(deps.keyFile)
  }

  get db(): Db {
    return this.deps.db
  }

  /** Waits for every delivery and heartbeat in flight. */
  async settle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled(this.pending)
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.pending.add(p)
    void p.finally(() => this.pending.delete(p)).catch(() => undefined)
    return p
  }

  // ---- settings ----

  async settings(): Promise<AlertSettings> {
    const row = await this.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      SETTINGS_KEY,
    )
    let stored: Partial<AlertSettings> = {}
    try {
      stored = row ? (JSON.parse(row.value) as Partial<AlertSettings>) : {}
    } catch {
      stored = {}
    }
    return { ...alertDefaults, ...stored, channels: stored.channels ?? [] }
  }

  updateSettings(patch: Partial<AlertSettings>): Promise<AlertSettings> {
    // Read, change, write as one step: a channel deleted meanwhile cannot come back.
    return this.db.tx(async () => {
      const next = validateSettings({ ...(await this.settings()), ...patch })
      await this.checkRouted(next.channels)
      await this.db.run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        SETTINGS_KEY,
        JSON.stringify(next),
      )
      return next
    })
  }

  /** Refuses ids that name no channel, a channel twice, and heartbeats (bound to a bot, never routed). */
  private async checkRouted(ids: ReadonlyArray<number>): Promise<void> {
    const all = await this.stored()
    const seen = new Set<number>()
    for (const id of ids) {
      if (seen.has(id)) throw new AlertError("a channel is listed twice")
      seen.add(id)
      const found = all.find((c) => c.id === id)
      if (!found) throw new AlertError(`channel ${id} does not exist`)
      if (found.kind === "heartbeat") {
        throw new AlertError(
          "a heartbeat belongs to its bot and is not routed; leave it out of the list",
        )
      }
    }
  }

  async botAlerts(bot: string): Promise<BotAlerts | null> {
    const row = await this.db.get<{ alerts: string | null }>(
      "SELECT alerts FROM bots WHERE name = ?",
      bot,
    )
    if (!row) throw new AlertError("no such bot", 404)
    try {
      return row.alerts ? (JSON.parse(row.alerts) as BotAlerts) : null
    } catch {
      return null
    }
  }

  setBotAlerts(bot: string, input: BotAlerts): Promise<BotAlerts> {
    return this.db.tx(async () => {
      await this.botAlerts(bot)
      const next = normalizeBotAlerts(input)
      if (next.channels) await this.checkRouted(next.channels)
      const empty = Object.keys(next).length === 0
      await this.db.run(
        "UPDATE bots SET alerts = ? WHERE name = ?",
        empty ? null : JSON.stringify(next),
        bot,
      )
      return next
    })
  }

  // ---- hold ----

  async hold(bot: string, input: HoldInput): Promise<HoldInfo> {
    await this.botAlerts(bot)
    const { until, reason } = resolveHold(input, this.now())
    await this.db.run(
      "UPDATE bots SET hold_until = ?, hold_reason = ? WHERE name = ?",
      until,
      reason || null,
      bot,
    )
    return holdView(until, reason, this.now())
  }

  /**
   * Takes the bot's current outage out of the Inbox (and so off the person's
   * devices). Its alerts and its restarts go on; the next outage shows again.
   */
  async dismiss(bot: string): Promise<{ dismissed: boolean }> {
    await this.botAlerts(bot)
    const st = await this.stateOf(bot)
    if (!st?.down) return { dismissed: false }
    await this.db.run(
      "UPDATE bot_alert_state SET dismissed = down_since WHERE bot = ? AND down = 1",
      bot,
    )
    return { dismissed: true }
  }

  private async wasDismissed(bot: string, downSince: string): Promise<boolean> {
    if (!downSince) return false
    const row = await this.db.get<{ dismissed: string }>(
      "SELECT dismissed FROM bot_alert_state WHERE bot = ?",
      bot,
    )
    return row?.dismissed === downSince
  }

  async release(bot: string): Promise<HoldInfo> {
    await this.botAlerts(bot)
    await this.db.run("UPDATE bots SET hold_until = 0, hold_reason = NULL WHERE name = ?", bot)
    return { held: false }
  }

  // ---- channels ----

  private async stored(): Promise<Array<Stored>> {
    const rows = await this.db.all<{
      id: number
      name: string
      kind: string
      config: string
      secret: string
      enabled: number
      last_test_at: string
      last_error: string
      created_at: string
      updated_at: string
    }>("SELECT * FROM alert_channels ORDER BY id")
    return rows.map((r) => {
      let secrets: Record<string, string> = {}
      if (r.secret) {
        try {
          secrets = JSON.parse(this.sealer.open(r.secret)) as Record<string, string>
        } catch {
          // A key that changed reads as no secrets: shown unset rather than failing every listing.
          this.log(`alerts: channel ${r.id}: secrets unreadable`)
        }
      }
      let config: Record<string, string> = {}
      try {
        config = JSON.parse(r.config) as Record<string, string>
      } catch {
        config = {}
      }
      return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        config,
        enabled: r.enabled === 1,
        secrets_set: [],
        target: "",
        last_test_at: r.last_test_at,
        last_error: r.last_error,
        created_at: r.created_at,
        updated_at: r.updated_at,
        secrets,
      }
    })
  }

  private async one(id: number): Promise<Stored> {
    const found = (await this.stored()).find((c) => c.id === id)
    if (!found) throw new AlertError("no such alert channel", 404)
    return found
  }

  async channels(): Promise<Array<AlertChannel>> {
    return (await this.stored()).map(publicOf)
  }

  private async save(c: Stored): Promise<AlertChannel> {
    const stamp = iso(this.now())
    const secret =
      Object.keys(c.secrets).length > 0 ? this.sealer.seal(JSON.stringify(c.secrets)) : ""
    if (c.id === 0) {
      const made = await this.db.get<{ id: number }>(
        `INSERT INTO alert_channels (name, kind, config, secret, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        c.name,
        c.kind,
        JSON.stringify(c.config),
        secret,
        c.enabled ? 1 : 0,
        stamp,
        stamp,
      )
      c.id = made?.id ?? 0
      c.created_at = stamp
    } else {
      await this.db.run(
        "UPDATE alert_channels SET name = ?, config = ?, secret = ?, enabled = ?, updated_at = ? WHERE id = ?",
        c.name,
        JSON.stringify(c.config),
        secret,
        c.enabled ? 1 : 0,
        stamp,
        c.id,
      )
    }
    c.updated_at = stamp
    // A changed heartbeat asserts its pause state again.
    this.hbPaused.delete(c.id)
    return publicOf(c)
  }

  async createChannel(input: ChannelInput): Promise<AlertChannel> {
    return this.save(applyInput(input))
  }

  updateChannel(id: number, input: ChannelInput): Promise<AlertChannel> {
    return this.db.tx(async () => this.save(applyInput(input, await this.one(id))))
  }

  /** Deletes it and drops it from the defaults and every bot's list, as one step. */
  deleteChannel(id: number): Promise<void> {
    return this.db.tx(async () => {
      await this.one(id)
      await this.db.run("DELETE FROM alert_channels WHERE id = ?", id)
      const g = await this.settings()
      if (g.channels.includes(id)) {
        await this.db.run(
          "UPDATE kv SET value = ? WHERE key = ?",
          JSON.stringify({ ...g, channels: g.channels.filter((one) => one !== id) }),
          SETTINGS_KEY,
        )
      }
      for (const row of await this.db.all<{ name: string; alerts: string }>(
        "SELECT name, alerts FROM bots WHERE alerts IS NOT NULL",
      )) {
        let a: BotAlerts
        try {
          a = JSON.parse(row.alerts) as BotAlerts
        } catch {
          // An unreadable entry is left as it is.
          continue
        }
        if (a.channels?.includes(id)) {
          a.channels = a.channels.filter((one) => one !== id)
          await this.db.run(
            "UPDATE bots SET alerts = ? WHERE name = ?",
            JSON.stringify(a),
            row.name,
          )
        }
      }
    })
  }

  /** Sends a test through a saved channel, or a draft over it (its secrets fill what the draft leaves out). */
  async testChannel(
    id: number | undefined,
    draft?: ChannelInput,
  ): Promise<{ ok: boolean; error?: string }> {
    const base = id === undefined ? undefined : await this.one(id)
    const c = draft ? applyInput(draft, base) : base
    if (!c) throw new AlertError("a channel or a draft is needed")
    const k = kindOf(c.kind) as Kind
    const ev: AlertEvent = {
      id: randomBytes(12).toString("hex"),
      type: "test",
      at: iso(this.now()),
    }
    if (c.kind === "heartbeat" && c.config.bot) ev.bot = c.config.bot
    let error = ""
    try {
      await k.send(valuesOf(c), ev, AbortSignal.timeout(25_000))
    } catch (failure) {
      error = scrub(failure, c.secrets)
    }
    if (id !== undefined && !draft) {
      await this.db.run(
        "UPDATE alert_channels SET last_test_at = ?, last_error = ? WHERE id = ?",
        iso(this.now()),
        error,
        id,
      )
      await this.record(c, ev, error === "" ? "sent" : "failed", error, 1)
    }
    return error === "" ? { ok: true } : { ok: false, error }
  }

  private async record(
    c: Stored,
    ev: AlertEvent,
    status: string,
    error: string,
    attempts: number,
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO alert_deliveries (at, bot, channel_id, channel_name, channel_kind, event, status, error, attempts, job, run)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      iso(this.now()),
      ev.bot ?? "",
      c.id,
      c.name,
      c.kind,
      ev.type,
      status,
      error,
      attempts,
      ev.job ?? null,
      ev.run ?? null,
    )
    await this.db.run(
      "DELETE FROM alert_deliveries WHERE id <= (SELECT id FROM alert_deliveries ORDER BY id DESC LIMIT 1 OFFSET 1000)",
    )
  }

  deliveries(bot?: string, limit = 50): Promise<Array<Delivery>> {
    return bot
      ? this.db.all<Delivery>(
          "SELECT * FROM alert_deliveries WHERE bot = ? ORDER BY id DESC LIMIT ?",
          bot,
          limit,
        )
      : this.db.all<Delivery>("SELECT * FROM alert_deliveries ORDER BY id DESC LIMIT ?", limit)
  }

  // ---- state ----

  async stateOf(bot: string): Promise<AlertState | undefined> {
    const row = await this.db.get<Omit<AlertState, "down"> & { down: number }>(
      "SELECT bot, state, reason, since, down, down_since, down_reason, last_sent_at, reminders, bad_since, good_since FROM bot_alert_state WHERE bot = ?",
      bot,
    )
    return row ? { ...row, down: row.down === 1 } : undefined
  }

  private async saveState(st: AlertState): Promise<void> {
    await this.db.run(
      `INSERT INTO bot_alert_state (bot, state, reason, since, down, down_since, down_reason, last_sent_at, reminders, bad_since, good_since, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bot) DO UPDATE SET state = excluded.state, reason = excluded.reason, since = excluded.since,
           down = excluded.down, down_since = excluded.down_since, down_reason = excluded.down_reason,
           last_sent_at = excluded.last_sent_at, reminders = excluded.reminders, bad_since = excluded.bad_since,
           good_since = excluded.good_since, updated_at = excluded.updated_at`,
      st.bot,
      st.state,
      st.reason,
      st.since,
      st.down ? 1 : 0,
      st.down_since,
      st.down_reason,
      st.last_sent_at,
      st.reminders,
      st.bad_since,
      st.good_since,
      iso(this.now()),
    )
  }

  private async rows(): Promise<Array<BotRow>> {
    return (
      await this.db.all<{
        name: string
        machine: string | null
        autostart: number
        held: number
        hold_until: number
        hold_reason: string | null
        channel: string | null
        channels: string
        alerts: string | null
      }>(
        "SELECT name, machine, autostart, held, hold_until, hold_reason, channel, channels, alerts FROM bots ORDER BY name",
      )
    ).map((r) => {
      let channels: Array<string> = []
      let alerts: BotAlerts | null = null
      try {
        channels = JSON.parse(r.channels) as Array<string>
      } catch {
        channels = []
      }
      try {
        alerts = r.alerts ? (JSON.parse(r.alerts) as BotAlerts) : null
      } catch {
        alerts = null
      }
      return {
        name: r.name,
        machine: r.machine,
        autostart: r.autostart === 1,
        held: r.held === 1,
        hold_until: r.hold_until,
        hold_reason: r.hold_reason,
        chatChannel: [r.channel, ...channels].some(
          (one) => one !== null && presentName(one) === "throne-chat",
        ),
        alerts,
      }
    })
  }

  /** Every bot's health and alert state as the runner last saw it, and the newest deliveries. */
  async overview(onlyBot?: string) {
    const now = this.now()
    const states = new Map(
      (
        await this.db.all<Omit<AlertState, "down"> & { down: number }>(
          "SELECT bot, state, reason, since, down, down_since, down_reason, last_sent_at, reminders, bad_since, good_since FROM bot_alert_state",
        )
      ).map((row) => [row.bot, { ...row, down: row.down === 1 }]),
    )
    const bots = (await this.rows())
      .filter((r) => !onlyBot || r.name === onlyBot)
      .map((r) => {
        const st = states.get(r.name)
        return {
          bot: r.name,
          machine: r.machine,
          health: st?.state
            ? { state: st.state, reason: st.reason || undefined, since: st.since }
            : null,
          alert: st
            ? {
                down: st.down,
                down_since: st.down_since || undefined,
                down_reason: st.down_reason || undefined,
                last_sent_at: st.last_sent_at || undefined,
                reminders: st.reminders,
              }
            : { down: false, reminders: 0 },
          hold: holdView(r.hold_until, r.hold_reason, now),
          mode: r.alerts?.mode || "inherit",
          alerts: r.alerts ?? {},
        }
      })
    return { settings: await this.settings(), bots, deliveries: await this.deliveries(onlyBot) }
  }

  // ---- signals ----

  private async chatSeen(bot: string): Promise<number | null> {
    try {
      return (
        (
          await this.db.get<{ channel_seen_at: number | null }>(
            "SELECT channel_seen_at FROM chat_bots WHERE name = ?",
            bot,
          )
        )?.channel_seen_at ?? null
      )
    } catch {
      return null
    }
  }

  private async queued(
    bot: string,
    now: number,
    within: number,
  ): Promise<{ id: number; from?: string }> {
    try {
      const row = await this.db.get<{ id: number; created_at: string; source: string | null }>(
        `SELECT e.id, e.created_at, e.source FROM chat_bot_events e JOIN chat_bots b ON b.id = e.bot_id
         WHERE b.name = ? AND e.state IN ('queued', 'claimed') ORDER BY e.id LIMIT 1`,
        bot,
      )
      if (!row) return { id: 0 }
      const t = Date.parse(row.created_at)
      if (Number.isNaN(t) || now - t < within) return { id: 0 }
      return row.source ? { id: row.id, from: row.source } : { id: row.id }
    } catch {
      return { id: 0 }
    }
  }

  /** The bot's own checks that failed; each runs in the background at most every 30 s. */
  private checkFailures(
    bot: string,
    checks: ReadonlyArray<HealthCheck>,
    now: number,
  ): Array<string> {
    const out: Array<string> = []
    for (const c of checks) {
      const key = `${bot}\0${c.name}\0${c.url}\0${c.json_field ?? ""}`
      let cc = this.checks.get(key)
      if (!cc) {
        cc = { at: 0, running: false, failure: "" }
        this.checks.set(key, cc)
      }
      const entry = cc
      if (!entry.running && now - entry.at >= 30_000) {
        entry.running = true
        void this.track(
          runCheck(c).then((failure) => {
            entry.failure = failure
            entry.at = this.now()
            entry.running = false
          }),
        )
      }
      if (entry.failure) out.push(`${c.name}: ${entry.failure}`)
    }
    return out
  }

  async signals(r: BotRow, cfg: AlertConfig, fleet: Fleet, now: number): Promise<Signals> {
    const launched = this.deps.launchedAt(r.name)
    const s: Signals = {
      stopped: false,
      // Set once its terminal is known: a launch on its way, or a terminal inside the grace.
      starting: false,
      terminal: false,
      reporting: false,
      channel: r.chatChannel,
      channelAge: -1,
      queued: 0,
      checks: [],
    }
    const error = this.deps.launchError(r.name)
    if (error) s.launchError = error
    if (r.held) return { ...s, stopped: true, stoppedWhy: "stopped by hand" }
    if (!fleet.connected) return { ...s, hostErr: "herdr-core is not connected" }
    const terminal = fleet.terminals.find(
      (t) =>
        t.live &&
        t.labels["throne.bot"] === r.name &&
        (r.machine === null ? !t.address.includes("/") : t.address.startsWith(`${r.machine}/`)),
    )
    if (!terminal && !r.autostart) return { ...s, stopped: true, stoppedWhy: "not kept running" }
    s.terminal = terminal !== undefined
    // Between the launches of a crash loop there is no terminal and nothing on its way:
    // that is gone, so a bot that cannot stay up still pages.
    const asked = this.deps.askedAt?.(r.name)
    s.starting =
      this.deps.launching?.(r.name) === true ||
      (s.terminal && launched !== undefined && now - launched < startGraceMs) ||
      (asked !== undefined && now - asked < restartGraceMs)
    s.reporting = terminal?.status != null
    const seen = await this.chatSeen(r.name)
    if (seen !== null) s.channelAge = Math.max(0, now - seen)
    if (s.terminal) {
      const queued = await this.queued(r.name, now, cfg.handleWithin)
      s.queued = queued.id
      if (queued.from) s.queuedFrom = queued.from
      s.checks = this.checkFailures(r.name, cfg.checks, now)
      s.channels = this.deps.channelProblems?.(r.name) ?? []
    }
    return s
  }

  // ---- the tick ----

  /**
   * Evaluates every bot, steps its alert state, sends what the transitions
   * call for, and keeps each heartbeat truthful. Only the runner lease's
   * holder calls it.
   */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const now = this.now()
      const g = await this.settings()
      const fleet = this.deps.fleet()
      const channels = await this.stored()
      for (const r of await this.rows()) {
        const cfg = effectiveConfig(g, r.alerts)
        const h = evalHealth(await this.signals(r, cfg, fleet, now))
        const held = isHeld(r.hold_until, now)
        // Read, step and save as one step, so a transition is made, and sent, once.
        const { next, event, before } = await this.db.tx(async () => {
          const prev = await this.stateOf(r.name)
          // The first sighting is a baseline: nothing is sent about the past.
          const base = prev ?? { ...blankState(r.name), state: h.state, since: iso(now) }
          const stepped = stepAlert(base, h, held, cfg, now)
          if (!prev || JSON.stringify(stepped.state) !== JSON.stringify(prev))
            await this.saveState(stepped.state)
          return { next: stepped.state, event: stepped.event, before: prev }
        })
        // A down bot left the Inbox while it restarted or looked well, which
        // closed its push; failing again, it is back in the Inbox and pushed
        // again, though its outage never ended and nothing goes to channels.
        if (
          !event &&
          next.down &&
          before?.down === true &&
          !stillFailing(before.state) &&
          stillFailing(next.state) &&
          cfg.enabled &&
          cfg.mode !== "off" &&
          g.push &&
          this.deps.push
        ) {
          const ev = this.eventFor(r, { ...next, down_reason: next.reason }, "down", now, g)
          void this.track(this.deps.push("bot_down", noticeOf(ev)).catch(() => 0))
        }
        if (event) {
          this.log(`alerts: ${r.name} ${event} (${h.state}): ${h.reason ?? ""}`)
          const ev = this.eventFor(r, next, event, now, g)
          // The admin's devices: a down bot is an Inbox card and its push; a
          // recovery closes both, and is pushed itself only when asked for,
          // and never for an outage the person dismissed.
          if (
            cfg.enabled &&
            cfg.mode !== "off" &&
            g.push &&
            this.deps.push &&
            (event !== "recovered" ||
              (g.push_recovered && !(await this.wasDismissed(r.name, before?.down_since ?? ""))))
          ) {
            void this.track(
              this.deps
                .push(event === "recovered" ? "bot_recovered" : "bot_down", noticeOf(ev))
                .catch(() => 0),
            )
          }
          this.dispatch(ev, targets(channels, cfg, r.name))
        }
        this.heartbeats(channels, r, next, now)
      }
      // A bot that is gone from throne leaves no state behind.
      await this.db.run("DELETE FROM bot_alert_state WHERE bot NOT IN (SELECT name FROM bots)")
    } finally {
      this.ticking = false
    }
  }

  private eventFor(
    r: BotRow,
    st: AlertState,
    type: AlertEventType,
    now: number,
    g: AlertSettings,
  ): AlertEvent {
    const path = `/bot/${encodeURIComponent(r.name)}`
    const ev: AlertEvent = {
      id: randomBytes(12).toString("hex"),
      type,
      bot: r.name,
      ...(r.machine ? { machine: r.machine } : {}),
      state: st.state,
      reason: st.down_reason,
      since: st.down_since,
      at: iso(now),
      path,
      ...(g.link_base ? { url: g.link_base + path } : {}),
    }
    if (type === "recovered") {
      ev.reason = st.reason
      const t = parse(st.down_since)
      if (!Number.isNaN(t)) ev.downtime_sec = Math.floor((now - t) / 1000)
      if (st.state === "stopped") ev.reason = "stopped by hand"
      else if (r.hold_until !== 0 && (st.state === "gone" || st.state === "shell"))
        ev.reason = "put on hold"
    }
    return ev
  }

  /**
   * A job's alert (jobs/alerts.ts) to the channels its rule names, those
   * still there and on; a heartbeat is a bot's, never a job's. Answers how
   * many it went to; each is sent in the background as a bot's alert is.
   */
  async sendJob(ev: AlertEvent, channelIds: ReadonlyArray<number>): Promise<number> {
    const g = await this.settings()
    const to = (await this.stored()).filter(
      (c) => c.enabled && c.kind !== "heartbeat" && channelIds.includes(c.id),
    )
    this.dispatch({ ...ev, ...(g.link_base && ev.path ? { url: g.link_base + ev.path } : {}) }, to)
    return to.length
  }

  /** Sends ev to each channel in the background, up to three attempts, recording each outcome. */
  private dispatch(ev: AlertEvent, channels: ReadonlyArray<Stored>): void {
    const delays = this.deps.retryDelays ?? [0, 10_000, 60_000]
    for (const c of channels) {
      const k = kindOf(c.kind)
      if (!k) continue
      const run = async () => {
        let error: unknown
        let attempts = 0
        for (const d of delays) {
          if (d > 0) await Bun.sleep(d)
          attempts++
          try {
            await k.send(valuesOf(c), ev, AbortSignal.timeout(25_000))
            error = undefined
            break
          } catch (failure) {
            error = failure
          }
        }
        const msg = error === undefined ? "" : scrub(error, c.secrets)
        if (msg) this.log(`alerts: ${ev.type} to ${JSON.stringify(c.name)} failed: ${msg}`)
        await this.record(c, ev, msg ? "failed" : "sent", msg, attempts)
        await this.db.run("UPDATE alert_channels SET last_error = ? WHERE id = ?", msg, c.id)
      }
      void this.track(run())
    }
  }

  /**
   * Keeps every enabled heartbeat bound to the bot truthful: paused while it
   * is stopped or held (on_hold pause), silent while it is unhealthy or down,
   * pinged every `every` while it is up.
   */
  private heartbeats(all: ReadonlyArray<Stored>, r: BotRow, st: AlertState, now: number): void {
    const held = isHeld(r.hold_until, now)
    // A held bot alerted down (deaf) is not paused: its monitor goes down with it.
    const wantPause = r.held || st.state === "stopped" || (held && !st.down)
    const reason = r.held
      ? "stopped by hand"
      : st.state === "stopped"
        ? st.reason || "stopped"
        : `held${r.hold_reason ? `: ${r.hold_reason}` : ""}`
    const up = st.state === "ok" && !st.down
    for (const c of all) {
      if (!c.enabled || c.kind !== "heartbeat" || c.config.bot !== r.name) continue
      if (this.hbRunning.has(c.id)) continue
      const v = valuesOf(c)
      const pauseMode = v.on_hold !== "silent"
      const ev: AlertEvent = {
        id: "",
        type: "ping",
        bot: r.name,
        state: st.state,
        since: st.since,
        at: iso(now),
      }
      const desired = pauseMode && wantPause
      const current = this.hbPaused.get(c.id)
      if (current === undefined || current !== desired) {
        if (!pauseMode && current === undefined) {
          // A silent heartbeat never paused anything.
          this.hbPaused.set(c.id, false)
          continue
        }
        this.hbLast.set(c.id, now)
        this.beat(c, async (signal) => {
          try {
            await heartbeatSetPaused(v, desired, up, ev, reason, signal)
            this.hbPaused.set(c.id, desired)
          } catch (error) {
            // A failed pause is retried next tick, with nothing pinged meanwhile;
            // a failed resume is not: pings go on, and the error stays on the channel.
            if (!desired) this.hbPaused.set(c.id, false)
            throw error
          }
        })
        continue
      }
      if (wantPause || !up) continue
      const every = (Number(v.every) || 60) * 1000
      if (now - (this.hbLast.get(c.id) ?? 0) < every) continue
      this.hbLast.set(c.id, now)
      this.beat(c, (signal) => heartbeatPing(v, ev, signal))
    }
  }

  /** One heartbeat request in the background; only a change in its outcome is stored and logged. */
  private beat(c: Stored, run: (signal: AbortSignal) => Promise<void>): void {
    this.hbRunning.add(c.id)
    const p = run(AbortSignal.timeout(30_000)).then(
      () => "",
      (error: unknown) => scrub(error, c.secrets),
    )
    void this.track(
      p.then(async (msg) => {
        this.hbRunning.delete(c.id)
        if (this.hbFailing.get(c.id) === msg) return
        this.hbFailing.set(c.id, msg)
        await this.db.run("UPDATE alert_channels SET last_error = ? WHERE id = ?", msg, c.id)
        if (msg) this.log(`alerts: heartbeat ${JSON.stringify(c.name)}: ${msg}`)
      }),
    )
  }
}

/** The enabled channels a transition goes to: the bot's routed ones, plus every heartbeat bound to it. */
function targets(all: ReadonlyArray<Stored>, cfg: AlertConfig, bot: string): Array<Stored> {
  return all.filter((c) => {
    if (!c.enabled) return false
    if (c.kind === "heartbeat") return c.config.bot === bot
    return cfg.enabled && cfg.channels.includes(c.id)
  })
}

/** A transition as a push to the admin's devices. */
export function noticeOf(ev: AlertEvent): Notice {
  const tag = `bot-alert:${ev.bot}`
  const url = ev.path ?? "/"
  if (ev.type === "recovered") {
    const body =
      ev.reason === "stopped by hand" || ev.reason === "put on hold"
        ? `No longer alerting: ${ev.reason}.`
        : `Back after ${humanDuration((ev.downtime_sec ?? 0) * 1000)}.`
    return { title: `${ev.bot} recovered`, body, tag, url }
  }
  return { title: subject(ev), body: ev.reason ?? "", tag, url }
}

/** GETs a health check and says what is wrong, "" when it passed. 5 s, no redirects. */
export async function runCheck(c: HealthCheck): Promise<string> {
  let response: Response
  try {
    response = await fetch(c.url, { redirect: "manual", signal: AbortSignal.timeout(5000) })
  } catch (error) {
    return scrub(error instanceof Error ? `could not connect (${error.name})` : "could not connect")
  }
  const body = (await response.text().catch(() => "")).slice(0, 65536)
  if (response.status < 200 || response.status > 299) return `answered HTTP ${response.status}`
  if (!c.json_field) return ""
  let m: Record<string, unknown>
  try {
    m = JSON.parse(body) as Record<string, unknown>
  } catch {
    return "did not answer JSON"
  }
  return m[c.json_field] === true ? "" : `${c.json_field} is ${JSON.stringify(m[c.json_field])}`
}
