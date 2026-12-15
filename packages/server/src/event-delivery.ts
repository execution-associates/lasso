import { idleStates } from "@lasso/protocol"
import type { Drafts } from "./drafts.ts"

export interface EventItem {
  seq: number
  key: string
  address: string | undefined
  line: string
  mode: "now" | "idle"
  until?: number
}

export interface EventProvider {
  /** Include leased items so later lines cannot pass them. */
  items(): Promise<readonly EventItem[]>
  hold(seq: number, ms: number): Promise<boolean>
  release(seq: number): Promise<void>
  delivered(seq: number): Promise<unknown>
}

export interface EventDeliveryDeps {
  provider: EventProvider
  enter: (address: string) => Promise<unknown>
  /** `ifState`: type only while the program still reports this state (herdr-core's `if`). */
  send: (address: string, text: string, opts?: { ifState?: string }) => Promise<unknown>
  terminal: (address: string) =>
    | {
        program: string | null
        state: string | undefined
        live: boolean
        owner?: string | undefined
        createdMs?: number
      }
    | undefined
  drafts: Pick<Drafts, "read" | "write">
  human: (address: string) => { lastKeyAt: number | null; typing: boolean }
  quietMs?: number
  active?: () => boolean
  now?: () => number
  sleep?: (ms: number) => Promise<unknown>
  log?: (line: string) => void
}

const maxBytes = 6144
// A single event can be larger than a send. Leave the complete data for a read.
function fit(line: string): string {
  if (Buffer.byteLength(line) <= maxBytes) return line
  let bytes = 3
  let result = ""
  for (const char of line) {
    bytes += Buffer.byteLength(char)
    if (bytes > maxBytes) break
    result += char
  }
  return result + "…"
}

const failed = 15_000
const blocked = 30_000

export class EventDelivery {
  private readonly now: () => number
  private readonly busy = new Set<string>()
  private readonly again = new Set<string>()
  private readonly retry = new Map<string, { at: number; gone?: number; fleet: boolean }>()
  private timer?: ReturnType<typeof setTimeout>
  private due = Infinity
  private stopped = false

  constructor(private readonly deps: EventDeliveryDeps) {
    this.now = deps.now ?? Date.now
  }

