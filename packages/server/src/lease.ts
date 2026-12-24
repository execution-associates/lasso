// Which of several throne processes on one database runs the work that must
// happen once: the bot supervisor, the admin's agent notifications, the trust
// dialog's answer (chat's loops hold their own lock, chat_locks). A dev server
// beside production (`mise run dev -- --server`) shares the database and
// herdr-core; without this both would start the same bot or press the same
// key. A lease in the database, renewed every tick, which another process may
// take only once it has lapsed, so a process that dies without a word hands
// over within the lease's length.
import { randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"

export class Lease {
  /** Names this process in the lease. */
  readonly holder = randomBytes(9).toString("base64url")
  private heldUntil = 0

  constructor(
    private readonly db: Db,
    private readonly name: string,
    private readonly ttlMs: number,
    /** False: this process never takes it (THRONE_RUNNER=0, a dev server). */
    private readonly eligible = true,
    private readonly now: () => number = Date.now,
  ) {}

  /** Takes or renews the lease; whether this process holds it now. */
  async hold(): Promise<boolean> {
    if (!this.eligible) return false
    const now = this.now()
    const taken = await this.db.run(
      `INSERT INTO leases (name, holder, expires_at) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
       WHERE leases.holder = excluded.holder OR leases.expires_at <= ?`,
      this.name,
      this.holder,
      now + this.ttlMs,
      now,
    )
    this.heldUntil = taken.changes > 0 ? now + this.ttlMs : 0
    return taken.changes > 0
  }

  /** Whether the last hold() won and has not lapsed since: no write, for hot paths. */
  held(): boolean {
    return this.now() < this.heldUntil
  }

  /** Lets it go at once, so a restart's successor need not wait for it to lapse. */
  async release(): Promise<void> {
    this.heldUntil = 0
    await this.db.run("DELETE FROM leases WHERE name = ? AND holder = ?", this.name, this.holder)
  }
}
