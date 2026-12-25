// What lets throne's page inside Claude (app-bridge.ts) act as the person who
// opened it. `open_throne` mints a ticket and answers it only in the result's
// `_meta`, which Claude hands to the page and leaves out of what the model reads:
// so a model that calls the page's own tool by itself gets nowhere, and what
// throne keeps from tools on purpose (`notActions`, actions.ts) stays kept from
// them. It is a second lock, not the only one: Claude Code writes a result's `_meta`
// into the session's transcript, where a model with a shell could read it, and
// there it is the tool's visibility that keeps it from being called.
//
// Only a ticket's hash is kept, in the database, so a page survives a deploy.
import { createHash, randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"

/** A ticket ends this long after its page last asked for anything. */
export const ticketMs = 30 * 60_000
/** A ticket in use is written down again at most this often. */
const renewMs = 5 * 60_000
const key = "app_tickets"

interface Entry {
  readonly email: string
  readonly until: number
}
type Entries = Record<string, Entry>

const hashOf = (ticket: string) => createHash("sha256").update(ticket).digest("hex")

export class AppTickets {
  private readonly held = new Map<string, Entry>()

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async mint(email: string): Promise<string> {
    const ticket = randomBytes(32).toString("hex")
    await this.keep(hashOf(ticket), { email: email.toLowerCase(), until: this.now() + ticketMs })
    return ticket
  }

  /** The ticket's name when it is this person's and still good, which keeps it good. */
  async use(ticket: unknown, email: string): Promise<string | undefined> {
    if (typeof ticket !== "string" || !/^[a-f0-9]{64}$/.test(ticket)) return undefined
    const hash = hashOf(ticket)
    const now = this.now()
    const entry = this.held.get(hash) ?? (await this.read())[hash]
    if (!entry || entry.until <= now || entry.email !== email.toLowerCase()) {
      if (entry && entry.until <= now) this.held.delete(hash)
      return undefined
    }
    const next = { ...entry, until: now + ticketMs }
    if (next.until - entry.until >= renewMs) await this.keep(hash, next)
    else this.held.set(hash, entry)
    return hash
  }

  private async read(): Promise<Entries> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
    return row ? (JSON.parse(row.value) as Entries) : {}
  }

  private async keep(hash: string, entry: Entry): Promise<void> {
    this.held.set(hash, entry)
    await this.db.tx(async () => {
      const now = this.now()
      const live = Object.entries(await this.read()).filter(([, one]) => one.until > now)
      await this.db.run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify({ ...Object.fromEntries(live), [hash]: entry }),
      )
    })
  }
}
