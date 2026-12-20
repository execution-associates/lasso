// What starts runs on its own: schedules, lasso's events, webhooks and retries.
//
// The clock runs in the lasso that holds the runner lease, once a second.
// A schedule fires when its time comes, once however many lassos look
// (`advance` moves it for one of them); one that comes more than ten minutes
// late (lasso was down) is moved on without firing, as chat jobs are, except
// a one-off, which fires up to an hour late. An event (an agent going idle, a
// run ending, a bot's message) is kept in `job_events` until the clock has
// matched it against the event triggers and started their runs, so none is
// lost to a restart. A run's own job never fires on that run's end. A
// failed run its job's settings.retries runs again is kept due in its row
// (retry_at), and started here when its time comes, so a restart loses none.
import type { EventConfig } from "./spec.ts"
import type { JobRunner } from "./runner.ts"
import { JobError, type JobStore, type Trigger } from "./store.ts"

const cronGraceMs = 10 * 60_000
const onceGraceMs = 60 * 60_000

export class JobClock {
  private ticking = false
  private lastPrune = 0
  private lastExpire = 0

  constructor(
    private readonly store: JobStore,
    private readonly runner: JobRunner,
    private readonly log: (line: string) => void = console.log,
    private readonly now: () => number = Date.now,
  ) {}

  /** One look: due schedules, then events. Never rejects; a second call while one runs is skipped. */
  async tick(): Promise<void> {
    if (this.ticking || !this.runner.control) return
    this.ticking = true
    try {
      await this.schedules()
      await this.events()
      await this.runner.retryDue(this.now())
      if (this.now() - this.lastExpire > 5000) {
        this.lastExpire = this.now()
        await this.runner.expire(this.now())
      }
      if (this.now() - this.lastPrune > 3600_000) {
        this.lastPrune = this.now()
        await this.store.prune(30)
      }
    } catch (error) {
      this.log(`jobs: the clock stumbled: ${error instanceof Error ? error.message : error}`)
    } finally {
      this.ticking = false
    }
  }

  private async schedules() {
    const now = this.now()
    for (const trigger of await this.store.due(now)) {
      const due = trigger.next_fire as number
      if (!(await this.store.advance(trigger, due))) continue
      const once = "once_at" in trigger.config
      if (now - due > (once ? onceGraceMs : cronGraceMs)) {
        this.log(`jobs: ${trigger.id} missed its firing at ${new Date(due).toISOString()}`)
        continue
      }
      await this.fire(trigger, { due: new Date(due).toISOString() }, `run_${trigger.id}_${due}`)
    }
  }

  private async events() {
    for (const event of await this.store.pendingEvents()) {
      // Marked handled only once its runs have started: a crash in between
      // fires it again, and the run ids below make that the same runs.
      for (const trigger of await this.store.eventTriggers(event.event)) {
        // A job's own run ending never starts it again, or it would run forever.
        if (event.event === "run_ended" && event.fields.job_id === trigger.job_id) continue
        const match = (trigger.config as EventConfig).match ?? {}
        if (Object.entries(match).every(([key, value]) => event.fields[key] === value)) {
          await this.fire(
            trigger,
            { event: event.event, ...event.fields, at: new Date(event.at).toISOString() },
            `run_${trigger.id}_e${event.seq}`,
          )
        }
      }
      await this.store.takeEvent(event.seq)
    }
  }

  /** Starts the trigger's job; a refusal (turned off, one at a time) is only logged. */
  private async fire(trigger: Trigger, input: unknown, id: string) {
    try {
      await this.runner.startRun(trigger.job_id, {
        trigger_kind: trigger.kind,
        trigger_id: trigger.id,
        input,
        id,
      })
      await this.store.fired(trigger.id, this.now())
    } catch (error) {
      this.log(
        `jobs: ${trigger.id} did not start a run: ${error instanceof Error ? error.message : error}`,
      )
    }
  }
}

/**
 * `POST /hooks/jobs/<trigger>` with `authorization: Bearer <key>`: starts the
 * job with the request's body (JSON, else its text) as the run's input, and
 * answers the run's id. Up to 1 MB.
 */
export async function serveJobHook(
  request: Request,
  triggerId: string,
  deps: { readonly store: JobStore; readonly runner: JobRunner },
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 })
  const header = request.headers.get("authorization") ?? ""
  const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : ""
  const trigger = key === "" ? undefined : await deps.store.webhook(triggerId, key)
  if (!trigger) return Response.json({ error: "no such webhook" }, { status: 404 })
  const text = await request.text()
  if (text.length > 1 << 20) return Response.json({ error: "at most 1 MB" }, { status: 413 })
  let input: unknown = text
  try {
    input = text === "" ? null : JSON.parse(text)
  } catch {}
  try {
    const run = await deps.runner.startRun(trigger.job_id, {
      trigger_kind: "webhook",
      trigger_id: trigger.id,
      input,
    })
    await deps.store.fired(trigger.id, Date.now())
    return Response.json({ run: run.id, n: run.n }, { status: 202 })
  } catch (error) {
    if (error instanceof JobError) {
      return Response.json({ error: error.message }, { status: error.status })
    }
    throw error
  }
}
