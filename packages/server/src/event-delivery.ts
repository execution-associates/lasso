import { idleStates } from "@throne/protocol"
import type { Drafts } from "./drafts.ts"

export interface EventItem {
  /** Which store its number is of, when more than one is behind the provider: a batch is of one. */
  store?: string
  createdMs?: number | undefined
  seq: number
  key: string
  address: string | undefined
  line: string
  shortLine?: string
  mode: "now" | "idle"
  until?: number
}

export interface EventProvider {
  /** Include leased items so later lines cannot pass them. */
  items(): Promise<readonly EventItem[]>
  hold(seqs: readonly number[], ms: number): Promise<boolean>
  /** Recheck revocable wake pointers after editor I/O, including an Enter retry. */
  valid?(seqs: readonly number[]): Promise<boolean>
  release(seqs: readonly number[]): Promise<void>
  delivered(seqs: readonly number[]): Promise<unknown>
  holdForPull(address: string, seqs: readonly number[]): Promise<void>
  notice(key: string, address: string): Promise<{ line: string; through: number } | undefined>
  announced(key: string, address: string, through: number, by: number): Promise<void>
  requeue(seqs: readonly number[]): Promise<void>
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

export const eventBatchBytes = 6144
// A single event can be larger than a send. Leave the complete data for a read.
function fit(line: string, limit: number): string {
  if (Buffer.byteLength(line) <= limit) return line
  let bytes = 3
  let result = ""
  for (const char of line) {
    bytes += Buffer.byteLength(char)
    if (bytes > limit) break
    result += char
  }
  return result + "…"
}

const delivery = { delivery: true }
type Restore = {
  saved: string
  cursor: number
  createdMs: number | undefined
  submitted?: {
    text: string
    seqs: number[]
    key: string
    program: string
    deadline: number
    retried: boolean
  }
  requeue?: number[]
  fill?: string
  altered?: string
  due: number
  delay: number
}

// A fallback cannot verify an old draft. Leave it to the agent to pull these events.
const typingLimit = 10 * 60_000
// Allow the editor to consume Enter before trying one more time.
const enterWait = 10_000
const failed = 15_000
const blocked = 30_000

export class EventDelivery {
  private readonly now: () => number
  // These belong only to this process and terminal lifetime. Never serialize them.
  readonly #restores = new Map<string, Restore>()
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
    await Promise.race([this.restoreOnStop(), Bun.sleep(1800)])
  }
  private async restoreOnStop() {
    // Let a cleared prompt reach its restore before shutdown.
    await Promise.allSettled(this.pending)
    await Promise.allSettled(
      [...this.#restores].map(([address, owed]) => this.restore(address, owed)),
    )
  }

  poke(): void {
    this.schedule(0)
  }

  fleetChanged(): void {
    for (const owed of this.#restores.values()) owed.due = 0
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
    // An unavailable event store must not prevent an editor recovery.
    const items = await this.deps.provider.items().catch(() => {
      this.schedule(failed)
      return []
    })
    if (!this.active()) return
    const keys = new Set(items.map((item) => item.key))
    for (const key of this.retry.keys()) if (!keys.has(key)) this.retry.delete(key)
    const groups = new Map<string, EventItem[]>()
    for (const item of items) {
      const group = item.address ?? `missing:${item.key}`
      const chain = groups.get(group)
      if (chain) chain.push(item)
      else groups.set(group, [item])
    }
    for (const address of this.#restores.keys()) if (!groups.has(address)) groups.set(address, [])
    await Promise.all(
      [...groups].map(async ([key, group]) => {
        const task = this.chain(group, group.length ? group[0]!.address : key)
        this.pending.add(task)
        try {
          await task
        } finally {
          this.pending.delete(task)
        }
      }),
    )
  }

  private async chain(items: EventItem[], address: string | undefined): Promise<void> {
    // A resumed session can change address, and two queues can share one terminal.
    const locks = new Set(items.map((item) => `key:${item.key}`))
    if (address) locks.add(`terminal:${address}`)
    for (const lock of locks)
      if (this.busy.has(lock)) {
        this.again.add(lock)
        return
      }
    for (const lock of locks) this.busy.add(lock)
    try {
      const owed = address ? this.#restores.get(address) : undefined
      if (address && owed) {
        if (owed.due > this.now()) return this.schedule(owed.due - this.now())
        await this.restore(address, owed)
        if (owed.requeue) return
      }
      while (items.length && this.active()) {
        if (address && this.#restores.has(address)) return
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
        // Negative positions belong to MCP. Never attach page notices to a wake
        // or acknowledge items from the two stores in a single batch.
        const wake = first.seq < 0
        const notice = wake ? undefined : await this.deps.provider.notice(first.key, address)
        let text = notice?.line ?? ""
        for (const item of items) {
          if (
            batch.length === (notice ? 19 : 20) ||
            item.seq < 0 !== wake ||
            item.store !== first.store ||
            (!idle && item.mode === "idle") ||
            (item.until ?? 0) > this.now() ||
            (this.retry.get(item.key)?.at ?? 0) > this.now()
          )
            break
          const room = eventBatchBytes - Buffer.byteLength(text) - (text ? 1 : 0)
          let line = item.line
          if (!batch.length && Buffer.byteLength(line) > room)
            line = fit(item.shortLine ?? line, room)
          const next = text ? `${text}\n${line}` : line
          if (Buffer.byteLength(next) > eventBatchBytes) break
          text = next
          batch.push(item)
        }
        const defer = (ms: number, fleet: boolean) => {
          this.retry.set(first.key, { at: this.now() + ms, fleet })
          this.schedule(ms)
        }
        if (!batch.length || (!idle && terminal.state !== "working")) return defer(blocked, true)
        try {
          const pause = await this.push(address, batch, text, notice?.through)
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

  private async push(
    address: string,
    batch: EventItem[],
    text: string,
    noticeThrough?: number,
  ): Promise<number> {
    const { provider, drafts } = this.deps
    const quiet = this.quiet(address)
    if (quiet) return quiet
    const original = { ...this.deps.terminal(address) }
    if (batch.some((item) => item.createdMs !== undefined && item.createdMs !== original.createdMs))
      return failed
    const claimed = batch.map((item) => item.seq)
    let sent = false
    const first = batch[0]!
    const acknowledge = async () => {
      await provider.delivered(claimed)
      if (noticeThrough !== undefined)
        await provider.announced(first.key, address, noticeThrough, first.seq)
    }
    if (!(await provider.hold(claimed, 120_000))) return failed
    try {
      const draft = await drafts.read(address, delivery)
      if (draft.status === "conflict") return failed
      if (first.seq < 0 && (draft.text || this.deps.human(address).typing)) return failed
      if (draft.status === "unavailable") {
        if (!draft.noBridge || draft.text) return failed
        const { typing, lastKeyAt } = this.deps.human(address)
        if (typing) {
          if (lastKeyAt === null || this.now() - lastKeyAt < typingLimit) return failed
          await provider.holdForPull(address, claimed)
          return 0
        }
      }
      const saved = draft.status === "ok" && draft.text !== ""
      const ifIdle = saved || batch.some((one) => one.mode === "idle")
      const check = (editor = false) => {
        const current = this.deps.terminal(address)
        if (
          !this.active() ||
          (first.seq < 0 && this.deps.human(address).typing) ||
          !current?.live ||
          current.program !== original.program ||
          current.createdMs !== original.createdMs ||
          (current.owner !== undefined && batch.some((item) => item.key !== current.owner)) ||
          !["claude", "omp"].includes(current.program ?? "")
        )
          return failed
        if (
          !idleStates.has(current.state ?? "") &&
          (editor || ifIdle || current.state !== "working")
        )
          return blocked
        return this.quiet(address)
      }
      if (first.seq < 0 && provider.valid && !(await provider.valid(claimed))) return failed
      const pause = check()
      if (pause) return pause
      const state = this.deps.terminal(address)?.state
      if (draft.status === "unavailable" || state === "working") {
        // As with [throne inbox], herdr-core's hold is the only guard for keys
        // typed outside throne's viewer sockets when there is no editor bridge.
        await this.deps.send(
          address,
          text,
          (ifIdle || state === "working") && state ? { ifState: state } : {},
        )
        sent = true
        await acknowledge()
        return 0
      }
      const owed: Restore = {
        saved: draft.text,
        cursor: draft.cursor,
        createdMs: original.createdMs,
        due: 0,
        delay: 0,
      }
      if (saved) {
        const clear = await drafts
          .write(address, { expected: draft.text, text: "", cursor: 0 }, delivery)
          .catch(() => undefined)
        if (clear?.status === "conflict") return failed
        if (clear?.status !== "ok" || clear.text !== "") {
          // A lost reply does not tell us whether the editor applied the clear.
          await this.restore(address, owed)
          return failed
        }
      }
      try {
        const recheck = check(true)
        if (recheck) return recheck
        // A timed-out fill can still have reached the editor.
        owed.fill = text
        const filled = await drafts.write(
          address,
          { expected: "", text, cursor: text.length },
          delivery,
        )
        if (filled.status === "conflict") delete owed.fill
        if (filled.status !== "ok") return failed
        if (filled.text !== text) {
          if (filled.text && !filled.text.startsWith(text)) owed.altered = filled.text
          return failed
        }
        if (first.seq < 0 && provider.valid && !(await provider.valid(claimed))) return failed
        const beforeEnter = check(true)
        if (beforeEnter) return beforeEnter
        await this.deps.enter(address)
        sent = true
        delete owed.fill
        owed.submitted = {
          text,
          seqs: claimed,
          key: first.key,
          program: original.program!,
          deadline: this.now() + enterWait,
          retried: false,
        }
        await acknowledge()
      } finally {
        if (saved || owed.fill || owed.submitted) await this.restore(address, owed)
      }
      return owed.requeue ? failed : 0
    } finally {
      if (!sent) await provider.release(claimed)
    }
  }

  private async restore(address: string, owed: Restore): Promise<void> {
    const { drafts } = this.deps
    const finish = async () => {
      if (owed.requeue) {
        await this.deps.provider.requeue(owed.requeue)
        this.schedule(failed)
      }
      this.#restores.delete(address)
    }
    const sameTerminal = () => {
      const terminal = this.deps.terminal(address)
      return terminal?.live && terminal.createdMs === owed.createdMs
    }
    // On later passes retry once. A slow editor can take seconds for each poll.
    const attempts = owed.delay ? 1 : 5
    let waitingForEnter = false
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        if (attempt) await (this.deps.sleep ?? Bun.sleep)(100 * attempt)
        if (!sameTerminal()) {
          if (!this.stopped && this.deps.active?.() === false) break
          return await finish()
        }
        const current = await drafts.read(address, delivery)
        if (current.status !== "ok") continue
        const expected = current.text
        const submission = owed.submitted
        if (submission && expected.startsWith(submission.text)) {
          // Enter may still be in transit. Never put the draft in front of it.
          if (this.stopped && this.now() < submission.deadline - enterWait + 1000) {
            owed.requeue = submission.seqs
            return await finish()
          }
          if (!this.stopped && this.now() < submission.deadline) {
            waitingForEnter = true
            continue
          }
          const terminal = this.deps.terminal(address)
          if (
            !sameTerminal() ||
            !terminal ||
            terminal.program !== submission.program ||
            (terminal.owner !== undefined && terminal.owner !== submission.key) ||
            (!this.stopped && !this.active())
          )
            continue
          // A changed suffix belongs to the person. Never submit it for them.
          if (
            !this.stopped &&
            !submission.retried &&
            expected === submission.text &&
            (submission.seqs[0]! >= 0 ||
              !this.deps.provider.valid ||
              (await this.deps.provider.valid(submission.seqs))) &&
            sameTerminal() &&
            this.active() &&
            (submission.seqs[0]! >= 0 || !this.deps.human(address).typing) &&
            idleStates.has(terminal.state ?? "") &&
            !this.quiet(address)
          ) {
            submission.retried = true
            submission.deadline = this.now() + enterWait
            // Check promptly for consumption so the saved draft can go straight back.
            owed.delay = 100
            await this.deps.enter(address)
            continue
          }
          // Roll back an unconsumed fill before letting the queue send it again.
          owed.requeue = submission.seqs
          owed.fill = submission.text
          delete owed.submitted
        }
        let rest = expected
        if (owed.fill && expected.startsWith(owed.fill)) rest = expected.slice(owed.fill.length)
        else if (owed.altered && expected.startsWith(owed.altered))
          rest = expected.slice(owed.altered.length)
        else if (!owed.saved || expected.startsWith(owed.saved)) return await finish()
        const text = owed.saved + rest
        if (!sameTerminal()) {
          if (!this.stopped && this.deps.active?.() === false) break
          return await finish()
        }
        const reply = await drafts.write(
          address,
          { expected, text, cursor: rest ? text.length : owed.cursor },
          delivery,
        )
        if (reply.status === "ok" && reply.text === text) return await finish()
        if (reply.status === "conflict" && submission && owed.requeue) {
          // Enter may have landed just before our rollback. Re-read before
          // deciding whether the event is still there and needs requeueing.
          delete owed.requeue
          delete owed.fill
          owed.submitted = submission
        }
      } catch {
        // Bridge errors can include the prompt. Never log the exception.
      }
    }
    if (!owed.delay && !waitingForEnter && (!this.stopped || sameTerminal())) {
      const log = this.deps.log ?? console.error
      log(
        `ERROR: could not restore the unsent draft in ${address}. Delivery paused until recovery.`,
      )
    }
    owed.delay = Math.min(30_000, owed.delay ? owed.delay * 2 : 1000)
    const now = this.now()
    const deadline = owed.submitted?.deadline
    owed.due = deadline && deadline > now ? Math.min(deadline, now + owed.delay) : now + owed.delay
    this.#restores.set(address, owed)
    this.schedule(owed.due - now)
  }
}
