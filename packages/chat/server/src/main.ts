#!/usr/bin/env bun
import { existsSync } from "node:fs"
import { join } from "node:path"
import { serve } from "./serve.ts"
import { adoptVariables } from "@throne/protocol"

adoptVariables(process.env)

const env = process.env
/** A whole number from the environment, or nothing: an unset option keeps its default. */
const number = (name: string, scale = 1): number | undefined => {
  const raw = env[name]
  if (raw === undefined || raw === "") return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} is not a number`)
  return n * scale
}
const set = <K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } =>
  value === undefined ? {} : ({ [key]: value } as { [P in K]: V })

// Chat on its own: its database the Postgres server at THRONE_DATABASE_URL,
// attachments in THRONE_CHAT_DATA (default `chat-data` in its state folder,
// THRONE_CHAT_STATE).
const url = env.THRONE_DATABASE_URL?.trim()
const state = env.THRONE_CHAT_STATE || "chat-state"
// Chat 10.0 kept PGlite in `<state>/pg`, which nothing copies to a server:
// starting beside it would look like losing it all.
if (existsSync(join(state, "pg"))) {
  console.error(
    `chat: ${join(state, "pg")} holds a PGlite database from chat 10.0, which this chat does not read. Move it aside to start on the Postgres server.`,
  )
  process.exit(1)
}
// Chat on its own once kept SQLite in THRONE_CHAT_DB (default chat.db), which
// nothing here copies: starting beside one would look like losing it all.
const sqlite = env.THRONE_CHAT_DB || "chat.db"
if (env.THRONE_CHAT_DB || existsSync(sqlite) || !url) {
  console.error(
    url
      ? `chat: ${sqlite} is SQLite, which this chat does not read. Run chat inside throne, which copies a lasso.db in, or move the SQLite file aside to start empty.`
      : "chat: THRONE_DATABASE_URL is not set: chat keeps its tables in a Postgres server",
  )
  process.exit(1)
}
const running = await serve({
  url,
  dataDir: env.THRONE_CHAT_DATA || join(state, "chat-data"),
  port: Number(env.THRONE_CHAT_PORT ?? "8787"),
  hostname: env.THRONE_CHAT_HOST ?? "127.0.0.1",
  ...set("vapidSubject", env.THRONE_CHAT_VAPID_SUBJECT || undefined),
  ...set("jobOfflineMs", number("THRONE_JOB_OFFLINE_SECONDS", 1000)),
  ...set("askUndoMs", number("THRONE_CHAT_ASK_UNDO_SECONDS", 1000)),
  ...set("permissionTtlMs", number("THRONE_CHAT_PERMISSION_SECONDS", 1000)),
  ...set("attachmentMaxBytes", number("THRONE_CHAT_ATTACHMENT_MAX_BYTES")),
  ...set("quotaBytes", number("THRONE_CHAT_ATTACHMENT_QUOTA_BYTES")),
  ...set("adminPort", number("THRONE_CHAT_ADMIN_PORT")),
  ...set("settleMs", number("THRONE_CHAT_CHANNEL_SETTLE", 1000)),
  ...set("retentionMs", number("THRONE_CHAT_RETENTION_DAYS", 24 * 60 * 60 * 1000)),
})
if (running.adminUrl) console.error(`chat admin API on ${running.adminUrl}`)
console.error(`chat listening on ${running.url}`)

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void running.stop().then(() => process.exit(0))
  })
}
