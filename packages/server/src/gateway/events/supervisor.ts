import type { Runtime, Subscription } from "./model.ts"
import { authorized } from "./policy.ts"
import { get, remove, retire, purge } from "./store.ts"

export type Consume = (rt: Runtime, sub: Subscription, signal: AbortSignal) => Promise<void>
interface Running {
  controller: AbortController
  generation: number
  done: Promise<void>
}

// One process owns the runner. The row lease bounds recovery after a hard exit;
// generation, not time or the lifetime of a fetch, fences a late completion.
export class Supervisor {
  private readonly running = new Map<string, Running>()
  private timer?: ReturnType<typeof setInterval>
  private pass: Promise<void> | undefined
  private nextPurge = 0
  private stopped = false
  constructor(
    private readonly rt: Runtime,
    private readonly consume: Consume,
  ) {}
  start() {
    const tick = () => {
      if (!this.rt.held()) for (const { controller } of this.running.values()) controller.abort()
      if (!this.pass)
        this.pass = this.tick()
          .catch(() => console.warn("MCP Events supervisor unavailable"))
          .finally(() => {
            this.pass = undefined
          })
    }
    this.timer = setInterval(tick, 1000).unref()
    tick()
  }
  abort(id: string) {
    this.running.get(id)?.controller.abort()
  }
  async stop() {
    this.stopped = true
    clearInterval(this.timer)
    for (const { controller } of this.running.values()) controller.abort()
    await this.pass
    await Promise.allSettled([...this.running.values()].map((v) => v.done))
  }
  async claim(id: string) {
    const { rt } = this
    if (this.stopped || !rt.held() || this.running.has(id)) return
    const now = Date.now()
    const row = await rt.db.get<Subscription>(
      `UPDATE mcp_event_subscriptions SET lease_until=?,generation=generation+1
      WHERE id=? AND (?::int=1 OR state='cleanup' OR target->>'kind'<>'agent')
        AND state IN ('active','starting','cleanup') AND lease_until<=? AND due<=? RETURNING *`,
      now + 15000,
      id,
      Number(rt.connected()),
      now,
      now,
    )
    if (!row || this.stopped || !rt.held()) return
    const controller = new AbortController()
    const done = this.run(row, controller.signal)
      .catch(() => console.warn("MCP Events subscription unavailable"))
      .finally(async () => {
        this.running.delete(id)
        await rt.db.run(
          "UPDATE mcp_event_subscriptions SET lease_until=0 WHERE id=? AND generation=?",
          id,
          row.generation,
        )
      })
      .catch(() => console.warn("MCP Events lease release failed"))
    this.running.set(id, { controller, done, generation: row.generation })
  }
  private async run(row: Subscription, signal: AbortSignal) {
    if (row.target.kind === "agent" && !this.rt.connected() && row.state !== "cleanup") return
    if (row.state !== "cleanup" && !(await authorized(this.rt, row)))
      return retire(this.rt, row, "blocked", "forbidden")
    signal.throwIfAborted()
    await this.consume(this.rt, row, signal)
  }
  private async tick() {
    const { rt } = this
    if (!rt.held()) return
    const now = Date.now()
    await Promise.all(
      [...this.running].map(async ([id, live]) => {
        try {
          const row = await get(rt, id)
          if (!row || row.generation !== live.generation || !rt.held() || this.stopped)
            live.controller.abort()
          else if (row.state !== "cleanup" && !(await authorized(rt, row))) {
            live.controller.abort()
            await retire(rt, row, "blocked", "forbidden")
          } else
            await rt.db.run(
              "UPDATE mcp_event_subscriptions SET lease_until=? WHERE id=? AND generation=?",
              now + 15000,
              id,
              row.generation,
            )
        } catch {
          // No fresh authorization (including a disconnected fleet): stop, but don't revoke.
          live.controller.abort()
        }
      }),
    )
    for (const row of await rt.db.all<Subscription>(
      `SELECT * FROM mcp_event_subscriptions WHERE expires<=? AND state<>'cleanup'`,
      now,
    ))
      await remove(rt, row)
    const due = await rt.db.all<{ id: string }>(
      `SELECT id FROM mcp_event_subscriptions WHERE state IN ('active','starting','cleanup')
        AND (?::int=1 OR state='cleanup' OR target->>'kind'<>'agent')
        AND due<=? AND lease_until<=? ORDER BY due LIMIT 100`,
      Number(rt.connected()),
      now,
      now,
    )
    await Promise.all(due.map(({ id }) => this.claim(id)))
    if (now >= this.nextPurge) {
      await purge(rt)
      this.nextPurge = now + 60000
    }
  }
}
