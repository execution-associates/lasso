/**
 * The channel, in the server. Claude Code talks MCP to `lasso-chat-relay`, a small
 * program beside the bot that posts each JSON-RPC
 * message it reads to `/relay/v1/rpc` and writes the answer back, and it holds
 * one stream (`/relay/v1/stream`) on which the server pushes what the session
 * should be told and the few things that can only be done where the bot lives.
 *
 * Everything a channel is lives here: discovery, the tools, the
 * instructions, the pause before the first event, claim / notify / ack, and
 * presence. One relay connection is one channel session for its bot; a newer
 * connection for the same bot takes over, as a restarted channel does.
 *
 * `/mcp` also serves the tools directly, without a channel, watches or local
 * file access. Only the stdio relay can deliver unsolicited notifications.
 */
import { randomBytes } from "node:crypto"
import {
  AskRequest,
  AskResolveRequest,
  AskWithdrawRequest,
  type BotEvent,
  type BotToolName,
  BotTools,
  CreateJobRequest,
  decode,
  decodeExplained,
  JobDeleteRequest,
  JobUpdateRequest,
  PermissionRequest,
  type ReplyToolInput,
  HistoryReadRequest,
  toolInputSchema,
  WatchReport,
  type WatchRun,
} from "@lasso/chat-protocol"
import { mcpMediaError, prefix, RpcError, validateVersion, versions } from "@lasso/protocol"
import { ApiError, invalid, notFound, unauthorized } from "./errors.ts"
import { cleanAttr, newId } from "./ids.ts"
import { instructions } from "./instructions.ts"
import type { BotAuth, Store } from "./store.ts"

/**
 * The relay protocol: what `lasso-chat-relay` and this server say to each other.
 * A relay with the same major number is accepted whatever its minor, so a
 * server upgrade never needs every relay replaced; another major is refused,
 * with an error the bot can read.
 */
export const RELAY_PROTOCOL = { major: 1, minor: 1 }
const VERSION = "0.3.0"
const MAX_RPC = 512 * 1024
const KEEPALIVE_MS = 15_000
const ACK_WAIT_MS = 60_000
const IDLE_SESSION_MS = 10 * 60_000
const MAX_FRAMES = 1000

export interface RelayOptions {
  /**
   * How long after Claude Code first lists the tools the first event is handed
   * over (3 s). Claude Code shows nothing of a channel event that reaches it
   * in a session's first moments, and gives no receipt for one.
   */
  settleMs?: number
  /**
   * The address of the terminal the bot itself runs in (`t7`, `macmini/t2`);
   * null when it runs in none lasso knows, undefined while lasso cannot tell
   * yet. A relay in another terminal, or in none, is a second Claude Code
   * session in the bot's folder (a fork started by hand, a session started
   * over ssh): it loaded the bot's .mcp.json but not its channel, so what it
   * was handed would be acked and never seen. It is given no events.
   */
  botTerminal?: (botName: string) => Promise<string | null | undefined>
  /**
   * For a bot whose program shows nothing a channel notifies (omp), how its
   * events reach its session instead: the event, as its `<channel>` tag
   * would carry it, handed straight to the bot's own session, true once that
   * session took it. Undefined for a bot whose program reads the relay's
   * notifications (Claude Code). An event not taken goes back to the queue,
   * ahead of every later one, and is handed over again; so does one whose
   * bot's program cannot be told now (it rejects).
   */
  injector?: (botName: string) => Promise<Injector | undefined>
}

/** Hands one event to a bot's session: true once the session has it. */
export type Injector = (event: {
  readonly id: number
  readonly content: string
  readonly meta: Readonly<Record<string, string>>
}) => Promise<boolean>

/**
 * An event as Claude Code shows a channel notification to its session, for
 * a program that is handed the text itself: `<channel source="…" k="v">`, the
 * content, `</channel>`.
 */
export function channelText(
  source: string,
  content: string,
  meta: Readonly<Record<string, string>>,
): string {
  const attrs = Object.entries(meta)
    .filter(([key]) => META_KEY.test(key) && key !== "source")
    .map(([key, value]) => ` ${key}="${cleanAttr(value)}"`)
    .join("")
  return `<channel source="${cleanAttr(source)}"${attrs}>\n${content}\n</channel>`
}

/**
 * Whether the terminal a relay names (its `$HC_TERMINAL_ID`, which carries no
 * machine) is the bot's own, whose address may (`macmini/t2`).
 */
export const sameTerminal = (address: string, named: string): boolean =>
  address === named || address.endsWith(`/${named}`)

/** The relay names its terminal so: herdr-core's id, letters, digits and `-`. */
const TERMINAL_ID = /^[A-Za-z0-9-]{1,64}$/

