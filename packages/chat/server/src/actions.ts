/**
 * What a person and the administrator can do, as one table of actions each.
 *
 * An action is a name, what it does in a sentence, the HTTP route it is
 * served at, the query parameters it reads, the schema of its body, and a
 * plain function. The People API (`/v1`) and the Admin API dispatch through
 * these tables and add nothing of their own, so whatever else serves an
 * action (lasso's `/api/chat` door, an MCP tool) does exactly what the
 * route does: the same lookups, the same 404s, the same schema.
 *
 * Streams and file bytes are not actions: they are not one answer to one
 * call. They stay routes of their own in `app.ts`.
 */
import {
  AdminCreateBot,
  AdminCreateDevice,
  AdminCreatePerson,
  AdminGrant,
  AdminUpdateBot,
  AnswerAskRequest,
  CreateJobRequest,
  CreateThreadRequest,
  ImportWebhookRequest,
  Limits,
  PreviewRequest,
  PushSubscribeRequest,
  SendMessageRequest,
  UpdateBotRequest,
  UpdateJobRequest,
  UpdateSettingsRequest,
  UpdateThreadRequest,
} from "@lasso/chat-protocol"
import type { Schema } from "effect"
import { invalid } from "./errors.ts"
import type { Notifier } from "./push.ts"
import type { DeviceAuth, Store } from "./store.ts"

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export interface Action<Ctx> {
  /** A tool's name: lowercase words joined by `_`. */
  readonly name: string
  readonly description: string
  readonly method: Method
  /** Segments below the API's root; `:name` is a parameter. */
  readonly path: string
  /** The query parameters it reads, all optional. */
  readonly query?: readonly string[]
  /** The schema of its body. An action without one reads no body. */
  readonly input?: Schema.Top
  /** The status of a success (200). */
  readonly status?: number | ((out: unknown) => number)
  run(ctx: Ctx, call: Call): unknown
}

export interface Call {
  readonly params: Readonly<Record<string, string>>
  readonly query: URLSearchParams
  /** The decoded body, when the action has an `input`. */
  readonly input: unknown
}

/** What a person's action runs with: the store and who is calling. */
export interface PersonContext {
  readonly store: Store
  readonly notifier: Notifier
  readonly auth: DeviceAuth
}

/** What an administrator's action runs with: the store, and nobody in particular. */
export interface AdminContext {
  readonly store: Store
}

/** The action a request names, and its path parameters; undefined when none does. */
export function match<Ctx>(
  actions: readonly Action<Ctx>[],
  method: string,
  path: readonly string[],
): { action: Action<Ctx>; params: Record<string, string> } | undefined {
  for (const action of actions) {
    if (action.method !== method) continue
    const want = action.path.split("/")
    if (want.length !== path.length) continue
    const params: Record<string, string> = {}
    let ok = true
    for (let i = 0; i < want.length; i++) {
      const w = want[i] as string
      const got = path[i] as string
      if (w.startsWith(":")) params[w.slice(1)] = got
      else if (w !== got) ok = false
    }
    if (ok) return { action, params }
  }
  return undefined
}

export const statusOf = <Ctx>(action: Action<Ctx>, out: unknown): number =>
  typeof action.status === "function" ? action.status(out) : (action.status ?? 200)

function count(query: URLSearchParams, name: string, max: number): number | undefined {
  const raw = query.get(name)
  if (raw === null) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > max) throw invalid()
  return n
}

/** Each action's body, as its schema decoded it. */
const as = <S extends Schema.Top>(_schema: S, call: Call): S["Type"] => call.input as S["Type"]

const p = (call: Call, name: string): string => call.params[name] as string

const person = (a: Action<PersonContext>): Action<PersonContext> => a
const admin = (a: Action<AdminContext>): Action<AdminContext> => a

