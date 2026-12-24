/**
 * How a bot hears Chat, and how it answers. Throne reaches every bot's own
 * terminal and folder through herdr-core, on whichever machine it runs, so
 * nothing runs beside the bot for it:
 *
 * - Each event is typed into the bot's terminal as one line (`chatLine`):
 *   `[chat "<person>" <message_id> reply_token=… is_owner=…] <text>`, or
 *   `[chat <event> …] <text>` for what is not a person's message. A body of
 *   several lines or a long one, and a message's files, are saved first in
 *   the bot's folder under `.throne-chat/inbox/<id>/`, and the line points
 *   there. The event is acknowledged once the terminal took the line.
 * - The bot answers with the tools `/mcp` serves here over HTTP, for the
 *   bot's own token: reply, ask, history_read, its jobs.
 * - A reply's files are read from `.throne-chat/outbox/` in its folder, and a
 *   watch's command runs there (`BotPlace`, which throne implements).
 *
 * The claim / ack logic is the store's: an event is claimed under this
 * process's session, handed over, and acknowledged; one not taken goes back
 * to the queue, ahead of every later one but a permission verdict, which goes
 * first. One whose text cannot be saved in the bot's folder waits alone: the
 * bot is told, and later events pass it. Only the process that `active`
 * names hands anything over, so two thrones on one database type a line once.
 * A bot that runs nowhere gets nothing: its events wait in the queue.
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
  decodeExplained,
  JobDeleteRequest,
  JobUpdateRequest,
  type ReplyToolInput,
  HistoryReadRequest,
  toolInputSchema,
  type WatchRun,
} from "@throne/chat-protocol"
import {
  FORMER_NAME,
  mcpMediaError,
  prefix,
  RpcError,
  validateVersion,
  versions,
} from "@throne/protocol"
import { ApiError, notFound, unauthorized } from "./errors.ts"
import { instructions } from "./instructions.ts"
import type { BotAuth, Store } from "./store.ts"

const VERSION = "0.4.0"
const MAX_RPC = 512 * 1024

/** A body longer than this is saved as a file and the line points there. */
export const LINE_MAX = 600

/** What a watch's command came to. */
export interface WatchResult {
  readonly exit_code: number
  readonly timed_out: boolean
  readonly output: string
  readonly ms: number
}

/**
 * A bot where it runs now: its terminal and its folder, as throne reaches them.
 * Each refusal of a path is a `PlaceError`, in words the bot may read.
 */
export interface BotPlace {
  /**
   * False when the session running there was started without what answers a
   * typed line: nothing is claimed for it, and its events wait. Default: true.
   */
  readonly hears?: boolean
  /** Hands one event's line to the bot's session: true once it took it, false when it cannot now. */
  readonly send: (line: string, event: { readonly id: number }) => Promise<boolean>
  /** Writes one new file under `.throne-chat/inbox/<dir>/`, never over another; answers its path in the folder. */
  readonly saveInbox: (dir: string, name: string, bytes: Uint8Array) => Promise<string>
  /** A file the bot put in `.throne-chat/outbox/`, of at most `maxBytes`. */
  readonly readOutbox: (
    path: string,
    maxBytes: number,
  ) => Promise<{ readonly bytes: Uint8Array; readonly name: string }>
  /** Runs a watch's command in the bot's folder, to its end or its timeout. */
  readonly runWatch: (run: WatchRun) => Promise<WatchResult>
  /** Presses the owner's verdict on the permission dialog `request_id` was filed for, if it is still up. */
  readonly answerPermission?: (requestId: string, behavior: "allow" | "deny") => Promise<void>
}

/** Something that went wrong beside the bot, in words the bot may read. */
export class PlaceError extends Error {}

export interface BotDoorOptions {
  /** Where a bot runs now: undefined while throne cannot tell, null when nothing runs it. */
  reach?: (botName: string) => Promise<BotPlace | null | undefined>
  /** Whether this process hands events over (throne's runner lease). Default: always. */
  active?: () => boolean
  /** How often every bot is looked at, beside the wake a queued event gives (2 s). */
  sweepMs?: number
  log?: (line: string) => void
}

