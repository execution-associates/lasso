#!/usr/bin/env bun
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

const running = serve({
  dbPath: env.PARLEY_DB ?? "parley.db",
  port: Number(env.PARLEY_PORT ?? "8787"),
  hostname: env.PARLEY_HOST ?? "127.0.0.1",
  ...set("dataDir", env.PARLEY_DATA || undefined),
  ...set("vapidSubject", env.PARLEY_VAPID_SUBJECT || undefined),
  ...set("jobOfflineMs", number("PARLEY_JOB_OFFLINE_SECONDS", 1000)),
  ...set("askUndoMs", number("PARLEY_ASK_UNDO_SECONDS", 1000)),
  ...set("permissionTtlMs", number("PARLEY_PERMISSION_SECONDS", 1000)),
  ...set("attachmentMaxBytes", number("PARLEY_ATTACHMENT_MAX_BYTES")),
  ...set("quotaBytes", number("PARLEY_ATTACHMENT_QUOTA_BYTES")),
  ...set("adminPort", number("PARLEY_ADMIN_PORT")),
  ...set("settleMs", number("PARLEY_CHANNEL_SETTLE", 1000)),
  ...set("retentionMs", number("PARLEY_RETENTION_DAYS", 24 * 60 * 60 * 1000)),
})
if (running.adminUrl) console.error(`parley admin API on ${running.adminUrl}`)
console.error(`parley listening on ${running.url}`)

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void running.stop().then(() => process.exit(0))
  })
}