export interface Relay {
  /** `/relay/v1/...` and `/mcp`. */
  fetch(req: Request, url: URL, path: string[]): Promise<Response>
  close(): void
}

const descriptions: Record<BotToolName, string> = {
  reply:
    "Send a message to the person whose message you are answering (or, for a job, to your owner). Pass the reply_token from that <channel> tag. To attach files, put them in .lasso-chat/outbox/ first.",
  ask: "Put one question in a person's inbox and carry on; the outcome arrives later as an ask_answered, ask_expired or ask_dropped event. Without `to` it goes to your owner.",
  ask_withdraw: "Take back an open ask you no longer need, by ask_id or dedupe_key.",
  ask_resolve:
    "Say you finished what an ask was about. The note is posted as your message to that person. Once per ask.",
  history_read:
    "Read the earlier messages of your conversation with the person a message came from. Pass that message's reply_token.",
  job_list: "List your own jobs: the prompts Chat hands you on a schedule, and your watches.",
  job_create:
    'Make a job: a prompt you are handed on a cron schedule, or once at once_at (a one-off: a reminder for a date), as an event="job". With a command it is a watch: the command runs on the schedule and you hear of it only when it prints something or fails. time_zone is required.',
  job_update:
    "Change one of your own jobs, by id or name: its prompt, schedule (cron or once_at; setting one clears the other), zone, command or enabled.",
  job_delete: "Delete one of your own jobs, by id or name.",
}

const tools = (Object.keys(BotTools) as BotToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  inputSchema: toolInputSchema(BotTools[name].input),
  // Claude Code defers MCP tools behind its tool search by default. A bot
  // whose reply tool is deferred answers in its terminal, where nobody reads
  // it (seen with a real session), so these stay loaded.
  _meta: { "anthropic/alwaysLoad": true },
}))

interface Frame {
  seq: number
  event: "message" | "op"
  data: string
}

interface StreamHandle {
  send(frame: Frame): void
  close(reason?: "replaced" | "too_old", message?: string): void
}

class Session {
  seq = 0
  /** Frames the other side has not confirmed: resent when its stream reconnects. */
  frames: Frame[] = []
  /** When Claude Code first listed the tools. */
  listedAt: number | undefined
  connectedAt = Date.now()
  stream: StreamHandle | undefined
  pumping = false
  /** Failed delivery passes in a row: how long the next waits. */
  pumpFailures = 0
  ended = false
  /** Claude Code refuses channel notifications on a modern MCP connection. */
  claudeChannel: boolean | undefined
  recovery: Promise<number> | undefined
  lastSeen = Date.now()
  readonly acks = new Map<number, (ok: boolean) => void>()
  /** An event's saved attachments while it waits to be handed over again: saved once. */
  saved: { id: number; meta: Record<string, string> } | undefined

  constructor(
    readonly botId: string,
    readonly botName: string,
    readonly id: string,
    /** Only a relay can perform local operations. */
    readonly kind: "relay" | "http",
  ) {}
}

interface PendingOp {
  botId: string
  kind: "watch" | "write" | "read"
  /** For a write: the bytes the relay fetches. */
  data?: Uint8Array
  resolve(value: unknown): void
  reject(err: Error): void
  timer: ReturnType<typeof setTimeout>
}

/** Something that went wrong beside the bot, in words the bot may read. */
class OpError extends Error {}

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
}
const json = (status: number, payload: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(payload), { status, headers: { ...HEADERS, ...headers } })
const empty = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } })

const toolText = (text: string, isError = false) => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
})

/** A failed delivery pass is tried again after this, doubling up to the max. */
const pumpRetryMs = 500
const pumpRetryMaxMs = 30_000

const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/
/** Attribute names Claude Code accepts on the tag: letters, digits, underscore. */
const META_KEY = /^[A-Za-z0-9_]+$/

