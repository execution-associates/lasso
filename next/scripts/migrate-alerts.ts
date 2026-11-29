// Moves bots' heartbeat alert channels from the current lasso into this one:
// `bun scripts/migrate-alerts.ts <bot>... [--disabled]`. Each channel's
// secrets (its ping URL and ping secret) are opened with the current lasso's
// key (HKDF-SHA256 of its age identity, as alertchannels.go derives it) and
// handed straight to this lasso's `POST /api/alerts/channels`, which seals
// them under its own key. No value is printed, logged or written anywhere
// else, and the monitor's ping secret is not rotated, so the current lasso's
// copy stays a working rollback. It reads `~/.lasso/lasso.db` read-only and
// changes nothing there: disable the old channel there (update_alert_channel)
// so only one lasso keeps the monitor. A bot that already has a heartbeat
// here is skipped. Run on the host (the old key is there); LASSO_NEXT_URL
// names this lasso (default http://127.0.0.1:8390).
import { Database } from "bun:sqlite"
import { createDecipheriv, hkdfSync } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const args = process.argv.slice(2)
const disabled = args.includes("--disabled")
const bots = args.filter((one) => !one.startsWith("--"))
if (bots.length === 0) {
  console.error("usage: bun scripts/migrate-alerts.ts <bot>... [--disabled]")
  process.exit(2)
}
const oldDir = process.env.LASSO_OLD_DIR ?? join(homedir(), ".lasso")
const next = process.env.LASSO_NEXT_URL ?? "http://127.0.0.1:8390"

const identity = readFileSync(join(oldDir, "age.txt"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .findLast((line) => line.startsWith("AGE-SECRET-KEY-"))
if (!identity) throw new Error("the current lasso's age.txt holds no identity")
const key = Buffer.from(
  hkdfSync("sha256", identity, Buffer.alloc(0), "lasso alert channel secrets v1", 32),
)

const open = (sealed: string): Record<string, string> => {
  if (!sealed.startsWith("v1:")) throw new Error("unknown format")
  const raw = Buffer.from(sealed.slice(3), "base64")
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12))
  d.setAuthTag(raw.subarray(raw.length - 16))
  const plain = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()])
  return JSON.parse(plain.toString("utf8")) as Record<string, string>
}

const db = new Database(join(oldDir, "lasso.db"), { readonly: true })
const rows = db
  .query<{ id: number; name: string; config: string; secret: string; enabled: number }, []>(
    "SELECT id, name, config, secret, enabled FROM alert_channels WHERE kind = 'heartbeat'",
  )
  .all()

const listed = (await (await fetch(`${next}/api/alerts/channels`)).json()) as {
  channels: Array<{ kind: string; config: Record<string, string> }>
}

for (const bot of bots) {
  const row = rows.find((one) => (JSON.parse(one.config) as Record<string, string>).bot === bot)
  if (!row) {
    console.log(`${bot}: the current lasso has no heartbeat for it`)
    continue
  }
  if (listed.channels.some((one) => one.kind === "heartbeat" && one.config.bot === bot)) {
    console.log(`${bot}: already has a heartbeat here, skipped`)
    continue
  }
  const config = JSON.parse(row.config) as Record<string, string>
  const secrets = open(row.secret)
  const answer = await fetch(`${next}/api/alerts/channels`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "heartbeat",
      name: row.name,
      enabled: !disabled,
      config: { bot, every: config.every ?? "60", on_hold: config.on_hold ?? "pause" },
      secrets: { url: secrets.url ?? "", ping_secret: secrets.ping_secret ?? "" },
    }),
  })
  const out = (await answer.json().catch(() => ({}))) as {
    channel?: { id: number; secrets_set: Array<string> }
    error?: string
  }
  console.log(
    answer.ok && out.channel
      ? `${bot}: channel ${out.channel.id} (${disabled ? "disabled" : "enabled"}; secrets ${out.channel.secrets_set.join(", ")}), from the current lasso's channel ${row.id}`
      : `${bot}: refused: ${out.error ?? answer.status}`,
  )
}
