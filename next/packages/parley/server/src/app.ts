import {
  AckRequest,
  AnswerAskRequest,
  AskRequest,
  AskResolveRequest,
  AskWithdrawRequest,
  type Attachment,
  CreateJobRequest,
  CreateThreadRequest,
  decode,
  JobDeleteRequest,
  JobListRequest,
  JobUpdateRequest,
  Limits,
  PermissionRequest,
  PreviewRequest,
  PushSubscribeRequest,
  ReplyRequest,
  SendMessageRequest,
  ThreadReadRequest,
  UpdateBotRequest,
  UpdateJobRequest,
  UpdateSettingsRequest,
  UpdateThreadRequest,
  WatchReport,
} from "@parley/protocol"
import type { Schema } from "effect"
import { ApiError, invalid, notFound, unauthorized } from "./errors.ts"
import { tooLarge } from "./files.ts"
import type { Notifier } from "./push.ts"
import { createRelay, type RelayOptions } from "./relay.ts"
import type { BotAuth, DeviceAuth, Store } from "./store.ts"

const MAX_BODY = 256 * 1024
const KEEPALIVE_MS = 15_000
const STREAM_MAX_MS = 55 * 60_000
const CLAIM_WAIT_MAX_S = 30

export interface AppOptions extends RelayOptions {
  /** How often an open stream re-checks its device and looks for events. */
  streamTickMs?: number
}

export interface App {
  fetch(req: Request): Promise<Response>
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
  for await (const chunk of req.body) {
    size += chunk.byteLength
    if (size > max) throw tooLarge(max)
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

function count(url: URL, name: string, max: number): number | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > max) throw invalid()
  return n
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
  const relay = createRelay(store, options)
  /** Open streams per person: a reply to someone watching is not pushed. */
  const watching = new Map<string, number>()
  store.presence = (personId) => (watching.get(personId) ?? 0) > 0

  // ---- People API ---------------------------------------------------------