async function bytesOf(req: Request, max: number): Promise<Uint8Array> {
  if (Number(req.headers.get("content-length") ?? "0") > max) {
    throw new ApiError(413, "too_large", `That is over the limit of ${max} bytes.`)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  if (req.body) {
    // A reader, not `for await`: lasso typechecks this with the DOM's stream types too.
    const reader = req.body.getReader()
    for (;;) {
      const { done, value: chunk } = await reader.read()
      if (done) break
      size += chunk.byteLength
      if (size > max) {
        void reader.cancel()
        throw new ApiError(413, "too_large", `That is over the limit of ${max} bytes.`)
      }
      chunks.push(chunk)
    }
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

export function createRelay(store: Store, options: RelayOptions = {}): Relay {
  const settleMs = options.settleMs ?? 3000
  /** Names this server process in frame ids: a cursor from another process means nothing here. */
  const epoch = randomBytes(6).toString("hex")
  const sessions = new Map<string, Session>()
  /** The one session per bot that is handed its events: the newest to open a stream. */
  const holders = new Map<string, Session>()
  const ops = new Map<string, PendingOp>()
  const sleepers = new Map<string, Set<() => void>>()
  const closing = new AbortController()

  const wakeBot = (botId: string) => {
    const set = sleepers.get(botId)
    if (!set) return
    sleepers.delete(botId)
    for (const fn of set) fn()
  }
  const unsubscribe = store.onWake((kind, id) => {
    if (kind === "bot") wakeBot(id)
  })
  /** Resolves when something is queued for the bot, or after `ms`. */
  const nap = (botId: string, ms: number): Promise<void> =>
    new Promise((resolve) => {
      const set = sleepers.get(botId) ?? new Set()
      sleepers.set(botId, set)
      const done = () => {
        clearTimeout(timer)
        set.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      set.add(done)
    })

  function end(s: Session): void {
    if (s.ended) return
    s.ended = true
    sessions.delete(`${s.botId}:${s.id}`)
    if (holders.get(s.botId) === s) holders.delete(s.botId)
    for (const done of s.acks.values()) done(false)
    s.acks.clear()
    s.frames = []
    wakeBot(s.botId)
  }

  // Sessions whose other side went away without a word are let go.
  const reaper = setInterval(() => {
    const now = Date.now()
    for (const s of sessions.values()) {
      if (!s.stream && now - s.lastSeen > IDLE_SESSION_MS) end(s)
    }
  }, 30_000)
  reaper.unref?.()

  function session(auth: BotAuth, id: string): Session {
    const key = `${auth.botId}:${id}`
    let s = sessions.get(key)
    if (!s) {
      s = new Session(auth.botId, auth.botName, id, "relay")
      sessions.set(key, s)
    }
    s.lastSeen = Date.now()
    return s
  }

  const alive = (s: Session): boolean =>
    !s.ended && s.stream !== undefined && holders.get(s.botId) === s && !closing.signal.aborted

  function push(s: Session, event: Frame["event"], payload: unknown): number {
    const frame: Frame = { seq: ++s.seq, event, data: JSON.stringify(payload) }
    s.frames.push(frame)
    if (s.frames.length > MAX_FRAMES) s.frames.shift()
    s.stream?.send(frame)
    return frame.seq
  }

  /** Resolves true once the relay says it handled the frame, false if it never does. */
  const ackOf = (s: Session, seq: number): Promise<boolean> =>
    new Promise((resolve) => {
      const done = (ok: boolean) => {
        clearTimeout(timer)
        s.acks.delete(seq)
        resolve(ok)
      }
      const timer = setTimeout(() => done(false), ACK_WAIT_MS)
      s.acks.set(seq, done)
    })

  // ---- local operations: the three things done where the bot lives --------

  function op<T>(
    s: Session,
    kind: PendingOp["kind"],
    payload: Record<string, unknown>,
    timeoutMs: number,
    data?: Uint8Array,
  ): Promise<T> {
    if (s.kind !== "relay") {
      return Promise.reject(
        new OpError("this bot is connected without lasso-chat-relay, which is what does that"),
      )
    }
    if (!s.stream) return Promise.reject(new OpError("the relay is not connected right now"))
    const id = newId("op")
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        ops.delete(id)
        reject(new OpError("the relay did not answer in time"))
      }, timeoutMs)
      ops.set(id, {
        botId: s.botId,
        kind,
        ...(data ? { data } : {}),
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      push(s, "op", { op_id: id, kind, ...payload })
    })
  }

  /** A watch's command: run by the relay, settled by the store from its report. */
  async function watch(s: Session, run: WatchRun): Promise<void> {
    try {
      const result = await op<Record<string, unknown>>(
        s,
        "watch",
        { ...run },
        (run.timeout_seconds + 30) * 1000,
      )
      const report = decode(WatchReport, { ...result, run_id: run.run_id })
      if (report) await store.jobs.report(s.botId, report)
    } catch {
      // Unreported: the runner counts the run lost once its time is up.
    }
  }

  // ---- delivery: claim, notify, ack ---------------------------------------

  /** Has the relay save a message's files in the bot's folder; returns the tag's attributes for them. */
  async function saveAttachments(s: Session, event: BotEvent): Promise<Record<string, string>> {
    const files = event.attachments ?? []
    const messageId = event.meta.message_id
    if (files.length === 0 || !messageId) return {}
    const meta: Record<string, string> = { attachments: String(files.length) }
    for (const [i, file] of files.entries()) {
      const key = `attachment_${i + 1}`
      try {
        const { bytes } = await store.files.readForBot(s.botId, file.id)
        const saved = await op<{ path?: unknown }>(
          s,
          "write",
          { message_id: messageId, name: file.name, size: bytes.byteLength },
          60_000,
          bytes,
        )
        const path = typeof saved.path === "string" ? saved.path : ""
        // Where the relay says it is must be where it was told to put it.
        if (!path.startsWith(`.lasso-chat/inbox/${messageId}/`) || path !== cleanAttr(path)) {
          throw new OpError("the relay answered with a path outside the inbox")
        }
        meta[key] = path
        meta[`${key}_type`] = file.type.replace(/[^A-Za-z0-9./+-]/g, "")
      } catch {
        meta[`${key}_error`] = "not saved"
      }
    }
    return meta
  }

  async function deliver(s: Session, event: BotEvent): Promise<void> {
    let direct: Injector | undefined
    try {
      direct = await options.injector?.(s.botName)
    } catch (err) {
      // Not known how its session takes events: back in the queue, first, and the pump waits.
      await store.releaseClaims(s.botId, s.id)
      throw err
    }
    if (direct) return inject(s, event, direct)
    let message: unknown
    if (event.permission) {
      // The owner's verdict on a relayed approval. Claude Code applies it if
      // that request is still waiting, and ignores it otherwise.
      message = {
        jsonrpc: "2.0",
        method: "notifications/claude/channel/permission",
        params: event.permission,
      }
    } else {
      const meta: Record<string, string> = {}
      const all = { ...event.meta, ...(await saveAttachments(s, event)) }
      for (const [key, value] of Object.entries(all)) {
        if (META_KEY.test(key)) meta[key] = value
      }
      message = {
        jsonrpc: "2.0",
        method: "notifications/claude/channel",
        params: { content: event.content, meta },
      }
    }
    if (!alive(s)) return
    // The relay writes it to Claude Code and says so; the ack is taken there (`ack`).
    await ackOf(s, push(s, "message", { rpc: message, event_id: event.id }))
  }

  /**
   * An event handed straight to the bot's session (omp). Only the session
   * whose relay holds the bot's events hands them over, one at a time, so
   * none goes twice or to two sessions; one not taken is queued again, first.
   */
  async function inject(s: Session, event: BotEvent, direct: Injector): Promise<void> {
    // Its program relays no tool approvals: a verdict has nothing to reach.
    if (event.permission) {
      await store.ack(s.botId, [event.id])
      return
    }
    if (s.saved?.id !== event.id) {
      const meta: Record<string, string> = {}
      const all = { ...event.meta, ...(await saveAttachments(s, event)) }
      for (const [key, value] of Object.entries(all)) {
        if (META_KEY.test(key)) meta[key] = value
      }
      s.saved = { id: event.id, meta }
    }
    const { meta } = s.saved
    if (!alive(s)) {
      await store.releaseClaims(s.botId, s.id)
      return
    }
    const taken = await direct({ id: event.id, content: event.content, meta }).catch(() => false)
    if (taken) {
      s.saved = undefined
      await store.ack(s.botId, [event.id])
      return
    }
    await store.releaseClaims(s.botId, s.id)
    // The pump waits, doubling, before it tries again.
    throw new Error("the bot's session did not take the event")
  }

  async function pump(s: Session): Promise<void> {
    if (s.pumping) return
    s.pumping = true
    let failed: unknown
    try {
      // Nothing is handed over until the session has settled.
      let touched = Date.now()
      while (alive(s)) {
        const now = Date.now()
        const listed = s.listedAt ?? (now - s.connectedAt > 10_000 ? s.connectedAt : undefined)
        if (listed !== undefined && now >= listed + settleMs) break
        if (now - touched >= 1000) {
          touched = now
          await store.touchChannel(s.botId)
        }
        await nap(s.botId, 50)
      }
      while (alive(s)) {
        const run = await store.jobs.claimRun(s.botId)
        if (run) void watch(s, run)
        // Every claim also marks the bot's channel as seen: this loop is its presence.
        const event = await store.claim(s.botId, s.id)
        if (!event) {
          s.pumpFailures = 0
          await nap(s.botId, 5000)
          continue
        }
        await deliver(s, event)
        // Only a handover resets the wait: one the session keeps refusing backs off.
        s.pumpFailures = 0
      }
    } catch (err) {
      // A failed pass (the database away for a moment, a delivery that threw)
      // is tried again while the stream stays open. Left ended, the relay
      // would keep its stream and never reconnect, and the bot would go deaf
      // until it was restarted.
      failed = err
    } finally {
      s.pumping = false
    }
    if (failed !== undefined && alive(s)) {
      const wait = Math.min(pumpRetryMs * 2 ** s.pumpFailures, pumpRetryMaxMs)
      s.pumpFailures++
      console.log(`chat: delivery to bot ${s.botId} failed, again in ${wait} ms: ${failed}`)
      setTimeout(() => void pump(s), wait)
    }
  }

  // ---- the tools ----------------------------------------------------------

  /** A reply's files: each read by the relay from `.lasso-chat/outbox/`, then stored for that conversation. */
  async function uploads(s: Session, input: ReplyToolInput): Promise<string[]> {
    const ids: string[] = []
    for (const path of input.attachments ?? []) {
      let file: { bytes: Uint8Array; name: string }
      try {
        file = await op(s, "read", { path, max_bytes: store.files.maxBytes }, 60_000)
      } catch (err) {
        throw new OpError(
          `Not attached: ${err instanceof OpError ? err.message : "that file could not be read"}. Nothing was sent.`,
        )
      }
      ids.push((await store.files.botUpload(s.botId, input.reply_token, file.bytes, file.name)).id)
    }
    return ids
  }

  async function callTool(s: Session, name: BotToolName, input: unknown): Promise<unknown> {
    const botId = s.botId
    // A tool call means the session moved on: an approval still waiting in
    // the owner's inbox was answered in the terminal.
    await store.expirePermissionAsks(botId)
    switch (name) {
      case "reply": {
        const { attachments: _paths, ...rest } = input as ReplyToolInput
        const ids = await uploads(s, input as ReplyToolInput)
        return {
          message: await store.reply(botId, {
            ...rest,
            ...(ids.length > 0 ? { attachment_ids: ids } : {}),
          }),
        }
      }
      case "ask":
        return await store.ask(botId, input as typeof AskRequest.Type)
      case "ask_withdraw":
        return {
          withdrawn: await store.askWithdraw(botId, input as typeof AskWithdrawRequest.Type),
        }
      case "ask_resolve":
        return { ask: await store.askResolve(botId, input as typeof AskResolveRequest.Type) }
      case "history_read":
        return await store.historyRead(botId, input as typeof HistoryReadRequest.Type)
      case "job_list":
        return { jobs: await store.jobs.list(botId) }
      case "job_create":
        return { job: await store.jobs.create(botId, input as typeof CreateJobRequest.Type, "bot") }
      case "job_update": {
        const { job, ...patch } = input as typeof JobUpdateRequest.Type
        return { job: await store.jobs.update(botId, job, patch) }
      }
      case "job_delete":
        await store.jobs.delete(botId, (input as typeof JobDeleteRequest.Type).job)
        return { deleted: true }
    }
  }

  // ---- MCP, answered here -------------------------------------------------

  async function request(
    s: Session,
    method: string,
    params: Record<string, unknown>,
    tooOld: string | undefined,
  ): Promise<object> {
    switch (method) {
      case "server/discover":
        return {
          supportedVersions: versions,
          capabilities: { tools: {} },
          _meta: { [prefix + "serverInfo"]: { name: "chat", version: VERSION } },
          instructions,
        }
      case "initialize": {
        if (!s.claudeChannel) break
        const permission = tooOld === undefined && (await store.botConfig(s.botId)).permission_relay
        return {
          protocolVersion: "2025-11-25",
          capabilities: {
            experimental: {
              "claude/channel": {},
              // Only a bot whose relay is on has its approvals sent here.
              ...(permission ? { "claude/channel/permission": {} } : {}),
            },
            tools: {},
          },
          serverInfo: { name: "chat", version: VERSION },
          instructions,
        }
      }
      case "ping":
        return {}
      case "tools/list":
        s.listedAt ??= Date.now()
        return { tools }
      case "tools/call": {
        if (tooOld !== undefined) return toolText(tooOld, true)
        // A session that listed its tools before history_read calls it by its
        // former name, with a thread_id the schema now ignores.
        const name = params.name === "thread_read" ? "history_read" : params.name
        if (typeof name !== "string" || !Object.hasOwn(BotTools, name)) {
          return toolText(`Unknown tool: ${String(name).slice(0, 80)}`, true)
        }
        const decoded = decodeExplained(BotTools[name as BotToolName].input, params.arguments ?? {})
        if (!decoded.ok) {
          return toolText(
            `The arguments do not fit ${name}'s input schema: ${decoded.reason}`,
            true,
          )
        }
        const input = decoded.value
        try {
          return toolText(JSON.stringify(await callTool(s, name as BotToolName, input)))
        } catch (err) {
          if (err instanceof ApiError) {
            return toolText(`Chat refused (${err.code}): ${err.message}`, true)
          }
          if (err instanceof OpError) return toolText(err.message, true)
          return toolText("Chat could not do that just now. Try again shortly.", true)
        }
      }
    }
    throw new RpcError(-32601, "Method not found")
  }

  async function notification(s: Session, method: string, params: unknown): Promise<void> {
    // Claude Code asks for a tool-use approval. Its words about the call are
    // the session's own text; a request that does not fit is ignored, and the
    // terminal's dialog stands either way.
    if (method === "notifications/claude/channel/permission_request") {
      const asked = decode(PermissionRequest, params)
      if (asked === undefined) return
      try {
        await store.permissionRequest(s.botId, asked)
      } catch {}
    }
  }

  /** One JSON-RPC message from Claude Code; the answer, or nothing for a notification. */
  async function rpc(s: Session, req: Request, tooOld?: string): Promise<Response> {
    // /relay/v1/rpc carries a stdio message, not an MCP HTTP request.
    const http = s.kind === "http"
    const raw = await bytesOf(req, MAX_RPC)
    let id: string | number | null = null
    let validating = true
    try {
      let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
      try {
        msg = JSON.parse(new TextDecoder().decode(raw))
      } catch {
        throw new RpcError(-32700, "Parse error")
      }
      if (
        msg?.jsonrpc !== "2.0" ||
        typeof msg.method !== "string" ||
        (msg.id !== undefined && typeof msg.id !== "number" && typeof msg.id !== "string")
      )
        throw new RpcError(-32600, "Invalid request")
      const params =
        typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {}
      id = msg.id ?? null
      // The running harness, not self-reported clientInfo, determines whether
      // this private stdio link must carry unsolicited channel notifications.
      if (!http) {
        // A tool can beat the reconnected stream after a server restart.
        // Until the harness is known, let the relay retry discovery rather
        // than permanently negotiating a link that can't deliver events.
        if (s.claudeChannel === undefined) {
          try {
            s.claudeChannel = (await options.injector?.(s.botName)) === undefined
          } catch {
            return empty(503)
          }
        }
        if (
          (s.claudeChannel && msg.method === "server/discover") ||
          (!s.claudeChannel && msg.method === "initialize")
        )
          throw new RpcError(-32601, "Method not found")
      }
      if (!s.claudeChannel) validateVersion(http ? req.headers : undefined, msg.method, params)
      validating = false
      if (msg.id === undefined) {
        if (s.claudeChannel && tooOld === undefined) await notification(s, msg.method, params)
        return empty(http ? 202 : 204)
      }
      const result = await request(s, msg.method, params, tooOld)
      if (msg.method === "tools/list") void pump(s)
      return json(200, {
        jsonrpc: "2.0",
        id,
        result: s.claudeChannel ? result : { resultType: "complete", ...result },
      })
    } catch (err) {
      const { code, message, data } =
        err instanceof RpcError ? err : new RpcError(-32603, "Internal error")
      return json(http && validating ? 400 : 200, {
        jsonrpc: "2.0",
        id,
        error: { code, message, data },
      })
    }
  }

  /**
   * Whether this relay's protocol is one the server speaks: the words for the
   * bot when it is not.
   */
  function skew(req: Request): string | undefined {
    const m = /^(\d{1,4})\.(\d{1,4})$/.exec(req.headers.get("lasso-chat-relay-protocol") ?? "")
    if (m && Number(m[1]) === RELAY_PROTOCOL.major) return undefined
    const theirs = m ? `${m[1]}.${m[2]}` : "unknown"
    return m && Number(m[1]) > RELAY_PROTOCOL.major
      ? `This lasso-chat-relay speaks relay protocol ${theirs}, newer than this Chat server (${RELAY_PROTOCOL.major}.${RELAY_PROTOCOL.minor}): the server needs updating. Tell your owner; nothing was done.`
      : `This lasso-chat-relay is too old for the Chat server (it speaks relay protocol ${theirs}; the server needs ${RELAY_PROTOCOL.major}.x): lasso-chat-relay needs updating. Tell your owner; nothing was done.`
  }

  // ---- the stream ---------------------------------------------------------

  /** Opens a session's stream and makes it the one its bot's events go to. */
  async function stream(
    req: Request,
    s: Session,
    write: (frame: Frame) => string,
    hello: string,
  ): Promise<Response> {
    const cursor = /^([0-9a-f]{12}):(\d{1,12})$/.exec(req.headers.get("last-event-id") ?? "")
    if (cursor && cursor[1] === epoch) {
      const seen = Number(cursor[2])
      s.frames = s.frames.filter((f) => f.seq > seen)
    }
    // A session this process has not seen before held its claims under
    // another: what it had not confirmed is queued again, now.
    // RPCs can create the session before its first stream. Recover once per
    // session, sharing concurrent attempts and retrying a failed release.
    await (s.recovery ??= store.releaseClaims(s.botId, s.id).catch((error) => {
      s.recovery = undefined
      throw error
    }))
    const prior = holders.get(s.botId)
    if (prior && prior !== s) {
      prior.stream?.close("replaced", "Another session for this bot connected.")
      end(prior)
    }
    s.stream?.close()
    holders.set(s.botId, s)
    s.connectedAt = Date.now()
    // Connected is connected, before anything is handed over.
    await store.touchChannel(s.botId)
    const enc = new TextEncoder()
    const signal = AbortSignal.any([req.signal, closing.signal])
    let handle: StreamHandle
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let open = true
        const put = (text: string) => {
          if (!open) return
          try {
            controller.enqueue(enc.encode(text))
          } catch {
            shut()
          }
        }
        const keepalive = setInterval(() => put(": keepalive\n\n"), KEEPALIVE_MS)
        const shut = () => {
          if (!open) return
          open = false
          clearInterval(keepalive)
          signal.removeEventListener("abort", shut)
          if (s.stream === handle) s.stream = undefined
          try {
            controller.close()
          } catch {}
          wakeBot(s.botId)
        }
        handle = {
          send: (frame) => put(write(frame)),
          close(reason, message) {
            if (reason) put(`event: closed\ndata: ${JSON.stringify({ reason, message })}\n\n`)
            shut()
          },
        }
        signal.addEventListener("abort", shut, { once: true })
        put(hello)
        for (const frame of s.frames) put(write(frame))
        s.stream = handle
        void pump(s)
      },
    })
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    })
  }

  /**
   * Why this relay may not hold the bot's events, or undefined when it may.
   * A relay of protocol 1.1 or later names its terminal (`$HC_TERMINAL_ID`):
   * one in another terminal, or in none, is not the bot's own session. An
   * older relay names none and is let through. While lasso cannot tell where
   * the bot runs, the relay is asked to try again shortly rather than let in.
   */
  async function notTheBots(
    req: Request,
    auth: BotAuth,
  ): Promise<{ reason: string; message: string } | undefined> {
    if (!options.botTerminal) return undefined
    const m = /^(\d{1,4})\.(\d{1,4})$/.exec(req.headers.get("lasso-chat-relay-protocol") ?? "")
    const names = m !== null && (Number(m[1]) > 1 || Number(m[2]) >= 1)
    if (!names) return undefined
    const own = await options.botTerminal(auth.botName)
    if (own === null) return undefined
    if (own === undefined) {
      return { reason: "terminal_unknown", message: "lasso cannot tell yet where the bot runs." }
    }
    const named = req.headers.get("lasso-chat-relay-terminal") ?? ""
    if (TERMINAL_ID.test(named) && sameTerminal(own, named)) return undefined
    return {
      reason: "not_bot_session",
      message:
        named === ""
          ? `This session runs in no lasso terminal, not in the bot's own (${own}): it gets none of the bot's events.`
          : `This session runs in terminal ${named.slice(0, 64)}, not in the bot's own (${own}): it gets none of the bot's events.`,
    }
  }

  // ---- /relay/v1 ----------------------------------------------------------

  async function relayRoutes(
    req: Request,
    url: URL,
    path: string[],
    auth: BotAuth,
  ): Promise<Response> {
    const [a, b, c] = path
    if (a === "ops" && b !== undefined) return opRoutes(req, auth, b, c)
    const id = req.headers.get("lasso-chat-relay-session") ?? ""
    if (!SESSION_ID.test(id)) throw invalid()
    const tooOld = skew(req)
    if (a === "rpc" && b === undefined && req.method === "POST") {
      return rpc(session(auth, id), req, tooOld)
    }
    if (a === "stream" && b === undefined && req.method === "GET") {
      if (tooOld !== undefined) {
        // No events for a relay the server cannot speak to; its tools say why.
        return new Response(
          `event: closed\ndata: ${JSON.stringify({ reason: "too_old", message: tooOld })}\n\n`,
          {
            status: 200,
            headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
          },
        )
      }
      const refused = await notTheBots(req, auth)
      if (refused !== undefined) {
        return new Response(`event: closed\ndata: ${JSON.stringify(refused)}\n\n`, {
          status: 200,
          headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
        })
      }
      const s = session(auth, id)
      // After a server restart the relay says how long ago the tools were listed.
      const ready = url.searchParams.get("ready_ms")
      if (ready !== null && /^\d{1,12}$/.test(ready)) {
        s.claudeChannel ??= (await options.injector?.(s.botName)) === undefined
        s.listedAt ??= Date.now() - Number(ready)
      }
      return await stream(
        req,
        s,
        (f) => `id: ${epoch}:${f.seq}\nevent: ${f.event}\ndata: ${f.data}\n\n`,
        `event: hello\ndata: ${JSON.stringify({
          epoch,
          protocol: `${RELAY_PROTOCOL.major}.${RELAY_PROTOCOL.minor}`,
        })}\n\n`,
      )
    }
    if (a === "ack" && b === undefined && req.method === "POST") {
      // The relay handled a frame. For an event, that is its delivery: the ack
      // names the event itself, so it holds across a server restart.
      let body: { id?: unknown; event_id?: unknown }
      try {
        body = JSON.parse(new TextDecoder().decode(await bytesOf(req, 4096)))
      } catch {
        throw invalid()
      }
      const at = /^([0-9a-f]{12}):(\d{1,12})$/.exec(typeof body.id === "string" ? body.id : "")
      const s = sessions.get(`${auth.botId}:${id}`)
      if (s && at && at[1] === epoch) {
        const seq = Number(at[2])
        s.lastSeen = Date.now()
        s.frames = s.frames.filter((f) => f.seq > seq)
        if (Number.isInteger(body.event_id)) await store.ack(auth.botId, [body.event_id as number])
        s.acks.get(seq)?.(true)
      } else if (Number.isInteger(body.event_id)) {
        await store.ack(auth.botId, [body.event_id as number])
      }
      return json(200, { ok: true })
    }
    throw notFound()
  }

  /** A local operation's other half: the bytes of a file to write, and every operation's result. */
  async function opRoutes(
    req: Request,
    auth: BotAuth,
    opId: string,
    sub?: string,
  ): Promise<Response> {
    const pending = ops.get(opId)
    const mine = pending && pending.botId === auth.botId ? pending : undefined
    if (sub === "data" && req.method === "GET") {
      if (!mine || mine.kind !== "write" || !mine.data) throw notFound()
      return new Response(mine.data as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" },
      })
    }
    if (sub !== undefined || req.method !== "POST") throw notFound()
    const failed = req.headers.get("lasso-chat-op-status") !== "ok"
    if (!mine) {
      // The server restarted under a watch's run: its report still counts.
      if (!failed && (req.headers.get("content-type") ?? "").includes("json")) {
        try {
          const report = decode(
            WatchReport,
            JSON.parse(new TextDecoder().decode(await bytesOf(req, 256 * 1024))),
          )
          if (report) return json(200, await store.jobs.report(auth.botId, report))
        } catch (err) {
          if (err instanceof ApiError) throw err
        }
      }
      throw notFound()
    }
    ops.delete(opId)
    clearTimeout(mine.timer)
    try {
      if (failed) {
        const said = JSON.parse(new TextDecoder().decode(await bytesOf(req, 4096))) as {
          error?: unknown
        }
        mine.reject(
          new OpError(typeof said.error === "string" ? cleanAttr(said.error) : "it failed"),
        )
      } else if (mine.kind === "read") {
        let name = req.headers.get("x-filename") ?? "file"
        try {
          name = decodeURIComponent(name)
        } catch {}
        mine.resolve({ bytes: await bytesOf(req, store.files.maxBytes), name })
      } else {
        mine.resolve(JSON.parse(new TextDecoder().decode(await bytesOf(req, 256 * 1024))))
      }
    } catch (err) {
      mine.reject(
        err instanceof ApiError && err.code === "too_large"
          ? new OpError("that file is over the size limit")
          : new OpError("the relay's answer could not be read"),
      )
    }
    return json(200, { ok: true })
  }

  // ---- /mcp: streamable HTTP, for a bot with no relay ----------------------

  async function mcpRoute(req: Request, auth: BotAuth): Promise<Response> {
    if (req.method !== "POST") return empty(405, { Allow: "POST" })
    const error = mcpMediaError(req.headers)
    if (error) return empty(error)
    return rpc(new Session(auth.botId, auth.botName, "http", "http"), req)
  }

  return {
    async fetch(req, url, path) {
      const h = req.headers.get("authorization") ?? ""
      const auth = await store.authBot(h.startsWith("Bearer ") ? h.slice(7).trim() : "")
      if (!auth) throw unauthorized()
      if (path[0] === "mcp" && path.length === 1) return mcpRoute(req, auth)
      if (path[0] === "relay" && path[1] === "v1") return relayRoutes(req, url, path.slice(2), auth)
      throw notFound()
    },
    close() {
      clearInterval(reaper)
      unsubscribe()
      closing.abort()
      for (const s of Array.from(sessions.values())) {
        s.stream?.close()
        end(s)
      }
      for (const [id, pending] of ops) {
        clearTimeout(pending.timer)
        pending.reject(new OpError("the server is stopping"))
        ops.delete(id)
      }
    },
  }
}
