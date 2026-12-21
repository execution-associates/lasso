import {
  AckRequest,
  AskRequest,
  AskResolveRequest,
  AskWithdrawRequest,
  type Attachment,
  CreateJobRequest,
  decode,
  JobDeleteRequest,
  JobListRequest,
  JobUpdateRequest,
  Limits,
  PermissionRequest,
  ReplyRequest,
  HistoryReadRequest,
  WatchReport,
} from "@lasso/chat-protocol"
import type { Schema } from "effect"
import { match, personActions, statusOf } from "./actions.ts"
import { ApiError, invalid, notFound, unauthorized } from "./errors.ts"
import { tooLarge } from "./files.ts"
import type { Notifier } from "./push.ts"
import { type BotDoorOptions, createBotDoor } from "./bot-door.ts"
import type { BotAuth, ChannelBeat, DeviceAuth, ExternalEvent, Store } from "./store.ts"

const MAX_BODY = 256 * 1024
/** A pushed event's content, as the servers that push trim theirs (64 KB). */
const PUSH_CONTENT_MAX = 64 * 1024
const PUSH_META_MAX = 32
const PUSH_META_KEY = /^[a-z][a-z0-9_]{0,31}$/
const PUSH_SOURCE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

/** A pushed event from its JSON, or what is wrong with it. */
const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0

/**
 * A channel server's check-in, `{source, beat: {pid?, pending?, oldest_ms?}}`:
 * null when the body is not one (an event, then), or why it is unusable.
 */
export function channelBeatOf(body: unknown): ChannelBeat | string | null {
  if (typeof body !== "object" || body === null || !("beat" in body)) return null
  const { source, beat } = body as Record<string, unknown>
  if (typeof source !== "string" || !PUSH_SOURCE.test(source))
    return "source names the server that checks in: letters, digits, `.`, `_` and `-`, up to 64."
  if (typeof beat !== "object" || beat === null || Array.isArray(beat))
    return "beat is an object: {pid, pending, oldest_ms}, each optional."
  const { pid, pending, oldest_ms } = beat as Record<string, unknown>
  if (pid !== undefined && !count(pid)) return "beat.pid is the server's process id."
  if (pending !== undefined && pending !== null && !count(pending))
    return "beat.pending is how many events it holds undelivered."
  if (oldest_ms !== undefined && oldest_ms !== null && !count(oldest_ms))
    return "beat.oldest_ms is how long the oldest of them has waited, in ms."
  return {
    source,
    pid: pid ?? 0,
    pending: pending ?? null,
    oldest_ms: oldest_ms ?? null,
  }
}

export function externalEventOf(body: unknown): ExternalEvent | string {
  if (typeof body !== "object" || body === null) return "The body is a JSON object."
  const { content, source, id, meta, pid } = body as Record<string, unknown>
  if (typeof content !== "string" || content === "") return "content is the event's text."
  if (new TextEncoder().encode(content).byteLength > PUSH_CONTENT_MAX)
    return `content is over ${PUSH_CONTENT_MAX} bytes.`
  if (typeof source !== "string" || !PUSH_SOURCE.test(source))
    return "source names the server that pushed it: letters, digits, `.`, `_` and `-`, up to 64."
  if (typeof id !== "string" || id === "" || id.length > 200)
    return "id is the server's own id for the event, up to 200 characters."
  const kept: Record<string, string> = {}
  if (meta !== undefined) {
    if (typeof meta !== "object" || meta === null || Array.isArray(meta))
      return "meta is an object of strings."
    const entries = Object.entries(meta)
    if (entries.length > PUSH_META_MAX) return `meta has at most ${PUSH_META_MAX} keys.`
    for (const [key, value] of entries) {
      if (!PUSH_META_KEY.test(key))
        return `meta key ${JSON.stringify(key.slice(0, 40))} is not lowercase letters, digits and _.`
      if (typeof value !== "string") return `meta.${key} is not a string.`
      kept[key] = value
    }
  }
  // A pid that is not one is left out: it only ties the event to its server, and costs no event.
  return { content, source, id, meta: kept, ...(count(pid) ? { pid } : {}) }
}
const KEEPALIVE_MS = 15_000
const STREAM_MAX_MS = 55 * 60_000
const CLAIM_WAIT_MAX_S = 30