  async function people(req: Request, url: URL, path: string[]): Promise<Response> {
    // Authentication runs before routing: without a token, no route exists.
    const auth = store.authDevice(bearer(req))
    if (!auth) throw unauthorized()
    const [a, b, c, d] = path
    const method = req.method
    if (path.length > 4) throw notFound()
    if (a === "me" && b === undefined && method === "GET") return json(200, store.me(auth))
    if (a === "me" && b === "settings" && c === undefined && method === "PUT") {
      const r = await body(req, UpdateSettingsRequest)
      return json(200, { settings: store.updateSettings(auth.personId, r) })
    }
    if (a === "bots" && b === undefined && method === "GET") {
      return json(200, { bots: store.listBots(auth.personId) })
    }
    if (a === "bots" && b !== undefined && c === undefined && method === "PATCH") {
      const r = await body(req, UpdateBotRequest)
      return json(200, { bot: store.updateBot(auth.personId, b, r) })
    }
    if (a === "bots" && b !== undefined && c === "jobs" && d === undefined) {
      // The owner's side of a bot. For anyone else the route is the one 404.
      const owned = store.ownedBot(auth.personId, b)
      if (method === "GET") return json(200, { jobs: store.jobs.list(owned.id) })
      if (method === "POST") {
        const r = await body(req, CreateJobRequest)
        return json(201, { job: store.jobs.create(owned.id, r, "owner") })
      }
    }
    if (a === "bots" && b !== undefined && c === "jobs" && d === "preview" && method === "POST") {
      store.ownedBot(auth.personId, b)
      const r = await body(req, PreviewRequest)
      return json(200, store.jobs.preview(r.cron, r.time_zone, r.count))
    }
    if (a === "jobs" && b === "preview" && c === undefined && method === "POST") {
      const r = await body(req, PreviewRequest)
      return json(200, store.jobs.preview(r.cron, r.time_zone, r.count))
    }
    if (a === "jobs" && b !== undefined && d === undefined) {
      const { botId, job } = store.jobs.owned(auth.personId, b)
      if (c === undefined) {
        if (method === "GET") return json(200, { job })
        if (method === "PATCH") {
          const r = await body(req, UpdateJobRequest)
          return json(200, { job: store.jobs.update(botId, job.id, r) })
        }
        if (method === "DELETE") {
          store.jobs.delete(botId, job.id)
          return json(200, { deleted: true })
        }
      }
      if (c === "run" && method === "POST") return json(202, store.jobs.runNow(botId, job.id))
      if (c === "preview" && method === "GET") {
        return json(
          200,
          store.jobs.preview(job.cron, job.time_zone, count(url, "count", Limits.previewMax)),
        )
      }
      if (c === "webhook" && method === "POST") {
        return json(200, store.jobs.enableWebhook(botId, job.id))
      }
      if (c === "webhook" && method === "DELETE") {
        return json(200, { job: store.jobs.disableWebhook(botId, job.id) })
      }
    }
    if (a === "attachments" && b === undefined && method === "POST") {
      const data = await bytes(req, store.files.maxBytes)
      return json(201, { attachment: store.files.upload(auth, data, fileName(req)) })
    }
    if (a === "attachments" && b !== undefined && c === undefined) {
      if (method === "GET") return download(store.files.readForPerson(auth.personId, b))
      if (method === "DELETE") {
        store.files.delete(auth.personId, b)
        return json(200, { deleted: true })
      }
    }
    if (a === "push" && b === "key" && c === undefined && method === "GET") {
      return json(200, { public_key: await notifier.webpush.publicKey() })
    }
    if (a === "push" && b === "subscription" && c === undefined) {
      if (method === "GET") return json(200, { subscribed: notifier.subscribed(auth) })
      if (method === "PUT") {
        notifier.subscribe(auth, await body(req, PushSubscribeRequest))
        return json(200, { subscribed: true })
      }
      if (method === "DELETE") {
        notifier.unsubscribe(auth)
        return json(200, { subscribed: false })
      }
    }
    if (a === "threads" && b === undefined) {
      if (method === "GET") {
        const archived = url.searchParams.get("archived")
        if (archived !== null && archived !== "true" && archived !== "false") throw invalid()
        return json(200, { threads: store.listThreads(auth.personId, archived === "true") })
      }
      if (method === "POST") {
        const r = await body(req, CreateThreadRequest)
        return json(201, {
          thread: store.createThread(auth.personId, r.bot, r.title),
        })
      }
    }
    if (a === "threads" && b !== undefined && c === undefined) {
      if (method === "GET") return json(200, { thread: store.getThread(auth.personId, b) })
      if (method === "PATCH") {
        const r = await body(req, UpdateThreadRequest)
        return json(200, { thread: store.updateThread(auth.personId, b, r) })
      }
    }
    if (a === "threads" && b !== undefined && c === "messages") {
      if (method === "GET") {
        const q: { limit?: number; before?: string; after?: string } = {}
        const limit = count(url, "limit", Limits.pageMax)
        if (limit !== undefined) q.limit = limit
        const before = url.searchParams.get("before")
        const after = url.searchParams.get("after")
        if (before !== null && after !== null) throw invalid()
        if (before !== null) q.before = before
        if (after !== null) q.after = after
        return json(200, store.listMessages(auth.personId, b, q))
      }
      if (method === "POST") {
        // Only `text`, `client_id` and `attachments` are read. Anything else
        // in the body, a claimed identity included, is ignored.
        const r = await body(req, SendMessageRequest)
        const out = store.sendMessage(auth, b, r.text, r.client_id, r.attachments)
        return json(out.replayed ? 200 : 202, out)
      }
    }
    if (a === "stream" && b === undefined && method === "GET") {
      return stream(req, url, auth)
    }
    if (a === "asks" && b === undefined && method === "GET") {
      const state = url.searchParams.get("state") ?? "open"
      if (state !== "open" && state !== "closed" && state !== "all") throw invalid()
      return json(200, {
        asks: store.listAsks(auth.personId, state, count(url, "limit", 500)),
      })
    }
    if (a === "asks" && b !== undefined && d === undefined) {
      if (c === undefined && method === "GET") {
        return json(200, { ask: store.getAsk(auth.personId, b) })
      }
      if (c === "answer" && method === "POST") {
        const r = await body(req, AnswerAskRequest)
        return json(200, { ask: store.answerAsk(auth, b, r) })
      }
      if (c === "drop" && method === "POST") return json(200, { ask: store.dropAsk(auth, b) })
      if (c === "reopen" && method === "POST") return json(200, { ask: store.reopenAsk(auth, b) })
    }
    throw notFound()
  }

