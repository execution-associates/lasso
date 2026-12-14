import type { Chat } from "../chat.ts"
import type { Access } from "../cloudflare.ts"
import { channelsOf, extraChannels, type Bots } from "../bots.ts"
import { chatServer } from "../provision.ts"

export function privateReasons(
  name: string,
  bots: Pick<Bots, "spec" | "runningChannels">,
  access: Pick<Access, "admins" | "people">,
  chat: Chat,
) {
  const spec = bots.spec(name)
  if (!Array.isArray(spec.channels) || !Array.isArray(spec.args)) return ["unknown"]
  const admins = new Set(access.admins(true).map((email) => email.toLowerCase()))
  const reasons: string[] = []
  const db = chat.store.db
  const grants = db
    .query<{ person_id: string }, [string]>(
      "SELECT person_id FROM chat_grants g JOIN chat_bots b ON g.bot_id=b.id WHERE b.name=?",
    )
    .all(name)
  if (
    access.people(name).some((p) => !admins.has(p.email.toLowerCase())) ||
    grants.some((g) => g.person_id !== chat.adminPersonId())
  )
    reasons.push("people")
  const running = bots.runningChannels(name)
  const channels = new Set([...channelsOf(spec), ...running.flatMap((s) => s.channels)])
  for (const channel of channels) if (channel !== chatServer) reasons.push(`channel:${channel}`)
  if (extraChannels(spec) || running.some((s) => s.extra)) reasons.push("launch_channels")
  // The current and legacy hook routes both require this hash.
  if (
    db
      .query(
        "SELECT 1 FROM chat_jobs j JOIN chat_bots b ON b.id=j.bot_id WHERE b.name=? AND j.webhook_key_hash IS NOT NULL LIMIT 1",
      )
      .get(name)
  )
    reasons.push("webhook")
  return reasons
}