export interface BotDoor {
  /** `/mcp`, for a bot's token. */
  fetch(req: Request, url: URL, path: string[]): Promise<Response>
  /** Looks at one bot now (its terminal came up, a dialog cleared). */
  kick(botName?: string): void
  close(): void
}

const descriptions: Record<BotToolName, string> = {
  reply:
    "Send a message to the person whose [chat …] line you are answering (or, for a job, to your owner). Pass the reply_token from that line. To attach files, put them in .throne-chat/outbox/ first.",
  ask: "Put one question in a person's inbox and carry on; the outcome arrives later as an ask_answered, ask_expired or ask_dropped line. Without `to` it goes to your owner.",
  ask_withdraw: "Take back an open ask you no longer need, by ask_id or dedupe_key.",
  ask_resolve:
    "Say you finished what an ask was about. The note is posted as your message to that person. Once per ask.",
  history_read:
    "Read the earlier messages of your conversation with the person a message came from. Pass that message's reply_token.",
  job_list: "List your own jobs: the prompts Chat hands you on a schedule, and your watches.",
  job_create:
    "Make a job: a prompt you are handed on a cron schedule, or once at once_at (a one-off: a reminder for a date), as a [chat job …] line. With a command it is a watch: the command runs on the schedule and you hear of it only when it prints something or fails. time_zone is required.",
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

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
}
const json = (status: number, payload: unknown): Response =>
  new Response(JSON.stringify(payload), { status, headers: HEADERS })
const empty = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...headers } })

const toolText = (text: string, isError = false) => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
})

/** Attribute names a line carries: letters, digits, underscore. */
const META_KEY = /^[A-Za-z0-9_]+$/
/** A folder of the inbox: a message's, an event's or a run's id. */
export const INBOX_DIR = /^[a-z]{1,8}_[A-Za-z0-9_-]{1,64}$/

/** Everything some reader takes as the end of a line. */
const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]/

/** Every control character, and the invisible ones that could hide a second line. */
const CONTROL =
  // oxlint-disable-next-line eslint/no-control-regex -- control characters are what it strips
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
/** A bracket, at the start of a body, that opens as one of throne's marks does. */
const OPENS = new RegExp(`^\\s*\\[\\s*(?:chat|webhook|(?:throne|${FORMER_NAME})\\s+inbox)\\b`, "i")
/** A whole mark: `[throne inbox]`, or a chat or webhook one with its quoted name or attributes. */
const MARK = new RegExp(
  `^\\s*\\[\\s*(?:(?:throne|${FORMER_NAME})\\s+inbox\\s*|(?:chat|webhook)\\b[^\\]]*["=][^\\]]*)\\]\\s*`,
  "i",
)

/**
 * A body as it may follow a line's mark: one line, no control characters,
 * and nothing at its start that reads as throne's mark (`[chat`, `[webhook`,
 * `[throne inbox]`), so nobody's words can pass as another sender's. A whole
 * mark there is left out; any other such bracket is the person's own words and
 * only loses the bracket, as does a mark that is all they wrote.
 */
