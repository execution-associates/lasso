// Pushes that do not arrive are told in the person's Inbox: one question for a
// target, once for as long as it lasts, taken back when what waited is through.
// An agent's are not: its line waits for it to be idle, and ends with it.
import type { PushStore } from "./store.ts"
import { whoOfTarget } from "./store.ts"
import type { PushTarget } from "./model.ts"

/** How long a target may keep a push waiting before it is told. */
export const patienceMs = 30 * 60_000

interface Trouble {
  readonly who: string
  readonly waiting: number
  readonly since: number | null
  readonly failed: number
  readonly error: string | null
  readonly names: ReadonlyArray<string>
}

export interface Telling {
  readonly raise: (ask: { question: string; why: string; dedupe_key: string }) => Promise<string>
  readonly withdraw: (id: string) => Promise<unknown>
}

export class PushTrouble {
  /** What was told and has not cleared: its ask, and whether something failed for good. */
  private readonly told = new Map<string, { ask: string; failed: boolean }>()
  private from: number

  constructor(
    private readonly store: PushStore,
    private readonly tell: Telling,
    private readonly now: () => number = Date.now,
  ) {
    // Another lasso may have been stopping as the last ones failed.
    this.from = now() - 10 * 60_000
  }

  async check(): Promise<void> {
    const at = this.now()
    const found = await this.find(this.from, at - patienceMs)
    for (const one of found) {
      const had = this.told.get(one.who)
      if (had) {
        if (one.failed === 0 || had.failed) continue
        // It waited, and now is given up: another thing to tell.
        await this.tell.withdraw(had.ask)
      }
      const target = one.who
        .replace(/^bot:/, "")
        .replace(/^duet:Claude$/, "Duet")
        .replace(/^duet:/, "Duet ")
      const ask = await this.tell.raise({
        question:
          one.failed > 0
            ? `${one.failed} ${one.failed === 1 ? "push" : "pushes"} to ${target} could not be delivered`
            : `${one.waiting} ${one.waiting === 1 ? "push has" : "pushes have"} waited over 30 minutes for ${target}`,
        why: [
          `From ${one.names.join(", ")}.`,
          one.error,
          one.failed > 0
            ? "Jobs › Webhooks lists them, each with Send again."
            : "They are kept, and go as soon as it can take them.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        dedupe_key: `push-trouble:${one.who}`,
      })
      this.told.set(one.who, { ask, failed: one.failed > 0 })
    }
    for (const [who, { ask, failed }] of this.told) {
      if (found.some((one) => one.who === who)) continue
      this.told.delete(who)
      // What failed for good is still the person's to send again.
      if (!failed) await this.tell.withdraw(ask)
    }
    this.from = at
  }

  private async find(failedFrom: number, waitingUntil: number): Promise<Trouble[]> {
    const rows = await this.store.db.all<{
      target: PushTarget
      waiting: number
      since: number | null
      failed: number
      error: string | null
      names: string[]
    }>(
      `SELECT r.target,
         count(*) FILTER (WHERE d.state='waiting')::int AS waiting,
         min(d.waiting_since) FILTER (WHERE d.state='waiting') AS since,
         count(*) FILTER (WHERE d.state='failed')::int AS failed,
         (array_agg(d.error ORDER BY d.id DESC) FILTER (WHERE d.error IS NOT NULL))[1] AS error,
         array_agg(DISTINCT s.name) AS names
       FROM push_deliveries d JOIN push_routes r ON r.id=d.route JOIN push_sources s ON s.id=r.source
       WHERE r.enabled=1 AND r.mode='live' AND r.target->>'kind' IN ('bot','duet')
         AND ((d.state='waiting' AND d.waiting_since<?) OR (d.state='failed' AND d.settled>=?))
       GROUP BY r.target`,
      waitingUntil,
      failedFrom,
    )
    return rows.map(({ target, ...row }) => ({ who: whoOfTarget(target)!, ...row }))
  }
}