  function stream(req: Request, url: URL, auth: DeviceAuth): Response {
    const resume = req.headers.get("last-event-id") ?? url.searchParams.get("last_event_id")
    if (resume !== null && !/^\d{1,15}$/.test(resume)) throw invalid()
    let cursor = Number(resume ?? store.eventsCursor())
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
            if (!store.deviceStands(auth)) {
              send("closed", { reason: "access_revoked" })
              break
            }
            if (Date.now() - started > STREAM_MAX_MS) {
              send("closed", { reason: "reconnect" })
              break
            }
            const events = store.eventsAfter(auth.personId, cursor, 200)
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
    const auth = store.authBot(bearer(req))
    if (!auth) throw unauthorized()
    const route = path.join("/")
    if (req.method === "GET") {
      if (route === "events/next") return claim(req, url, auth)
      if (route === "config") return json(200, store.botConfig(auth.botId))
      if (path[0] === "attachments" && path[1] !== undefined && path.length === 2) {
        return download(store.files.readForBot(auth.botId, path[1]))
      }
      throw notFound()
    }
    if (req.method !== "POST") throw notFound()
    switch (route) {
      case "events/ack": {
        const r = await body(req, AckRequest)
        return json(200, { acked: store.ack(auth.botId, r.ids) })
      }
      case "watch_report":
        return json(200, store.jobs.report(auth.botId, await body(req, WatchReport)))
      case "permission_request":
        return json(200, store.permissionRequest(auth.botId, await body(req, PermissionRequest)))
      case "attachments": {
        // A reply's file, sent ahead of it. The thread and its key ride in
        // headers so that the body is the file and nothing else.
        const thread = req.headers.get("x-parley-thread") ?? ""
        const key = req.headers.get("x-parley-reply-token") ?? ""
        if (!thread || !key) throw invalid()
        const data = await bytes(req, store.files.maxBytes)
        return json(201, {
          attachment: store.files.botUpload(auth.botId, thread, key, data, fileName(req)),
        })
      }
    }
    // A tool call means the session moved on: an approval still waiting in
    // the owner's inbox was answered in the terminal.
    store.expirePermissionAsks(auth.botId)
    switch (route) {
      case "job_list":
        await body(req, JobListRequest)
        return json(200, { jobs: store.jobs.list(auth.botId) })
      case "job_create":
        return json(200, {
          job: store.jobs.create(auth.botId, await body(req, CreateJobRequest), "bot"),
        })
      case "job_update": {
        const { job, ...patch } = await body(req, JobUpdateRequest)
        return json(200, { job: store.jobs.update(auth.botId, job, patch) })
      }
      case "job_delete": {
        const r = await body(req, JobDeleteRequest)
        store.jobs.delete(auth.botId, r.job)
        return json(200, { deleted: true })
      }
      case "reply":
        return json(200, {
          message: store.reply(auth.botId, await body(req, ReplyRequest)),
        })
      case "ask":
        return json(200, store.ask(auth.botId, await body(req, AskRequest)))
      case "ask_withdraw":
        return json(200, {
          withdrawn: store.askWithdraw(auth.botId, await body(req, AskWithdrawRequest)),
        })
      case "ask_resolve":
        return json(200, {
          ask: store.askResolve(auth.botId, await body(req, AskResolveRequest)),
        })
      case "thread_read":
        return json(200, store.threadRead(auth.botId, await body(req, ThreadReadRequest)))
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
      const event = store.claim(auth.botId, session)
      // A watch's run is the channel's to carry out, and only a channel that
      // says it can (`watch=1`) is handed one. It rides beside the event,
      // never in it: nothing of it is shown to the session.
      const run = watch ? store.jobs.claimRun(auth.botId) : null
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
  async function hook(req: Request, path: string[]): Promise<Response> {
    const key = bearer(req)
    if (!key || path[0] !== "jobs" || path[1] === undefined || path.length !== 2) {
      throw unauthorized()
    }
    if (req.method !== "POST") throw unauthorized()
    const raw = await bytes(req, Limits.webhookBody)
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw)
    } catch {
      text = `(binary, ${raw.byteLength} bytes, not shown)`
    }
    return json(202, store.jobs.webhook(path[1], key, text))
  }

  return {
    async fetch(req) {
      try {
        const url = new URL(req.url)
        const path = url.pathname.split("/").filter(Boolean)
        if (url.pathname === "/healthz") return json(200, { ok: true })
        if (path[0] === "hooks") return await hook(req, path.slice(1))
        if (path[0] === "relay" || path[0] === "mcp") return await relay.fetch(req, url, path)
        if (path[0] === "v1") return await people(req, url, path.slice(1))
        if (path[0] === "bot" && path[1] === "v1") {
          return await bot(req, url, path.slice(2))
        }
        throw notFound()
      } catch (err) {
        if (err instanceof ApiError) return json(err.status, err.body())
        // Nothing of the request or the failure is logged or returned.
        return json(500, {
          error: { code: "internal", message: "Internal error." },
        })
      }
    },
    close() {
      relay.close()
      unsubscribe()
      shutdown.abort()
      waiters.wakeAll()
    },
  }
}
