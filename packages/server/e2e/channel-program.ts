export {}

// A stand-in for one of a bot's other channel servers (its WhatsApp, its
// Gmail): it pushes through throne with what its session hands it, and checks
// in as it starts and then every minute, as the real ones do. Its first
// check-in is a restart's test event.
const url = process.env.THRONE_URL
const bot = process.env.THRONE_BOT
const token = process.env.THRONE_CHANNEL_TOKEN
const source = process.env.THRONE_PUSH_SOURCE || "pager"

async function beat(): Promise<void> {
  if (!url || !bot || !token) return
  await fetch(`${url.replace(/\/+$/, "")}/hooks/bots/${encodeURIComponent(bot)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ source, beat: { pid: process.pid, pending: 0 } }),
  }).catch(() => undefined)
}
await beat()
setInterval(() => void beat(), 60_000)
await new Promise(() => {})
