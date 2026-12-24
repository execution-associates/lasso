/**
 * What a person and the administrator can do, as one table of actions each.
 *
 * An action is a name, what it does in a sentence, the HTTP route it is
 * served at, the query parameters it reads, the schema of its body, and a
 * plain function. The People API (`/v1`) and the Admin API dispatch through
 * these tables and add nothing of their own, so whatever else serves an
 * action (throne's `/api/chat` door, an MCP tool) does exactly what the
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
  Limits,
  PushSubscribeRequest,
  SendMessageRequest,
  UpdateBotRequest,
  UpdateSettingsRequest,
} from "@throne/chat-protocol"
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
    run: async ({ store, auth }) => await store.me(auth),
  }),
  person({
    name: "settings_update",
    description: "Set the caller's time zone and quiet hours; null clears one.",
    method: "PUT",
    path: "me/settings",
    input: UpdateSettingsRequest,
    run: async ({ store, auth }, call) => ({
      settings: await store.updateSettings(auth.personId, as(UpdateSettingsRequest, call)),
    }),
  }),
  person({
    name: "bot_list",
    description: "The bots the caller holds, each with whether its channel is connected.",
    method: "GET",
    path: "bots",
    run: async ({ store, auth }) => ({ bots: await store.listBots(auth.personId) }),
  }),
  person({
    name: "bot_update",
    description: "The owner turns a bot's permission relay off.",
    method: "PATCH",
    path: "bots/:bot",
    input: UpdateBotRequest,
    run: async ({ store, auth }, call) => ({
      bot: await store.updateBot(auth.personId, p(call, "bot"), as(UpdateBotRequest, call)),
    }),
  }),
  person({
    name: "attachment_delete",
    description: "Delete one of the caller's files.",
    method: "DELETE",
    path: "attachments/:attachment",
    run: async ({ store, auth }, call) => {
      await store.files.delete(auth.personId, p(call, "attachment"))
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
    run: async ({ notifier, auth }) => ({ subscribed: await notifier.subscribed(auth) }),
  }),
  person({
    name: "push_subscribe",
    description: "Set the calling device's Web Push subscription.",
    method: "PUT",
    path: "push/subscription",
    input: PushSubscribeRequest,
    run: async ({ notifier, auth }, call) => {
      await notifier.subscribe(auth, as(PushSubscribeRequest, call))
      return { subscribed: true }
    },
  }),
  person({
    name: "push_unsubscribe",
    description: "Remove the calling device's Web Push subscription.",
    method: "DELETE",
    path: "push/subscription",
    run: async ({ notifier, auth }) => {
      await notifier.unsubscribe(auth)
      return { subscribed: false }
    },
  }),
  person({
    name: "message_list",
    description:
      "The caller's conversation with a bot, oldest first, paged by cursor with before or after.",
    method: "GET",
    path: "bots/:bot/messages",
    query: ["limit", "before", "after"],
    run: async ({ store, auth }, call) => {
      const q: { limit?: number; before?: string; after?: string } = {}
      const limit = count(call.query, "limit", Limits.pageMax)
      if (limit !== undefined) q.limit = limit
      const before = call.query.get("before")
      const after = call.query.get("after")
      if (before !== null && after !== null) throw invalid()
      if (before !== null) q.before = before
      if (after !== null) q.after = after
      return await store.listMessages(auth.personId, p(call, "bot"), q)
    },
  }),
  person({
    name: "message_send",
    description: "Send a bot a message; client_id makes a retry idempotent.",
    method: "POST",
    path: "bots/:bot/messages",
    input: SendMessageRequest,
    status: (out) => ((out as { replayed?: boolean }).replayed ? 200 : 202),
    run: async ({ store, auth }, call) => {
      // Only `text`, `client_id` and `attachments` are read. Anything else
      // in the body, a claimed identity included, is gone by now.
      const r = as(SendMessageRequest, call)
      return await store.sendMessage(auth, p(call, "bot"), r.text, r.client_id, r.attachments)
    },
  }),
  person({
    name: "ask_list",
    description:
      "The caller's asks from bots alone: open, closed or all. In throne, inbox lists these and agents' asks together.",
    method: "GET",
    path: "asks",
    query: ["state", "limit"],
    run: async ({ store, auth }, call) => {
      const state = call.query.get("state") ?? "open"
      if (state !== "open" && state !== "closed" && state !== "all") throw invalid()
      return { asks: await store.listAsks(auth.personId, state, count(call.query, "limit", 500)) }
    },
  }),
  person({
    name: "ask_get",
    description: "One ask.",
    method: "GET",
    path: "asks/:ask",
    run: async ({ store, auth }, call) => ({
      ask: await store.getAsk(auth.personId, p(call, "ask")),
    }),
  }),
  person({
    name: "ask_answer",
    description: "Answer an ask with an option's id, or in the person's own words.",
    method: "POST",
    path: "asks/:ask/answer",
    input: AnswerAskRequest,
    run: async ({ store, auth }, call) => ({
      ask: await store.answerAsk(auth, p(call, "ask"), as(AnswerAskRequest, call)),
    }),
  }),
  person({
    name: "ask_drop",
    description: "Dismiss an ask without answering; it can be reopened until reopen_until.",
    method: "POST",
    path: "asks/:ask/drop",
    run: async ({ store, auth }, call) => ({ ask: await store.dropAsk(auth, p(call, "ask")) }),
  }),
  person({
    name: "ask_reopen",
    description: "Undo a drop while its undo window is open.",
    method: "POST",
    path: "asks/:ask/reopen",
    run: async ({ store, auth }, call) => ({ ask: await store.reopenAsk(auth, p(call, "ask")) }),
  }),
]

/** The Admin API: people, devices, bots, grants, and any bot's jobs. */
export const adminActions: readonly Action<AdminContext>[] = [
  admin({
    name: "overview",
    description: "People, bots, grants, and each bot's connection.",
    method: "GET",
    path: "overview",
    run: async ({ store }) => await store.overview(),
  }),
  admin({
    name: "person_list",
    description: "Every person.",
    method: "GET",
    path: "people",
    run: async ({ store }) => ({ people: (await store.overview()).people }),
  }),
  admin({
    name: "person_create",
    description: "Add a person.",
    method: "POST",
    path: "people",
    input: AdminCreatePerson,
    status: 201,
    run: async ({ store }, call) => ({
      person: await store.addPerson(as(AdminCreatePerson, call).name),
    }),
  }),
  admin({
    name: "person_disable",
    description: "Stop a person's access.",
    method: "POST",
    path: "people/:person/disable",
    run: async ({ store }, call) => {
      await store.setPersonDisabled(p(call, "person"), true)
      return { disabled: true }
    },
  }),
  admin({
    name: "person_enable",
    description: "Restore a person's access.",
    method: "POST",
    path: "people/:person/enable",
    run: async ({ store }, call) => {
      await store.setPersonDisabled(p(call, "person"), false)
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
    run: async ({ store }, call) => ({
      device: await store.addDevice(p(call, "person"), as(AdminCreateDevice, call).label),
    }),
  }),
  admin({
    name: "device_revoke",
    description: "Sign a device out.",
    method: "DELETE",
    path: "devices/:device",
    run: async ({ store }, call) => {
      await store.revokeDevice(p(call, "device"))
      return { revoked: true }
    },
  }),
  admin({
    name: "bot_list",
    description: "Every bot.",
    method: "GET",
    path: "bots",
    run: async ({ store }) => ({ bots: (await store.overview()).bots }),
  }),
  admin({
    name: "bot_create",
    description: "Make a bot's inbox; its token is in this answer only.",
    method: "POST",
    path: "bots",
    input: AdminCreateBot,
    status: 201,
    run: async ({ store }, call) => ({ bot: await store.addBot(as(AdminCreateBot, call).name) }),
  }),
  admin({
    name: "bot_update",
    description: "Turn a bot's permission relay on or off.",
    method: "PATCH",
    path: "bots/:bot",
    input: AdminUpdateBot,
    run: async ({ store }, call) => {
      const name = p(call, "bot")
      await store.setPermissionRelay(name, as(AdminUpdateBot, call).permission_relay)
      return { bot: (await store.overview()).bots.find((x) => x.name === name) }
    },
  }),
  admin({
    name: "bot_delete",
    description: "Delete a bot and everything that was its.",
    method: "DELETE",
    path: "bots/:bot",
    run: async ({ store }, call) => {
      await store.deleteBot(p(call, "bot"))
      return { deleted: true }
    },
  }),
  admin({
    name: "bot_token",
    description: "Replace a bot's token; the new one is in this answer only.",
    method: "POST",
    path: "bots/:bot/token",
    run: async ({ store }, call) => await store.rotateBotToken(p(call, "bot")),
  }),
  admin({
    name: "grant_list",
    description: "Every grant.",
    method: "GET",
    path: "grants",
    run: async ({ store }) => ({ grants: (await store.overview()).grants }),
  }),
  admin({
    name: "grant_set",
    description: "Grant a person a bot, or change whether they own it.",
    method: "PUT",
    path: "grants/:person/:bot",
    input: AdminGrant,
    run: async ({ store }, call) => {
      const owner = as(AdminGrant, call).owner ?? false
      await store.grant(p(call, "person"), p(call, "bot"), owner)
      return { granted: true, owner }
    },
  }),
  admin({
    name: "grant_revoke",
    description: "Take a bot from a person.",
    method: "DELETE",
    path: "grants/:person/:bot",
    run: async ({ store }, call) => {
      await store.revokeGrant(p(call, "person"), p(call, "bot"))
      return { revoked: true }
    },
  }),
]