/** The People API: what one person does with the bots they hold. */
export const personActions: readonly Action<PersonContext>[] = [
  person({
    name: "me",
    description:
      "Who the caller is: the person, the device, the bots they hold and their settings.",
    method: "GET",
    path: "me",
    run: ({ store, auth }) => store.me(auth),
  }),
  person({
    name: "settings_update",
    description: "Set the caller's time zone and quiet hours; null clears one.",
    method: "PUT",
    path: "me/settings",
    input: UpdateSettingsRequest,
    run: ({ store, auth }, call) => ({
      settings: store.updateSettings(auth.personId, as(UpdateSettingsRequest, call)),
    }),
  }),
  person({
    name: "bot_list",
    description: "The bots the caller holds, each with whether its channel is connected.",
    method: "GET",
    path: "bots",
    run: ({ store, auth }) => ({ bots: store.listBots(auth.personId) }),
  }),
  person({
    name: "bot_update",
    description: "The owner turns a bot's permission relay off.",
    method: "PATCH",
    path: "bots/:bot",
    input: UpdateBotRequest,
    run: ({ store, auth }, call) => ({
      bot: store.updateBot(auth.personId, p(call, "bot"), as(UpdateBotRequest, call)),
    }),
  }),
  person({
    name: "job_list",
    description:
      "A bot's jobs and watches, for its owner. A one-off has once_at (its instant) and done once it has fired.",
    method: "GET",
    path: "bots/:bot/jobs",
    run: ({ store, auth }, call) => {
      const owned = store.ownedBot(auth.personId, p(call, "bot"))
      return { jobs: store.jobs.list(owned.id) }
    },
  }),
  person({
    name: "job_create",
    description:
      "Make a job (a prompt on a cron schedule, or once at once_at) or, with a command, a watch, for a bot the caller owns.",
    method: "POST",
    path: "bots/:bot/jobs",
    input: CreateJobRequest,
    status: 201,
    run: ({ store, auth }, call) => {
      const owned = store.ownedBot(auth.personId, p(call, "bot"))
      return { job: store.jobs.create(owned.id, as(CreateJobRequest, call), "owner") }
    },
  }),
  person({
    name: "bot_job_preview",
    description:
      "The next fire times of a schedule not saved yet (a cron, or a one-off's once_at), for a bot the caller owns.",
    method: "POST",
    path: "bots/:bot/jobs/preview",
    input: PreviewRequest,
    run: ({ store, auth }, call) => {
      store.ownedBot(auth.personId, p(call, "bot"))
      const r = as(PreviewRequest, call)
      return store.jobs.preview(r.cron, r.time_zone, r.count, r.once_at)
    },
  }),
  person({
    name: "schedule_preview",
    description: "The next fire times of a schedule not saved yet: a cron, or a one-off's once_at.",
    method: "POST",
    path: "jobs/preview",
    input: PreviewRequest,
    run: ({ store }, call) => {
      const r = as(PreviewRequest, call)
      return store.jobs.preview(r.cron, r.time_zone, r.count, r.once_at)
    },
  }),
  person({
    name: "job_get",
    description: "One job of a bot the caller owns.",
    method: "GET",
    path: "jobs/:job",
    run: ({ store, auth }, call) => ({ job: store.jobs.owned(auth.personId, p(call, "job")).job }),
  }),
  person({
    name: "job_update",
    description:
      "Change a job: its prompt, schedule (cron, or once_at for a one-off; setting one clears the other), zone, command or whether it is on.",
    method: "PATCH",
    path: "jobs/:job",
    input: UpdateJobRequest,
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      return { job: store.jobs.update(botId, job.id, as(UpdateJobRequest, call)) }
    },
  }),
  person({
    name: "job_delete",
    description: "Delete a job.",
    method: "DELETE",
    path: "jobs/:job",
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      store.jobs.delete(botId, job.id)
      return { deleted: true }
    },
  }),
  person({
    name: "job_run",
    description: "Fire a job now.",
    method: "POST",
    path: "jobs/:job/run",
    status: 202,
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      return store.jobs.runNow(botId, job.id)
    },
  }),
  person({
    name: "job_preview",
    description: "A job's next fire times, as instants.",
    method: "GET",
    path: "jobs/:job/preview",
    query: ["count"],
    run: ({ store, auth }, call) => {
      const { job } = store.jobs.owned(auth.personId, p(call, "job"))
      return store.jobs.previewJob(job, count(call.query, "count", Limits.previewMax))
    },
  }),
  person({
    name: "job_webhook_enable",
    description: "Turn a job's webhook on, or replace its key; the key is in this answer only.",
    method: "POST",
    path: "jobs/:job/webhook",
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      return store.jobs.enableWebhook(botId, job.id)
    },
  }),
  person({
    name: "job_webhook_import",
    description:
      "Move a webhook from the current lasso: the job answers its old address (/hooks/bots/<bot>/<job>) with the key its callers already send, so they change nothing.",
    method: "PUT",
    path: "jobs/:job/webhook/import",
    input: ImportWebhookRequest,
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      const body = call.input as ImportWebhookRequest
      return { job: store.jobs.importWebhook(botId, job.id, body.path, body.key) }
    },
  }),
  person({
    name: "job_webhook_disable",
    description: "Turn a job's webhook off.",
    method: "DELETE",
    path: "jobs/:job/webhook",
    run: ({ store, auth }, call) => {
      const { botId, job } = store.jobs.owned(auth.personId, p(call, "job"))
      return { job: store.jobs.disableWebhook(botId, job.id) }
    },
  }),
  person({
    name: "attachment_delete",
    description: "Delete one of the caller's files.",
    method: "DELETE",
    path: "attachments/:attachment",
    run: ({ store, auth }, call) => {
      store.files.delete(auth.personId, p(call, "attachment"))
      return { deleted: true }
    },
  }),
  person({
    name: "push_key",
    description: "The Web Push public key a subscription is made against.",
    method: "GET",
    path: "push/key",
    run: async ({ notifier }) => ({ public_key: await notifier.webpush.publicKey() }),
  }),
  person({
    name: "push_status",
    description: "Whether the calling device has a Web Push subscription.",
    method: "GET",
    path: "push/subscription",
    run: ({ notifier, auth }) => ({ subscribed: notifier.subscribed(auth) }),
  }),
  person({
    name: "push_subscribe",
    description: "Set the calling device's Web Push subscription.",
    method: "PUT",
    path: "push/subscription",
    input: PushSubscribeRequest,
    run: ({ notifier, auth }, call) => {
      notifier.subscribe(auth, as(PushSubscribeRequest, call))
      return { subscribed: true }
    },
  }),
  person({
    name: "push_unsubscribe",
    description: "Remove the calling device's Web Push subscription.",
    method: "DELETE",
    path: "push/subscription",
    run: ({ notifier, auth }) => {
      notifier.unsubscribe(auth)
      return { subscribed: false }
    },
  }),
  person({
    name: "thread_list",
    description: "The caller's threads; archived ones only when asked.",
    method: "GET",
    path: "threads",
    query: ["archived"],
    run: ({ store, auth }, call) => {
      const archived = call.query.get("archived")
      if (archived !== null && archived !== "true" && archived !== "false") throw invalid()
      return { threads: store.listThreads(auth.personId, archived === "true") }
    },
  }),
  person({
    name: "thread_create",
    description: "Open another thread with a bot.",
    method: "POST",
    path: "threads",
    input: CreateThreadRequest,
    status: 201,
    run: ({ store, auth }, call) => {
      const r = as(CreateThreadRequest, call)
      return { thread: store.createThread(auth.personId, r.bot, r.title) }
    },
  }),
  person({
    name: "thread_get",
    description: "One of the caller's threads.",
    method: "GET",
    path: "threads/:thread",
    run: ({ store, auth }, call) => ({ thread: store.getThread(auth.personId, p(call, "thread")) }),
  }),
  person({
    name: "thread_update",
    description: "Rename a thread, or archive or bring back one that is not the main thread.",
    method: "PATCH",
    path: "threads/:thread",
    input: UpdateThreadRequest,
    run: ({ store, auth }, call) => ({
      thread: store.updateThread(auth.personId, p(call, "thread"), as(UpdateThreadRequest, call)),
    }),
  }),
  person({
    name: "message_list",
    description: "A thread's messages, oldest first, paged by cursor with before or after.",
    method: "GET",
    path: "threads/:thread/messages",
    query: ["limit", "before", "after"],
    run: ({ store, auth }, call) => {
      const q: { limit?: number; before?: string; after?: string } = {}
      const limit = count(call.query, "limit", Limits.pageMax)
      if (limit !== undefined) q.limit = limit
      const before = call.query.get("before")
      const after = call.query.get("after")
      if (before !== null && after !== null) throw invalid()
      if (before !== null) q.before = before
      if (after !== null) q.after = after
      return store.listMessages(auth.personId, p(call, "thread"), q)
    },
  }),
  person({
    name: "message_send",
    description: "Send a message in a thread; client_id makes a retry idempotent.",
    method: "POST",
    path: "threads/:thread/messages",
    input: SendMessageRequest,
    status: (out) => ((out as { replayed?: boolean }).replayed ? 200 : 202),
    run: ({ store, auth }, call) => {
      // Only `text`, `client_id` and `attachments` are read. Anything else
      // in the body, a claimed identity included, is gone by now.
      const r = as(SendMessageRequest, call)
      return store.sendMessage(auth, p(call, "thread"), r.text, r.client_id, r.attachments)
    },
  }),
  person({
    name: "ask_list",
    description: "The caller's asks: open, closed or all.",
    method: "GET",
    path: "asks",
    query: ["state", "limit"],
    run: ({ store, auth }, call) => {
      const state = call.query.get("state") ?? "open"
      if (state !== "open" && state !== "closed" && state !== "all") throw invalid()
      return { asks: store.listAsks(auth.personId, state, count(call.query, "limit", 500)) }
    },
  }),
  person({
    name: "ask_get",
    description: "One ask.",
    method: "GET",
    path: "asks/:ask",
    run: ({ store, auth }, call) => ({ ask: store.getAsk(auth.personId, p(call, "ask")) }),
  }),
  person({
    name: "ask_answer",
    description: "Answer an ask with an option's id, or in the person's own words.",
    method: "POST",
    path: "asks/:ask/answer",
    input: AnswerAskRequest,
    run: ({ store, auth }, call) => ({
      ask: store.answerAsk(auth, p(call, "ask"), as(AnswerAskRequest, call)),
    }),
  }),
  person({
    name: "ask_drop",
    description: "Dismiss an ask without answering; it can be reopened until reopen_until.",
    method: "POST",
    path: "asks/:ask/drop",
    run: ({ store, auth }, call) => ({ ask: store.dropAsk(auth, p(call, "ask")) }),
  }),
  person({
    name: "ask_thread",
    description:
      "The ask's own thread to talk it over in: made the first time, titled from the question and started with the ask, the same one after.",
    method: "POST",
    path: "asks/:ask/thread",
    run: ({ store, auth }, call) => ({ thread: store.askThread(auth.personId, p(call, "ask")) }),
  }),
  person({
    name: "ask_reopen",
    description: "Undo a drop while its undo window is open.",
    method: "POST",
    path: "asks/:ask/reopen",
    run: ({ store, auth }, call) => ({ ask: store.reopenAsk(auth, p(call, "ask")) }),
  }),
]

