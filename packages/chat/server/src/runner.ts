import { randomBytes } from "node:crypto"
import type { Notifier } from "./push.ts"
import type { Store } from "./store.ts"

const LOCK = "runner"
const DAY = 24 * 60 * 60 * 1000

/**
 * The loops: job schedules, ask deadlines, the telling of dropped asks, held
 * pushes, bots that went away, the sweep of unused uploads and the pruning of
 * old finished records. Several Chat processes may share
 * one database; only the one holding the `runner` lock in it runs a pass, so a
 * schedule fires once.
 */
export class Runner {
  /** Names this process in the lock. */
  readonly holder = randomBytes(9).toString("base64url")
  private timer: ReturnType<typeof setInterval> | undefined
  private busy = false

  constructor(
    private readonly store: Store,
    private readonly notifier: Notifier,
    private readonly tickMs: number,
    /** Finished things older than this are deleted, about once an hour. 0 keeps everything. */
    private readonly retentionMs = 30 * DAY,
  ) {}

  private prunedAt = Number.NEGATIVE_INFINITY

  /** One pass, if this process holds the lock. Returns whether it did. */
  async tick(): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try {
      // The lease outlives a few missed ticks, then another process may take over.
      if (!(await this.store.acquireLock(LOCK, this.holder, Math.max(this.tickMs * 6, 30_000)))) {
        return false
      }
      await this.store.expireAsks()
      await this.store.tellDroppedAsks()
      await this.store.jobs.fireDue()
      await this.store.jobs.dropStale()
      await this.store.jobs.sweepRuns()
      await this.store.files.sweep()
      await this.store.sweepPresence()
      if (this.retentionMs > 0 && this.store.clock() - this.prunedAt >= 60 * 60_000) {
        this.prunedAt = this.store.clock()
        await this.store.prune(this.retentionMs)
      }
      await this.notifier.flush()
      return true
    } finally {
      this.busy = false
    }
  }

  start(): void {
    if (this.timer || this.tickMs <= 0) return
    this.timer = setInterval(() => {
      // A failed pass is tried again at the next tick; nothing of it is logged.
      void this.tick().catch(() => {})
    }, this.tickMs)
    void this.tick().catch(() => {})
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    try {
      await this.store.releaseLock(LOCK, this.holder)
    } catch {}
  }
}