export interface AppOptions extends BotDoorOptions {
  /** How often an open stream re-checks its device and looks for events. */
  streamTickMs?: number
}

export interface App {
  fetch(req: Request): Promise<Response>
  /**
   * The People API (`path` is what follows `/v1/`) as the person `auth`
   * names, for a caller that proved who they are some other way than a
   * device token: lasso's own door for its administrator.
   */
  person(req: Request, auth: DeviceAuth, path: string[]): Promise<Response>
  /** Looks at a bot's queue now (its terminal came up, a dialog cleared), or every bot's. */
  kick(botName?: string): void
  /** Ends every open stream and long-poll. */
  close(): void
}

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
}

const json = (status: number, payload: unknown): Response =>
  new Response(JSON.stringify(payload), { status, headers: HEADERS })

/** The bearer token of a request. Only the header: query strings get logged. */
function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? ""
  return h.startsWith("Bearer ") ? h.slice(7).trim() : ""
}

/** A request's body, read no further than `max` bytes. */
async function bytes(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "0")
  if (declared > max) throw tooLarge(max)
  if (!req.body) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0
  // A reader, not `for await`: lasso typechecks this with the DOM's stream types too.
  const reader = req.body.getReader()
  for (;;) {
    const { done, value: chunk } = await reader.read()
    if (done) break
    size += chunk.byteLength
    if (size > max) {
      void reader.cancel()
      throw tooLarge(max)
    }
    chunks.push(chunk)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

async function body<S extends Schema.Top>(req: Request, schema: S): Promise<S["Type"]> {
  const raw = await bytes(req, MAX_BODY)
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw))
  } catch {
    throw invalid()
  }
  const out = decode(schema, parsed)
  if (out === undefined) throw invalid()
  return out
}