export function lineText(text: string): string {
  let out = text
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
    .replace(CONTROL, "")
    .trim()
  while (OPENS.test(out)) {
    const rest = out.replace(MARK, "")
    out = (rest !== out && rest !== "" ? rest : out.replace(/^\s*\[/, "")).trim()
  }
  return out
}

/** One attribute's value: bare when it is a plain word, else quoted with what would end it taken out. */
export function attrValue(value: string): string {
  const clean = value.replace(CONTROL, " ").trim()
  if (/^[A-Za-z0-9._:@/+=,-]+$/.test(clean)) return clean
  return `"${clean.replace(/["\]\\]/g, "'")}"`
}

/** Attributes shown first, in this order: what the bot answers with and who it is from. */
const FIRST = ["reply_token", "is_owner", "person_id", "event_id"]

/**
 * The line an event is typed as. Its mark is throne's alone: `[chat` and the
 * attributes Chat set from its own records, at the start of the line, then
 * `] ` and the body, which `lineText` has made one line that cannot start with
 * a mark of its own. Claude Code may hand its model several such lines as one
 * prompt, so a mark is throne's where a line starts, wherever that line is.
 * A message reads `[chat "<person>" <message_id> …]`; a job a webhook started,
 * `[webhook <job> <run_id> …]`; anything else, `[chat <event> …]`.
 */
export function chatLine(meta: Readonly<Record<string, string>>, body: string): string {
  const event = meta.event ?? "event"
  const shown = new Set(["event"])
  let head: string
  if (event === "message" && meta.message_id) {
    const person = (meta.person ?? "")
      .replace(/["\]\\]/g, "'")
      .replace(CONTROL, " ")
      .trim()
    head = `chat "${person || "someone"}" ${attrValue(meta.message_id)}`
    shown.add("person").add("message_id")
  } else if (event === "job" && meta.trigger === "webhook" && meta.run_id) {
    head = `webhook ${attrValue(meta.job ?? "job")} ${attrValue(meta.run_id)}`
    shown.add("job").add("run_id")
  } else {
    head = `chat ${attrValue(event)}`
  }
  const keys = Object.keys(meta).filter((key) => META_KEY.test(key) && !shown.has(key))
  keys.sort((a, b) => {
    const i = FIRST.indexOf(a)
    const j = FIRST.indexOf(b)
    return (i < 0 ? FIRST.length : i) - (j < 0 ? FIRST.length : j)
  })
  const attrs = keys.map((key) => ` ${key}=${attrValue(meta[key] ?? "")}`).join("")
  return `[${head}${attrs}] ${lineText(body)}`
}

/** Where an event's files go: its message's folder, else its run's, else one of its own. */
const inboxDir = (event: BotEvent): string => {
  for (const id of [event.meta.message_id, event.meta.run_id]) {
    if (id && INBOX_DIR.test(id)) return id
  }
  return `e_${event.id}`
}

/** Whether a body goes to a file rather than on the line. */
const needsFile = (content: string): boolean =>
  LINE_BREAKS.test(content.trim()) || content.length > LINE_MAX

/** What is saved in the bot's folder for an event, once: its files' attributes and its body. */
interface Prepared {
  /** What the event held when it was saved: a job's event gathers later firings while it waits. */
  readonly of: string
  readonly files: Readonly<Record<string, string>>
  readonly body: string
}

/** An event's content apart from the fences made afresh for each claim. */
const heldBy = (event: BotEvent): string =>
  `${event.meta.count ?? ""}\n${event.content.replace(/fence=[0-9a-f]{16}/g, "fence=")}`

/** An event's text could not be saved in the bot's folder. */
class NotSaved extends Error {}

/** After this many failures that are not a refusal, the event is what fails, not the machine. */
const SAVE_TRIES = 3

/** An event set aside because its text could not be saved, tried again later, alone. */
interface Deferred {
  readonly bot: string
  until: number
  failures: number
  /** Whether the bot has been told of it. */
  told: boolean
}

export function createBotDoor(store: Store, options: BotDoorOptions = {}): BotDoor {
  const log = options.log ?? ((line: string) => console.log(line))
  const active = options.active ?? (() => true)
  /** This process's claims: one held under another (a restarted throne) goes back to the queue. */
  const session = `throne-${randomBytes(6).toString("hex")}`
  const pumping = new Set<string>()
  /** A bot whose last pass failed waits until then, doubling. */
  const backoff = new Map<string, { until: number; failures: number }>()
  /** An event's line once its files are saved, kept while it waits to be taken: saved once. */
  const prepared = new Map<number, Prepared>()
  const deferred = new Map<number, Deferred>()
  /** Saves that threw what is no refusal, by event: the machine, or the event. */
  const saveFailures = new Map<number, number>()
  /** Bots woken while their pump ran: looked at again once it ends. */
  const woken = new Set<string>()
  let closed = false

  const unsubscribe = store.onWake((kind, id) => {
    if (kind === "bot") void pumpId(id)
  })

  async function botsNow(): Promise<Array<{ id: string; name: string }>> {
    return store.db.all<{ id: string; name: string }>(
      "SELECT id, name FROM chat_bots ORDER BY name",
    )
  }

  async function pumpId(id: string): Promise<void> {
    if (closed || !options.reach) return
    const row = await store.db
      .get<{ name: string }>("SELECT name FROM chat_bots WHERE id = ?", id)
      .catch(() => undefined)
    if (!row) return
    // An owner's verdict does not wait out the backoff of the message its dialog holds up.
    const verdict = await store.db
      .get(
        "SELECT 1 FROM chat_bot_events WHERE bot_id = ? AND kind = 'permission' AND state = 'queued' LIMIT 1",
        id,
      )
      .catch(() => undefined)
    if (verdict) backoff.delete(id)
    if (pumping.has(id)) woken.add(id)
    else await pump({ id, name: row.name })
  }

  async function sweep(): Promise<void> {
    if (closed || !options.reach || !active()) return
    let bots: Array<{ id: string; name: string }>
    try {
      bots = await botsNow()
    } catch {
      return
    }
    await Promise.all(bots.map((bot) => pump(bot)))
  }

  const timer = setInterval(() => void sweep(), options.sweepMs ?? 2000)
  timer.unref?.()

  // ---- delivery: claim, type, ack ------------------------------------------

  /** Saves a message's files in the bot's folder; answers the line's attributes for them. */
  async function saveAttachments(
    bot: { id: string },
    place: BotPlace,
    event: BotEvent,
  ): Promise<Record<string, string>> {
    const files = event.attachments ?? []
    if (files.length === 0) return {}
    const dir = inboxDir(event)
    const meta: Record<string, string> = { attachments: String(files.length) }
    for (const [i, file] of files.entries()) {
      const key = `attachment_${i + 1}`
      try {
        const { bytes } = await store.files.readForBot(bot.id, file.id)
        meta[key] = await place.saveInbox(dir, file.name, bytes)
        meta[`${key}_type`] = file.type.replace(/[^A-Za-z0-9./+-]/g, "")
      } catch {
        meta[`${key}_error`] = "not saved"
      }
    }
    return meta
  }

  // Files are saved once per event; the line is made again for each claim,
  // since each claim carries a reply_token of its own.
  async function prepare(bot: { id: string }, place: BotPlace, event: BotEvent): Promise<string> {
    const of = heldBy(event)
    let ready = prepared.get(event.id)
    if (ready?.of !== of) {
      const files = await saveAttachments(bot, place, event)
      let body = event.content
      // What a webhook brought is always a file: it is a stranger's data, never part of a line.
      const fromWebhook = event.meta.trigger === "webhook"
      if (fromWebhook || needsFile(body)) {
        const dir = inboxDir(event)
        const name =
          event.meta.event === "message"
            ? "message.md"
            : fromWebhook
              ? "webhook.md"
              : `${event.meta.event ?? "event"}.md`
        let path: string
        try {
          path = await place.saveInbox(dir, name, new TextEncoder().encode(`${body}\n`))
        } catch (error) {
          const failures = (saveFailures.get(event.id) ?? 0) + 1
          saveFailures.set(event.id, failures)
          if (!(error instanceof PlaceError) && failures < SAVE_TRIES) throw error
          throw new NotSaved(
            error instanceof PlaceError ? error.message : "the file could not be made",
          )
        }
        saveFailures.delete(event.id)
        body = `(the whole text is in ${path}: read it)`
      }
      ready = { of, files, body }
      prepared.set(event.id, ready)
      if (prepared.size > 1000) prepared.delete(prepared.keys().next().value!)
    }
    const meta: Record<string, string> = {}
    for (const [key, value] of Object.entries({ ...event.meta, ...ready.files })) {
      if (META_KEY.test(key)) meta[key] = value
    }
    return chatLine(meta, ready.body)
  }

  /** Hands one event over: true once the bot's session took it and it is acknowledged. */
  async function deliver(bot: { id: string }, place: BotPlace, event: BotEvent): Promise<boolean> {
    if (event.permission) {
      // The owner's verdict: pressed in the terminal if that very dialog is still up.
      await place
        .answerPermission?.(event.permission.request_id, event.permission.behavior)
        .catch((error: unknown) => log(`chat: bot ${bot.id}: a verdict was not pressed: ${error}`))
      await store.ack(bot.id, [event.id])
      return true
    }
    const line = await prepare(bot, place, event)
    const taken = await place.send(line, event).catch(() => false)
    if (!taken) return false
    prepared.delete(event.id)
    await store.ack(bot.id, [event.id])
    return true
  }

  /** Sets one event aside, and tells the bot once, so it holds nothing else back. */
  async function defer(
    bot: { id: string },
    place: BotPlace,
    event: BotEvent,
    why: string,
  ): Promise<void> {
    const before = deferred.get(event.id)
    const failures = (before?.failures ?? 0) + 1
    const one: Deferred = {
      bot: bot.id,
      until: Date.now() + Math.min(2000 * 2 ** (failures - 1), 300_000),
      failures,
      told: before?.told ?? false,
    }
    deferred.set(event.id, one)
    if (deferred.size > 1000) deferred.delete(deferred.keys().next().value!)
    if (one.told) return
    const what =
      event.meta.event === "message"
        ? `a message from ${event.meta.person ?? "someone"}`
        : event.meta.job
          ? `what job ${event.meta.job} brought`
          : `a ${event.meta.event ?? "chat"} event`
    log(`chat: bot ${bot.id}: event ${event.id} could not be saved: ${why}`)
    const line = chatLine(
      { event: "not_saved", event_id: String(event.id) },
      `Throne could not save ${what} in your folder under .throne-chat/inbox/: ${why}. It is kept and tried again, and later events come first meanwhile. Fix that folder, or tell your owner.`,
    )
    one.told = await place.send(line, event).catch(() => false)
  }

  async function pump(bot: { id: string; name: string }): Promise<void> {
    if (closed || !options.reach || pumping.has(bot.id) || !active()) return
    const wait = backoff.get(bot.id)
    if (wait && Date.now() < wait.until) return
    pumping.add(bot.id)
    try {
      for (;;) {
        if (closed || !active()) break
        const place = await options.reach(bot.name)
        if (!place || place.hears === false) break
        const waiting = [...deferred]
          .filter(([, one]) => one.bot === bot.id && Date.now() < one.until)
          .map(([id]) => id)
        // Every claim also marks the bot as here: this loop is its presence.
        const event = await store.claim(bot.id, session, waiting)
        if (!event) {
          backoff.delete(bot.id)
          break
        }
        let taken: boolean
        try {
          taken = await deliver(bot, place, event)
        } catch (error) {
          if (!(error instanceof NotSaved)) throw error
          await store.releaseClaims(bot.id, session)
          await defer(bot, place, event, error.message)
          continue
        }
        if (!taken) {
          // Not taken (a dialog up, a session still starting): back first in the queue.
          await store.releaseClaims(bot.id, session)
          throw new Error("the bot's session did not take it")
        }
        deferred.delete(event.id)
        backoff.delete(bot.id)
      }
    } catch (error) {
      await store.releaseClaims(bot.id, session).catch(() => 0)
      const failures = (backoff.get(bot.id)?.failures ?? 0) + 1
      const ms = Math.min(500 * 2 ** (failures - 1), 30_000)
      backoff.set(bot.id, { until: Date.now() + ms, failures })
      if (failures === 1 || failures % 10 === 0) {
        log(`chat: delivery to bot ${bot.name} failed, again in ${ms} ms: ${error}`)
      }
    } finally {
      pumping.delete(bot.id)
    }
    if (woken.delete(bot.id)) await pump(bot)
  }

  // ---- the tools ----------------------------------------------------------

  /** A reply's files: each read from `.throne-chat/outbox/` where the bot runs, then stored for that conversation. */
  async function uploads(auth: BotAuth, input: ReplyToolInput): Promise<string[]> {
    const paths = input.attachments ?? []
    if (paths.length === 0) return []
    const place = await options.reach?.(auth.botName).catch(() => undefined)
    if (!place) {
      throw new PlaceError(
        "Not attached: throne cannot reach your folder right now. Nothing was sent.",
      )
    }
    const ids: string[] = []
    for (const path of paths) {
      let file: { bytes: Uint8Array; name: string }
      try {
        file = await place.readOutbox(path, store.files.maxBytes)
      } catch (err) {
        throw new PlaceError(
          `Not attached: ${err instanceof PlaceError ? err.message : "that file could not be read"}. Nothing was sent.`,
        )
      }
      ids.push(
        (await store.files.botUpload(auth.botId, input.reply_token, file.bytes, file.name)).id,
      )
    }
    return ids
  }

  async function callTool(auth: BotAuth, name: BotToolName, input: unknown): Promise<unknown> {
    const botId = auth.botId
    switch (name) {
      case "reply": {
        const { attachments: _paths, ...rest } = input as ReplyToolInput
        const ids = await uploads(auth, input as ReplyToolInput)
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

  // ---- MCP over HTTP ----------------------------------------------------------

  async function request(
    auth: BotAuth,
    method: string,
    params: Record<string, unknown>,
  ): Promise<object> {
    switch (method) {
      case "server/discover":
        return {
          supportedVersions: versions,
          capabilities: { tools: {} },
          _meta: { [prefix + "serverInfo"]: { name: "chat", version: VERSION } },
          instructions,
        }
      case "ping":
        return {}
      case "tools/list":
        return { tools }
      case "tools/call": {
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
        try {
          return toolText(JSON.stringify(await callTool(auth, name as BotToolName, decoded.value)))
        } catch (err) {
          if (err instanceof ApiError) {
            return toolText(`Chat refused (${err.code}): ${err.message}`, true)
          }
          if (err instanceof PlaceError) return toolText(err.message, true)
          return toolText("Chat could not do that just now. Try again shortly.", true)
        }
      }
    }
    throw new RpcError(-32601, "Method not found")
  }

  async function readBody(req: Request): Promise<string> {
    if (Number(req.headers.get("content-length") ?? "0") > MAX_RPC) {
      throw new ApiError(413, "too_large", `That is over the limit of ${MAX_RPC} bytes.`)
    }
    const text = await req.text()
    if (text.length > MAX_RPC) {
      throw new ApiError(413, "too_large", `That is over the limit of ${MAX_RPC} bytes.`)
    }
    return text
  }

  async function mcp(req: Request, auth: BotAuth): Promise<Response> {
    if (req.method !== "POST") return empty(405, { Allow: "POST" })
    const media = mcpMediaError(req.headers)
    if (media) return empty(media)
    const raw = await readBody(req)
    let id: string | number | null = null
    let validating = true
    try {
      let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
      try {
        msg = JSON.parse(raw)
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
      validateVersion(req.headers, msg.method, params)
      validating = false
      if (msg.id === undefined) return empty(202)
      const result = await request(auth, msg.method, params)
      return json(200, { jsonrpc: "2.0", id, result: { resultType: "complete", ...result } })
    } catch (err) {
      const { code, message, data } =
        err instanceof RpcError ? err : new RpcError(-32603, "Internal error")
      return json(validating ? 400 : 200, { jsonrpc: "2.0", id, error: { code, message, data } })
    }
  }

  return {
    async fetch(req, _url, path) {
      const h = req.headers.get("authorization") ?? ""
      const auth = await store.authBot(h.startsWith("Bearer ") ? h.slice(7).trim() : "")
      if (!auth) throw unauthorized()
      // A session calling its tools is there, whether or not chat has reached its terminal yet.
      await store.touchChannel(auth.botId)
      if (path[0] === "mcp" && path.length === 1) return mcp(req, auth)
      throw notFound()
    },
    kick(botName) {
      if (botName === undefined) {
        // A terminal changed (a dialog closed, a session came up): try each bot now.
        backoff.clear()
        void sweep()
        return
      }
      backoff.delete(botName)
      void store.db
        .get<{ id: string }>("SELECT id FROM chat_bots WHERE name = ?", botName)
        .then((row) => {
          if (!row) return
          backoff.delete(row.id)
          return pump({ id: row.id, name: botName })
        })
        .catch(() => undefined)
    },
    close() {
      closed = true
      clearInterval(timer)
      unsubscribe()
    },
  }
}