/** The Admin API: people, devices, bots, grants, and any bot's jobs. */
export const adminActions: readonly Action<AdminContext>[] = [
  admin({
    name: "overview",
    description: "People, bots, grants, and each bot's connection.",
    method: "GET",
    path: "overview",
    run: ({ store }) => store.overview(),
  }),
  admin({
    name: "person_list",
    description: "Every person.",
    method: "GET",
    path: "people",
    run: ({ store }) => ({ people: store.overview().people }),
  }),
  admin({
    name: "person_create",
    description: "Add a person.",
    method: "POST",
    path: "people",
    input: AdminCreatePerson,
    status: 201,
    run: ({ store }, call) => ({ person: store.addPerson(as(AdminCreatePerson, call).name) }),
  }),
  admin({
    name: "person_disable",
    description: "Stop a person's access.",
    method: "POST",
    path: "people/:person/disable",
    run: ({ store }, call) => {
      store.setPersonDisabled(p(call, "person"), true)
      return { disabled: true }
    },
  }),
  admin({
    name: "person_enable",
    description: "Restore a person's access.",
    method: "POST",
    path: "people/:person/enable",
    run: ({ store }, call) => {
      store.setPersonDisabled(p(call, "person"), false)
      return { disabled: false }
    },
  }),
  admin({
    name: "device_create",
    description: "Pair a device for a person; its token is in this answer only.",
    method: "POST",
    path: "people/:person/devices",
    input: AdminCreateDevice,
    status: 201,
    run: ({ store }, call) => ({
      device: store.addDevice(p(call, "person"), as(AdminCreateDevice, call).label),
    }),
  }),
  admin({
    name: "device_revoke",
    description: "Sign a device out.",
    method: "DELETE",
    path: "devices/:device",
    run: ({ store }, call) => {
      store.revokeDevice(p(call, "device"))
      return { revoked: true }
    },
  }),
  admin({
    name: "bot_list",
    description: "Every bot.",
    method: "GET",
    path: "bots",
    run: ({ store }) => ({ bots: store.overview().bots }),
  }),
  admin({
    name: "bot_create",
    description: "Make a bot's inbox; its token is in this answer only.",
    method: "POST",
    path: "bots",
    input: AdminCreateBot,
    status: 201,
    run: ({ store }, call) => ({ bot: store.addBot(as(AdminCreateBot, call).name) }),
  }),
  admin({
    name: "bot_update",
    description: "Turn a bot's permission relay on or off.",
    method: "PATCH",
    path: "bots/:bot",
    input: AdminUpdateBot,
    run: ({ store }, call) => {
      const name = p(call, "bot")
      store.setPermissionRelay(name, as(AdminUpdateBot, call).permission_relay)
      return { bot: store.overview().bots.find((x) => x.name === name) }
    },
  }),
  admin({
    name: "bot_delete",
    description: "Delete a bot and everything that was its.",
    method: "DELETE",
    path: "bots/:bot",
    run: ({ store }, call) => {
      store.deleteBot(p(call, "bot"))
      return { deleted: true }
    },
  }),
  admin({
    name: "bot_token",
    description: "Replace a bot's token; the new one is in this answer only.",
    method: "POST",
    path: "bots/:bot/token",
    run: ({ store }, call) => store.rotateBotToken(p(call, "bot")),
  }),
  admin({
    name: "bot_job_list",
    description:
      'A bot\'s jobs, watches included. A one-off has once_at (its instant, cron "") and done: true once it has fired or was missed.',
    method: "GET",
    path: "bots/:bot/jobs",
    run: ({ store }, call) => ({ jobs: store.jobs.list(store.botByName(p(call, "bot")).id) }),
  }),
  admin({
    name: "bot_job_create",
    description:
      "Make a job or a watch for a bot: on a cron, or once at once_at (a one-off, fired once and then kept as done).",
    method: "POST",
    path: "bots/:bot/jobs",
    input: CreateJobRequest,
    status: 201,
    run: ({ store }, call) => ({
      job: store.jobs.create(
        store.botByName(p(call, "bot")).id,
        as(CreateJobRequest, call),
        "owner",
      ),
    }),
  }),
  admin({
    name: "bot_job_update",
    description:
      "Change a bot's job, named by id or name. Setting cron clears once_at and the other way round.",
    method: "PATCH",
    path: "bots/:bot/jobs/:job",
    input: UpdateJobRequest,
    run: ({ store }, call) => ({
      job: store.jobs.update(
        store.botByName(p(call, "bot")).id,
        p(call, "job"),
        as(UpdateJobRequest, call),
      ),
    }),
  }),
  admin({
    name: "bot_job_delete",
    description: "Delete a bot's job.",
    method: "DELETE",
    path: "bots/:bot/jobs/:job",
    run: ({ store }, call) => {
      store.jobs.delete(store.botByName(p(call, "bot")).id, p(call, "job"))
      return { deleted: true }
    },
  }),
  admin({
    name: "bot_job_run",
    description: "Fire a bot's job now.",
    method: "POST",
    path: "bots/:bot/jobs/:job/run",
    status: 202,
    run: ({ store }, call) => store.jobs.runNow(store.botByName(p(call, "bot")).id, p(call, "job")),
  }),
  admin({
    name: "grant_list",
    description: "Every grant.",
    method: "GET",
    path: "grants",
    run: ({ store }) => ({ grants: store.overview().grants }),
  }),
  admin({
    name: "grant_set",
    description: "Grant a person a bot, or change whether they own it.",
    method: "PUT",
    path: "grants/:person/:bot",
    input: AdminGrant,
    run: ({ store }, call) => {
      const owner = as(AdminGrant, call).owner ?? false
      store.grant(p(call, "person"), p(call, "bot"), owner)
      return { granted: true, owner }
    },
  }),
  admin({
    name: "grant_revoke",
    description: "Take a bot from a person.",
    method: "DELETE",
    path: "grants/:person/:bot",
    run: ({ store }, call) => {
      store.revokeGrant(p(call, "person"), p(call, "bot"))
      return { revoked: true }
    },
  }),
]
