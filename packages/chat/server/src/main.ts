#!/usr/bin/env bun
import { existsSync } from "node:fs"
import { join } from "node:path"
import { serve } from "./serve.ts"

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

// Chat on its own: its state in one folder, PGlite in `pg/` served on a
// socket in `pg-socket/`, and attachments in `chat-data/` unless
// LASSO_CHAT_DATA puts them elsewhere.
const state = env.LASSO_CHAT_STATE || "chat-state"
// Chat on its own once kept SQLite in LASSO_CHAT_DB (default chat.db), which
// nothing here copies: starting beside one would look like losing it all.
const sqlite = env.LASSO_CHAT_DB || "chat.db"
if (env.LASSO_CHAT_DB || (existsSync(sqlite) && !existsSync(join(state, "pg")))) {
  console.error(
    `chat: ${sqlite} is SQLite, which this chat does not read: its database is PGlite in ${join(state, "pg")}. ` +
      "Run chat inside lasso, which copies a lasso.db in, or move the SQLite file aside to start empty.",
  )
  process.exit(1)
}
const running = await serve({
  pg: { dataDir: join(state, "pg"), socketFolder: join(state, "pg-socket") },
  dataDir: env.LASSO_CHAT_DATA || join(state, "chat-data"),
  port: Number(env.LASSO_CHAT_PORT ?? "8787"),
  hostname: env.LASSO_CHAT_HOST ?? "127.0.0.1",
  ...set("vapidSubject", env.LASSO_CHAT_VAPID_SUBJECT || undefined),
  ...set("jobOfflineMs", number("LASSO_JOB_OFFLINE_SECONDS", 1000)),
  ...set("askUndoMs", number("LASSO_CHAT_ASK_UNDO_SECONDS", 1000)),
  ...set("permissionTtlMs", number("LASSO_CHAT_PERMISSION_SECONDS", 1000)),
  ...set("attachmentMaxBytes", number("LASSO_CHAT_ATTACHMENT_MAX_BYTES")),
  ...set("quotaBytes", number("LASSO_CHAT_ATTACHMENT_QUOTA_BYTES")),
  ...set("adminPort", number("LASSO_CHAT_ADMIN_PORT")),
  ...set("settleMs", number("LASSO_CHAT_CHANNEL_SETTLE", 1000)),
  ...set("retentionMs", number("LASSO_CHAT_RETENTION_DAYS", 24 * 60 * 60 * 1000)),
})
if (running.adminUrl) console.error(`chat admin API on ${running.adminUrl}`)
console.error(`chat listening on ${running.url}`)

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void running.stop().then(() => process.exit(0))
  })
}
