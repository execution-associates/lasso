// Messages the person sends from an agent's chat while it works, held by lasso
// until the agent takes them, so each can be read, edited or taken back until
// then (the chat's Queued rows).
//
// Two ways a message leaves the queue, whichever comes first:
//
// - The lasso mod takes it at the agent's next step (`turn.step`), through
//   `POST /api/chat-queue/mine/take`, and enters it into the running turn
//   as the person's words: Claude Code's own mid-turn delivery, but editable
//   right up to that step.
// - Lasso types it into the terminal once the agent is idle (`QueueDelivery`):
//   an agent with no mod, another harness, or a turn that ended first. A
//   turn that ended with background work still running (a subagent, a shell)
//   leaves herdr-core saying working, so a turn the transcript shows ended
//   (`turnEndedIn`), or the mod says is over (`POST /api/chat-queue/mine/turn`),
//   counts as idle too.
//
// Taking is atomic (one statement under SQLite's lock), so a message goes
// out once. The queue lives in `lasso.db` (`kv`, key `chat-queue`), so a
// restart keeps it; the queue of a terminal that is gone is dropped.
import type { Database } from "bun:sqlite"
import { onlyBackgroundShells, type QueuedMessage, type Terminal } from "@lasso/protocol"

type Queues = Record<string, ReadonlyArray<QueuedMessage>>

const KEY = "chat-queue"

export class ChatQueue {
  constructor(
    private readonly db: Database,
    /** A terminal's queue changed: the fleet is sent again. */
    private readonly changed: () => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  all(): Queues {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
      .get(KEY)
    if (!row) return {}
    try {
      return JSON.parse(row.value) as Queues
    } catch {
      return {}
    }
  }

  of(address: string): ReadonlyArray<QueuedMessage> {
    return this.all()[address] ?? []
  }

  private write(queues: Queues): void {
    const kept = Object.fromEntries(Object.entries(queues).filter(([, list]) => list.length > 0))
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES ($key, $value) ON CONFLICT (key) DO UPDATE SET value = $value",
      )
      .run({ key: KEY, value: JSON.stringify(kept) })
    this.changed()
  }

  /** Read, change and write in one transaction, so two takers never both get a message. */
  private edit<T>(change: (queues: Record<string, Array<QueuedMessage>>) => T): T {
    return this.db.transaction(() => {
      const queues = Object.fromEntries(
        Object.entries(this.all()).map(([key, list]) => [key, [...list]]),
      )
      const result = change(queues)
      this.write(queues)
      return result
    })()
  }