  private readonly pending = new Set<Promise<void>>()

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.timer)
    // Let a cleared prompt reach its restore before shutdown.
    await Promise.allSettled(this.pending)
  }

  poke(): void {
    this.schedule(0)
  }

  fleetChanged(): void {
    for (const [key, wait] of this.retry) if (wait.fleet) this.retry.delete(key)
    this.poke()
  }

  private schedule(ms: number): void {
    const due = this.now() + ms
    if (this.stopped || due >= this.due) return
    clearTimeout(this.timer)
    this.due = due
    this.timer = setTimeout(() => {
      this.due = Infinity
      void this.pass().catch(() => this.schedule(failed))
    }, ms)
  }

  private active(): boolean {
    return !this.stopped && this.deps.active?.() !== false
  }

  async pass(): Promise<void> {
    if (!this.active()) return
    const items = await this.deps.provider.items()
    const keys = new Set(items.map((item) => item.key))
    for (const key of this.retry.keys()) if (!keys.has(key)) this.retry.delete(key)
    const groups = new Map<string, EventItem[]>()
    for (const item of items) {
      const group = item.address ?? `missing:${item.key}`
      const chain = groups.get(group)
      if (chain) chain.push(item)
      else groups.set(group, [item])
    }
    await Promise.all(
      [...groups.values()].map(async (group) => {
        const task = this.chain(group)
        this.pending.add(task)
        try {
          await task
        } finally {
          this.pending.delete(task)
        }
      }),
    )
  }

  private async chain(items: EventItem[]): Promise<void> {
    // A resumed session can change address, and two queues can share one terminal.
    const locks = new Set(items.map((item) => `key:${item.key}`))
    const address = items[0]!.address
    if (address) locks.add(`terminal:${address}`)
    for (const lock of locks)
      if (this.busy.has(lock)) {
        this.again.add(lock)
        return
      }
    for (const lock of locks) this.busy.add(lock)
    try {
      while (items.length && this.active()) {
        const first = items[0]!
        const wait = this.retry.get(first.key)
        const delay = Math.max(wait?.at ?? 0, first.until ?? 0) - this.now()
        if (delay > 0) return this.schedule(delay)
        const terminal = address ? this.deps.terminal(address) : undefined
        if (!address || !terminal?.live || !["claude", "omp"].includes(terminal.program ?? "")) {
          const gone = Math.min(600_000, (wait?.gone ?? 10_000) * 2)
          this.retry.set(first.key, { at: this.now() + gone, gone, fleet: true })
          return this.schedule(gone)
        }
        this.retry.delete(first.key)
        // Between turns a program reports idle, or done once it has finished one.
        const idle = idleStates.has(terminal.state ?? "")
        const batch: EventItem[] = []
        let text = ""
        for (const item of items) {
          if (
            batch.length === 20 ||
            (!idle && item.mode === "idle") ||
            (item.until ?? 0) > this.now() ||
            (this.retry.get(item.key)?.at ?? 0) > this.now()
          )
            break
          const next = text ? `${text}\n${item.line}` : fit(item.line)
          if (Buffer.byteLength(next) > maxBytes) break
          text = next
          batch.push(item)
        }
        const defer = (ms: number, fleet: boolean) => {
          this.retry.set(first.key, { at: this.now() + ms, fleet })
          this.schedule(ms)
        }
        if (!batch.length || (!idle && terminal.state !== "working")) return defer(blocked, true)
        try {
          const pause = await this.push(address, batch, text)
          if (pause) return defer(pause, pause === blocked)
        } catch (error) {
          const dialog = (error as { kind?: string })?.kind === "blocked"
          return defer(dialog ? blocked : failed, dialog)
        }
        items.splice(0, batch.length)
      }
    } finally {
      for (const lock of locks) {
        this.busy.delete(lock)
        if (this.again.delete(lock)) this.poke()
      }
    }
  }

  private quiet(address: string): number {
    const { lastKeyAt } = this.deps.human(address)
    return lastKeyAt === null
      ? 0
      : Math.max(0, lastKeyAt + (this.deps.quietMs ?? 20_000) - this.now())
  }

  private async push(address: string, batch: EventItem[], text: string): Promise<number> {
    const { provider, drafts } = this.deps
    const quiet = this.quiet(address)
    if (quiet) return quiet
    const original = { ...this.deps.terminal(address) }
    const claimed: number[] = []
    let sent = false
    try {
      for (const item of batch) {
        if (!(await provider.hold(item.seq, 120_000))) return failed
        claimed.push(item.seq)
      }
      const draft = await drafts.read(address)
      if (draft.status === "conflict") return failed
      if (draft.status === "unavailable" && (draft.text || this.deps.human(address).typing))
        return failed
      const saved = draft.status === "ok" && draft.text !== ""
      const ifIdle = saved || batch.some((one) => one.mode === "idle")
      const check = () => {
        const current = this.deps.terminal(address)
        if (
          !this.active() ||
          !current?.live ||
          current.program !== original?.program ||
          current.createdMs !== original?.createdMs ||
          (current.owner !== undefined && batch.some((item) => item.key !== current.owner)) ||
          !["claude", "omp"].includes(current.program ?? "")
        )
          return failed
        if (!idleStates.has(current.state ?? "") && (ifIdle || current.state !== "working"))
          return blocked
        return this.quiet(address)
      }
      const pause = check()
      if (pause) return pause
      if (saved) {
        const clear = await drafts
          .write(address, { expected: draft.text, text: "", cursor: 0 })
          .catch(() => undefined)
        if (clear?.status === "conflict") return failed
        if (clear?.status !== "ok" || clear.text !== "") {
          // A lost reply does not tell us whether the editor applied the clear.
          await this.restore(address, draft.text, draft.cursor, true)
          return failed
        }
      }
      try {
        const recheck = check()
        if (recheck) return recheck
        if (draft.status === "unavailable") {
          const state = this.deps.terminal(address)?.state
          await this.deps.send(address, text, ifIdle && state ? { ifState: state } : {})
        } else {
          // An editor clear leaves herdr-core's draft counter set. Fill the whole
          // batch in the editor and submit just one key, as Chat does.
          let cleanup = true
          try {
            const filled = await drafts.write(address, { expected: "", text, cursor: text.length })
            if (filled.status === "conflict") cleanup = false
            if (filled.status !== "ok" || filled.text !== text) return failed
            const beforeEnter = check()
            if (beforeEnter) return beforeEnter
            await this.deps.enter(address)
            cleanup = false
          } finally {
            // Remove only our exact fill on a failed or cancelled submission.
            if (cleanup) await drafts.write(address, { expected: text, text: "", cursor: 0 })
          }
        }
        sent = true
        await Promise.all(claimed.map((seq) => provider.delivered(seq)))
      } finally {
        if (saved)
          await this.restore(address, draft.text, draft.cursor, false, sent ? text : undefined)
      }
      return 0
    } finally {
      if (!sent) await Promise.all(claimed.map((seq) => provider.release(seq)))
    }
  }

  private async restore(
    address: string,
    saved: string,
    cursor: number,
    checkFirst = false,
    submitted?: string,
  ): Promise<void> {
    const { drafts } = this.deps
    let expected = ""
    let uncertain = checkFirst ? saved : undefined
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        if (attempt || checkFirst) {
          await (this.deps.sleep ?? Bun.sleep)(100 * attempt)
          const current = await drafts.read(address)
          if (current.status !== "ok") continue
          // terminal.keys can return before the editor consumes Enter.
          if (submitted && current.text === submitted) continue
          expected = current.text
          // The editor may have applied a write whose reply timed out.
          if (uncertain && expected.startsWith(uncertain)) return
        }
        const text = saved + expected
        uncertain = text
        const reply = await drafts.write(address, {
          expected,
          text,
          cursor: expected ? text.length : cursor,
        })
        if (reply.status === "ok" && reply.text === text) return
        if (reply.status === "conflict") uncertain = undefined
      } catch {
        // Errors from the bridge may contain the prompt. Never log them.
      }
    }
    const log = this.deps.log ?? console.error
    log(`ERROR: could not restore the unsent draft in ${address} after five attempts`)
  }
}
