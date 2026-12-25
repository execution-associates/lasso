// Pushes that do not arrive are told in the person's Inbox, for a bot, Duet,
// a Claude project or a job: one alert while some have waited too long, taken back once they are
// through, and one when some failed for good, which is the person's to settle.
// An agent's are not: its line waits for it to be idle, and ends with it.
import type { PushTarget } from "./model.ts"
import { type PushStore, whoOfTarget } from "./store.ts"

/** How long a target may keep a push waiting before it is told. */
export const patienceMs = 30 * 60_000
/** What fails again after it was told is told again no sooner than this. */
const againMs = 60 * 60_000

export interface Telling {
  /** Files an alert; one still open under the same key is that one. */
  readonly raise: (ask: { question: string; why: string; dedupe_key: string }) => Promise<unknown>
  /** The open alerts whose keys begin so. */
  readonly open: (prefix: string) => Promise<ReadonlyArray<{ id: string; key: string }>>
  readonly withdraw: (id: string) => Promise<unknown>
}

interface Trouble {
  /** Tells targets apart, as two projects of one name are. */
  readonly key: string
  readonly who: string
  readonly n: number
  readonly error: string | null
  readonly names: ReadonlyArray<string>
}

const waitingKey = "push-waiting:"
const failedKey = "push-failed:"
const spoken = (who: string) =>
  who
    .replace(/^bot:/, "")
    .replace(/^duet:Claude$/, "Duet")
    .replace(/^duet:/, "Duet ")
    .replace(/^project:/, "the Claude project ")
    .replace(/^job:/, "the job ")

export class PushTrouble {
  /** The targets told of as keeping pushes waiting: one that was dismissed is not told again while it lasts. */
  private readonly waiting = new Set<string>()
  /** When each target's failures were last told. */
  private readonly failed = new Map<string, number>()
  private from: number

  constructor(
    private readonly store: PushStore,
    private readonly tell: Telling,
    private readonly now: () => number = Date.now,
  ) {
    // Another throne may have been stopping as the last ones failed.
    this.from = now() - 10 * 60_000
  }

  async check(): Promise<void> {
    const at = this.now()
    const stuck = await this.find("d.state='waiting' AND d.waiting_since<?", at - patienceMs)
    for (const { key, who, n, error, names } of stuck) {
      if (this.waiting.has(key)) continue
      await this.tell.raise({
        question: `${n} ${n === 1 ? "push has" : "pushes have"} waited over 30 minutes for ${spoken(who)}`,
        why: [
          `From ${names.join(", ")}.`,
          error,
          "They are kept, and go as soon as it can take them.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        dedupe_key: waitingKey + key,
      })
      this.waiting.add(key)
    }
    // From the Inbox itself, so one filed before a restart is taken back too.
    for (const { id, key } of await this.tell.open(waitingKey))
      if (!stuck.some((one) => waitingKey + one.key === key)) await this.tell.withdraw(id)
    for (const key of this.waiting)
      if (!stuck.some((one) => one.key === key)) this.waiting.delete(key)

    for (const { key, who, n, error, names } of await this.find(
      "d.state='failed' AND d.settled>=?",
      this.from,
    )) {
      if (at - (this.failed.get(key) ?? 0) < againMs) continue
      await this.tell.raise({
        question: `${n} ${n === 1 ? "push" : "pushes"} to ${spoken(who)} could not be delivered`,
        why: [
          `From ${names.join(", ")}.`,
          error,
          "Jobs › Webhooks lists what failed, each with Send again.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        dedupe_key: failedKey + key,
      })
      this.failed.set(key, at)
    }
    this.from = at
  }

  private async find(which: string, since: number): Promise<Trouble[]> {
    const rows = await this.store.db.all<{
      target: PushTarget
      n: number
      error: string | null
      names: string[]
    }>(
      `SELECT r.target, count(*)::int AS n,
         (array_agg(d.error ORDER BY d.id DESC) FILTER (WHERE d.error IS NOT NULL))[1] AS error,
         array_agg(DISTINCT s.name) AS names
       FROM push_deliveries d JOIN push_routes r ON r.id=d.route JOIN push_sources s ON s.id=r.source
       WHERE r.enabled=1 AND r.mode='live' AND r.target->>'kind' IN ('bot','duet','project','job') AND ${which}
       GROUP BY r.target`,
      since,
    )
    return rows.map(({ target, ...row }) => {
      const who = whoOfTarget(target)!
      return {
        key:
          target.kind === "project" || target.kind === "job" ? `${target.kind}:${target.id}` : who,
        who,
        ...row,
      }
    })
  }
}