  add(address: string, text: string): QueuedMessage {
    const one: QueuedMessage = {
      id: `q_${this.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      text,
      at: this.now(),
    }
    return this.edit((queues) => {
      ;(queues[address] ??= []).push(one)
      return one
    })
  }

  /** Takes one message back, or undefined when it has already gone to the agent. */
  remove(address: string, id: string): QueuedMessage | undefined {
    return this.edit((queues) => {
      const list = queues[address] ?? []
      const at = list.findIndex((one) => one.id === id)
      if (at === -1) return undefined
      return list.splice(at, 1)[0]
    })
  }

  /** Every message of a terminal, in the order sent, and none left. */
  take(address: string): ReadonlyArray<QueuedMessage> {
    if (this.of(address).length === 0) return []
    return this.edit((queues) => {
      const list = queues[address] ?? []
      delete queues[address]
      return list
    })
  }

  /** Puts messages back at the front, as they were: a send that failed. */
  restore(address: string, messages: ReadonlyArray<QueuedMessage>): void {
    if (messages.length === 0) return
    this.edit((queues) => {
      queues[address] = [...messages, ...(queues[address] ?? [])]
    })
  }

  /** Drops the queues of terminals that are gone. */
  prune(live: ReadonlySet<string>): void {
    const queues = this.all()
    if (Object.keys(queues).every((address) => live.has(address))) return
    this.edit((all) => {
      for (const address of Object.keys(all)) if (!live.has(address)) delete all[address]
    })
  }
}

/**
 * Whether a Claude Code transcript's tail shows its main turn ended: its
 * last main-conversation record is the turn's `turn_duration`. Claude Code
 * writes one as every turn ends. A next turn shows first as its API request
 * or the queued input it dequeues, then its prompt. A subagent's records are
 * side chains, and the rest of what follows a turn (titles, modes, enqueued
 * notifications) starts nothing.
 */
export function turnEndedIn(text: string): boolean {
  let ended = false
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    let record: { type?: unknown; subtype?: unknown; isSidechain?: unknown; operation?: unknown }
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (record.isSidechain === true) continue
    if (record.type === "system" && record.subtype === "turn_duration") ended = true
    else if (
      record.type === "user" ||
      record.type === "assistant" ||
      record.type === "api-request" ||
      (record.type === "queue-operation" && record.operation === "dequeue")
    )
      ended = false
  }
  return ended
}

/** What the agent reads: the messages in order, as one message. */
export const queuedText = (messages: ReadonlyArray<QueuedMessage>): string =>
  messages.map((one) => one.text).join("\n\n")

/**
 * Types each idle terminal's queue into it, as one message. Idle is
 * herdr-core's word: neither working nor blocked on a dialog nor starting.
 * A turn that has ended with only background work left counts as idle:
 * herdr-core keeps saying working, but no turn will come to take the
 * message. herdr-core says so for backgrounded shells ("1 shell still
 * running"); for a subagent it says nothing, so the session's transcript
 * (`ended`) and the mod (`turnOver`) say when the main turn is over. Either
 * only decides delivery and is never shown as status. The mark holds while
 * herdr-core's turn count stays where it was and the terminal stays working,
 * so a stale one cannot type into a later turn.
 * A send that fails puts the messages back, and that terminal is not tried
 * again for a few seconds.
 */
export class QueueDelivery {
  private readonly retryAt = new Map<string, number>()
  /** Terminals whose mod said its turn is over, with herdr-core's turn count then. */
  private readonly over = new Map<string, number>()
  /** Terminals whose transcript is being read now. */
  private readonly probing = new Set<string>()
  private last: ReadonlyArray<Terminal> = []
  /** Whether a working terminal's main turn has ended, by its transcript. */
  ended: (terminal: Terminal) => Promise<boolean> = async () => false

  constructor(
    private readonly queue: ChatQueue,
    private readonly send: (address: string, text: string) => Promise<unknown>,
    private readonly log: (line: string) => void = () => undefined,
    private readonly now: () => number = Date.now,
    private readonly retryMs = 5000,
  ) {}

  /** The mod's word: its main turn is over (`turn` is herdr-core's count then), or a new one began. */
  turnOver(address: string, over: boolean, turn: number | undefined): void {
    if (over && turn !== undefined) this.over.set(address, turn)
    else this.over.delete(address)
  }

  /** Looks again at the fleet last seen: a turn can end with nothing in the fleet changing. */
  poke(): void {
    this.fleetChanged(this.last)
  }

  /** Reads a working terminal's transcript; a turn it shows ended counts as over. */
  private probe(terminal: Terminal): void {
    const { address, turn } = terminal
    if (this.probing.has(address)) return
    this.probing.add(address)
    this.ended(terminal)
      .catch(() => false)
      .then((ended) => {
        this.probing.delete(address)
        if (!ended || this.over.has(address)) return
        const now = this.last.find((one) => one.address === address)
        if (now?.live && now.status?.state === "working" && now.turn === turn) {
          this.over.set(address, turn)
          this.fleetChanged(this.last)
        }
      })
  }

  fleetChanged(terminals: ReadonlyArray<Terminal>): void {
    this.last = terminals
    const byAddress = new Map(terminals.map((one) => [one.address, one]))
    for (const [address, turn] of this.over) {
      const terminal = byAddress.get(address)
      if (!terminal?.live || terminal.status?.state !== "working" || terminal.turn !== turn)
        this.over.delete(address)
    }
    for (const address of Object.keys(this.queue.all())) {
      const terminal = byAddress.get(address)
      if (!terminal?.live) continue
      const state = terminal.status?.state
      if (state === "blocked" || state === "starting") continue
      if (state === "working" && !onlyBackgroundShells(terminal) && !this.over.has(address)) {
        this.probe(terminal)
        continue
      }
      if ((this.retryAt.get(address) ?? 0) > this.now()) continue
      const messages = this.queue.take(address)
      if (messages.length === 0) continue
      // What it is sent starts a turn: the mark is spent.
      this.over.delete(address)
      this.send(address, queuedText(messages)).catch((error: unknown) => {
        this.log(
          `chat queue: ${address}: not sent, kept: ${error instanceof Error ? error.message : String(error)}`,
        )
        this.retryAt.set(address, this.now() + this.retryMs)
        this.queue.restore(address, messages)
      })
    }
  }
}