/** A file's name as its sender gave it, from a header. It is cleaned before it is kept. */
function fileName(req: Request): string | undefined {
  const raw = req.headers.get("x-filename")
  if (raw === null) return undefined
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * A stored file, as a download. Its type is the one the bytes showed; only an
 * image may display, and nothing in it may run.
 */
function download(file: { attachment: Attachment; bytes: Uint8Array }): Response {
  const a = file.attachment
  return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: {
      "Content-Type": a.type === "text/plain" ? "text/plain; charset=utf-8" : a.type,
      "Content-Length": String(a.size),
      "Content-Disposition": `${a.kind === "image" ? "inline" : "attachment"}; filename="${a.name}"`,
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

/** Sleepers keyed by what they wait on: a bot's queue or a person's stream. */
class Waiters {
  private readonly waiting = new Map<string, Set<() => void>>()

  wake(key: string): void {
    const set = this.waiting.get(key)
    if (!set) return
    this.waiting.delete(key)
    for (const fn of set) fn()
  }

  wakeAll(): void {
    for (const key of this.waiting.keys()) this.wake(key)
  }

  /** Resolves on a wake, after `ms`, or when the request goes away. */
  wait(key: string, ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const set = this.waiting.get(key) ?? new Set()
      this.waiting.set(key, set)
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener("abort", done)
        set.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener("abort", done, { once: true })
      set.add(done)
    })
  }
}

export function createApp(store: Store, notifier: Notifier, options: AppOptions = {}): App {
  const tick = options.streamTickMs ?? 1000
  const waiters = new Waiters()
  const shutdown = new AbortController()
  const unsubscribe = store.onWake((kind, id) => {
    if (kind === "push") void notifier.flush().catch(() => {})
    else waiters.wake(`${kind}:${id}`)
  })
  const door = createBotDoor(store, options)
  /** Open streams per person: a reply to someone watching is not pushed. */
  const watching = new Map<string, number>()
  store.presence = (personId) => (watching.get(personId) ?? 0) > 0

  // ---- People API ---------------------------------------------------------

  async function people(req: Request, url: URL, path: string[]): Promise<Response> {
    // Authentication runs before routing: without a token, no route exists.
    const auth = await store.authDevice(bearer(req))
    if (!auth) throw unauthorized()
    return personRoute(req, url, path, auth)
  }

  /** The People API as one person, however the caller proved who they are. */
  async function personRoute(
    req: Request,
    url: URL,
    path: string[],
    auth: DeviceAuth,
  ): Promise<Response> {
    const [a, b, c] = path
    const method = req.method
    if (path.length > 4) throw notFound()
    // A file's bytes and the stream are routes, not actions.
    if (a === "attachments" && b === undefined && method === "POST") {
      const data = await bytes(req, store.files.maxBytes)
      return json(201, { attachment: await store.files.upload(auth, data, fileName(req)) })
    }
    if (a === "attachments" && b !== undefined && c === undefined && method === "GET") {
      return download(await store.files.readForPerson(auth.personId, b))
    }
    if (a === "stream" && b === undefined && method === "GET") return await stream(req, url, auth)
    const found = match(personActions, method, path)
    if (!found) throw notFound()
    const { action, params } = found
    const input = action.input ? await body(req, action.input) : undefined
    const out = await action.run(
      { store, notifier, auth },
      { params, query: url.searchParams, input },
    )
    return json(statusOf(action, out), out)
  }

  async function stream(req: Request, url: URL, auth: DeviceAuth): Promise<Response> {
    const resume = req.headers.get("last-event-id") ?? url.searchParams.get("last_event_id")
    if (resume !== null && !/^\d{1,15}$/.test(resume)) throw invalid()
    let cursor = Number(resume ?? (await store.eventsCursor()))
    const signal = AbortSignal.any([req.signal, shutdown.signal])
    const enc = new TextEncoder()
    const started = Date.now()
    const out = new ReadableStream<Uint8Array>({
      async start(controller) {
        let last = Date.now()
        const send = (event: string, data: unknown, id?: number) => {
          controller.enqueue(
            enc.encode(
              `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
            ),
          )
          last = Date.now()
        }
        watching.set(auth.personId, (watching.get(auth.personId) ?? 0) + 1)
        try {
          send("hello", { events_cursor: String(cursor) })
          while (!signal.aborted) {
            // Revocation is read on every pass, never cached.
            if (!(await store.deviceStands(auth))) {
              send("closed", { reason: "access_revoked" })
              break
            }
            if (Date.now() - started > STREAM_MAX_MS) {
              send("closed", { reason: "reconnect" })
              break
            }
            const events = await store.eventsAfter(auth.personId, cursor, 200)
            for (const e of events) {
              cursor = e.id
              if (e.visible) send(e.type, JSON.parse(e.data), e.id)
            }
            if (events.length === 200) continue
            if (Date.now() - last >= KEEPALIVE_MS) {
              controller.enqueue(enc.encode(": keepalive\n\n"))
              last = Date.now()
            }
            await waiters.wait(`person:${auth.personId}`, tick, signal)
          }
        } catch {
          // The client went away mid-write.
        }
        const left = (watching.get(auth.personId) ?? 1) - 1
        if (left > 0) watching.set(auth.personId, left)
        else watching.delete(auth.personId)
        try {
          controller.close()
        } catch {}
      },
    })
    return new Response(out, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    })
  }

  // ---- Bot API -------------------------------------------------------------

  async function bot(req: Request, url: URL, path: string[]): Promise<Response> {
    const auth = await store.authBot(bearer(req))
    if (!auth) throw unauthorized()
    const route = path.join("/")
    if (req.method === "GET") {
      if (route === "events/next") return claim(req, url, auth)
      if (route === "config") return json(200, await store.botConfig(auth.botId))
      if (path[0] === "attachments" && path[1] !== undefined && path.length === 2) {
        return download(await store.files.readForBot(auth.botId, path[1]))
      }
      throw notFound()
    }
    if (req.method !== "POST") throw notFound()
    switch (route) {
      case "events/ack": {
        const r = await body(req, AckRequest)
        return json(200, { acked: await store.ack(auth.botId, r.ids) })
      }
      case "watch_report":
        return json(200, await store.jobs.report(auth.botId, await body(req, WatchReport)))
      case "permission_request":
        return json(
          200,
          await store.permissionRequest(auth.botId, await body(req, PermissionRequest)),
        )
      case "attachments": {
        // A reply's file, sent ahead of it. Its key rides in a header so
        // that the body is the file and nothing else.
        const key = req.headers.get("x-lasso-chat-reply-token") ?? ""
        if (!key) throw invalid()
        const data = await bytes(req, store.files.maxBytes)
        return json(201, {
          attachment: await store.files.botUpload(auth.botId, key, data, fileName(req)),
        })
      }
    }
    // A tool call means the session moved on: an approval still waiting in
    // the owner's inbox was answered in the terminal.
    await store.expirePermissionAsks(auth.botId)
    switch (route) {
      case "job_list":
        await body(req, JobListRequest)
        return json(200, { jobs: await store.jobs.list(auth.botId) })
      case "job_create":
        return json(200, {
          job: await store.jobs.create(auth.botId, await body(req, CreateJobRequest), "bot"),
        })
      case "job_update": {
        const { job, ...patch } = await body(req, JobUpdateRequest)
        return json(200, { job: await store.jobs.update(auth.botId, job, patch) })
      }
      case "job_delete": {
        const r = await body(req, JobDeleteRequest)
        await store.jobs.delete(auth.botId, r.job)
        return json(200, { deleted: true })
      }
      case "reply":
        return json(200, {
          message: await store.reply(auth.botId, await body(req, ReplyRequest)),
        })
      case "ask":
        return json(200, await store.ask(auth.botId, await body(req, AskRequest)))
      case "ask_withdraw":
        return json(200, {
          withdrawn: await store.askWithdraw(auth.botId, await body(req, AskWithdrawRequest)),
        })
      case "ask_resolve":
        return json(200, {
          ask: await store.askResolve(auth.botId, await body(req, AskResolveRequest)),
        })
      case "history_read":
      // A session started before history_read calls it by its former name.
      case "thread_read":
        return json(200, await store.historyRead(auth.botId, await body(req, HistoryReadRequest)))
    }
    throw notFound()
  }

  /** The long-poll: the bot's next event, or `null` once `wait` seconds pass. */
  async function claim(req: Request, url: URL, auth: BotAuth): Promise<Response> {
    const session = url.searchParams.get("session") ?? ""
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(session)) throw invalid()
    const wait = Number(url.searchParams.get("wait") ?? "25")
    if (!Number.isFinite(wait) || wait < 0 || wait > CLAIM_WAIT_MAX_S) throw invalid()
    const watch = url.searchParams.get("watch") === "1"
    const signal = AbortSignal.any([req.signal, shutdown.signal])
    const deadline = Date.now() + wait * 1000
    for (;;) {
      // Nothing is claimed for a caller that has already gone.
      if (signal.aborted) return json(200, { event: null })
      const event = await store.claim(auth.botId, session)
      // A watch's run is the channel's to carry out, and only a channel that
      // says it can (`watch=1`) is handed one. It rides beside the event,
      // never in it: nothing of it is shown to the session.
      const run = watch ? await store.jobs.claimRun(auth.botId) : null
      const left = deadline - Date.now()
      if (event || run || left <= 0) {
        return json(200, { event, ...(run ? { watch_run: run } : {}) })
      }
      await waiters.wait(`bot:${auth.botId}`, Math.min(left, 5000), signal)
    }
  }

  /**
   * `POST /hooks/jobs/<id>`: a job's webhook. Its own bearer key is the only
   * credential, and a wrong key, an unknown job and a webhook that is off are
   * one 401. The body is handed to the bot as data, whatever it says.
   */
  async function hook(req: Request, url: URL, path: string[]): Promise<Response> {
    if (path[0] === "bots" && path.length === 2) return await push(req, path[1]!)
    // Lasso 8's address of a job moved here with its key,
    // `/hooks/bots/<bot>/<job>`, keyed as it was: `?key=` or a bearer token.
    const legacy = path[0] === "bots" && path.length === 3
    const key = bearer(req) || (legacy ? (url.searchParams.get("key") ?? "") : "")
    const jobPath = path[0] === "jobs" && path[1] !== undefined && path.length === 2
    if (!key || !(jobPath || legacy)) throw unauthorized()
    if (req.method !== "POST") throw unauthorized()
    const raw = await bytes(req, Limits.webhookBody)
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw)
    } catch {
      text = `(binary, ${raw.byteLength} bytes, not shown)`
    }
    if (legacy) return json(202, await store.jobs.legacyWebhook(`${path[1]}/${path[2]}`, key, text))
    return json(202, await store.jobs.webhook(path[1]!, key, text))
  }

  /**
   * `POST /hooks/bots/<bot>`: an event one of the bot's other MCP servers (its
   * Gmail, Mattermost, hotline) hands lasso to pass on, with the bot's own
   * token. `{content, source, id, meta}`. Every session that loaded the
   * server pushes the same event; it is queued once and reaches the bot's
   * own session through its channel, never a second session in its folder.
   * A body with `beat` and no event is the server checking in (channelBeatOf).
   */
  async function push(req: Request, name: string): Promise<Response> {
    if (req.method !== "POST") throw unauthorized()
    const auth = await store.authBot(bearer(req))
    if (!auth || auth.botName !== name) throw unauthorized()
    // JSON's escapes can take several bytes per character: the limit that
    // matters is on the content once decoded.
    const raw = await bytes(req, MAX_BODY)
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))
    } catch {
      throw invalid("The body is not JSON.")
    }
    const beat = channelBeatOf(body)
    if (typeof beat === "string") throw invalid(beat)
    if (beat) {
      await store.channelBeat(auth.botId, beat)
      return json(202, { status: "seen" })
    }
    const event = externalEventOf(body)
    if (typeof event === "string") throw invalid(event)
    return json(202, { status: await store.pushExternal(auth.botId, event) })
  }

  const answer = (err: unknown): Response => {
    if (err instanceof ApiError) return json(err.status, err.body())
    // Nothing of the request or the failure is logged or returned.
    return json(500, {
      error: { code: "internal", message: "Internal error." },
    })
  }

  return {
    async person(req, auth, path) {
      try {
        return await personRoute(req, new URL(req.url), path, auth)
      } catch (err) {
        return answer(err)
      }
    },
    async fetch(req) {
      try {
        const url = new URL(req.url)
        const path = url.pathname.split("/").filter(Boolean)
        if (url.pathname === "/healthz") return json(200, { ok: true })
        if (path[0] === "hooks") return await hook(req, url, path.slice(1))
        if (path[0] === "mcp") return await door.fetch(req, url, path)
        if (path[0] === "v1") return await people(req, url, path.slice(1))
        if (path[0] === "bot" && path[1] === "v1") {
          return await bot(req, url, path.slice(2))
        }
        throw notFound()
      } catch (err) {
        return answer(err)
      }
    },
    kick(botName) {
      door.kick(botName)
    },
    close() {
      door.close()
      unsubscribe()
      shutdown.abort()
      waiters.wakeAll()
    },
  }
}
