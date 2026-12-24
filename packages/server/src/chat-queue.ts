// Messages the person sends from an agent's chat while it works, held by throne
// until the agent takes them, so each can be read, edited or taken back until
// then (the chat's Queued rows).
//
// Two ways a message leaves the queue, whichever comes first:
//
// - The throne mod takes it at the agent's next step (`turn.step`), through
//   `POST /api/chat-queue/mine/take`, and enters it into the running turn
//   as the person's words: Claude Code's own mid-turn delivery, but editable
//   right up to that step.
// - Throne types it into the terminal once the agent is idle (`QueueDelivery`):
//   an agent with no mod, another harness, or a turn that ended first. A
//   turn that ended with background work still running (a subagent, a shell)
//   leaves herdr-core saying working, so a turn the transcript shows ended
//   (`Transcripts.turnEnded`), or the mod says is over (`POST /api/chat-queue/mine/turn`),
//   counts as idle too.
//
// Taking is atomic (a transaction, which the database runs alone), so a
// message goes out once. The queue lives in the database (`kv`, key
// `chat-queue`), so a restart keeps it; the queue of a terminal that is gone
// is dropped.
import type { Db } from "@throne/chat-server/pg"
import {
  isOmpAgent,
  onlyBackgroundShells,
  type QueuedMessage,
  type Terminal,
} from "@throne/protocol"

type Queues = Record<string, ReadonlyArray<QueuedMessage>>

const KEY = "chat-queue"

export class ChatQueue {
  /** The queues as last read or written here: what the fleet's snapshot, which cannot wait, shows. */
  private seen: Queues = {}

  constructor(
    private readonly db: Db,
    /** A terminal's queue changed: the fleet is sent again. */
    private readonly changed: () => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  async all(): Promise<Queues> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", KEY)
    let queues: Queues = {}
    if (row) {
      try {
        queues = JSON.parse(row.value) as Queues
      } catch {}
    }
    this.seen = queues
    return queues
  }

  /** The queues as this process last read or wrote them, without a query. */
  known(): Queues {
    return this.seen
  }

  async of(address: string): Promise<ReadonlyArray<QueuedMessage>> {
    return (await this.all())[address] ?? []
  }

  private async write(queues: Queues): Promise<void> {
    const kept = Object.fromEntries(Object.entries(queues).filter(([, list]) => list.length > 0))
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      KEY,
      JSON.stringify(kept),
    )
    this.seen = kept
  }

  /**
   * Read, change and write in one transaction, so two takers never both get a
   * message. The fleet hears of it once that has committed.
   */
  private async edit<T>(change: (queues: Record<string, Array<QueuedMessage>>) => T): Promise<T> {
    const result = await this.db.tx(async () => {
      const queues = Object.fromEntries(
        Object.entries(await this.all()).map(([key, list]) => [key, [...list]]),
      )
      const answer = change(queues)
      await this.write(queues)
      return answer
    })
    this.changed()
    return result
  }

  add(address: string, text: string): Promise<QueuedMessage> {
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
  remove(address: string, id: string): Promise<QueuedMessage | undefined> {
    return this.edit((queues) => {
      const list = queues[address] ?? []
      const at = list.findIndex((one) => one.id === id)
      if (at === -1) return undefined
      return list.splice(at, 1)[0]
    })
  }

  /** Every message of a terminal, in the order sent, and none left. */
  async take(address: string): Promise<ReadonlyArray<QueuedMessage>> {
    if ((await this.of(address)).length === 0) return []
    return this.edit((queues) => {
      const list = queues[address] ?? []
      delete queues[address]
      return list
    })
  }

  /** Puts messages back at the front, as they were: a send that failed. */
  async restore(address: string, messages: ReadonlyArray<QueuedMessage>): Promise<void> {
    if (messages.length === 0) return
    await this.edit((queues) => {
      queues[address] = [...messages, ...(queues[address] ?? [])]
    })
  }

  /** Drops the queues of terminals that are gone. */
  async prune(live: ReadonlySet<string>): Promise<void> {
    const queues = await this.all()
    if (Object.keys(queues).every((address) => live.has(address))) return
    await this.edit((all) => {
      for (const address of Object.keys(all)) if (!live.has(address)) delete all[address]
    })
  }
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
  private readonly probing = new Map<string, Promise<boolean>>()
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
    // A new foreground turn need not change the count while background work continues.
    this.probing.delete(address)
    if (over && turn !== undefined) this.over.set(address, turn)
    else this.over.delete(address)
  }

  /** Looks again at the fleet last seen: a turn can end with nothing in the fleet changing. */
  poke(): Promise<void> {
    return this.fleetChanged(this.last)
  }

  /** Reads a working terminal's transcript; a turn it shows ended counts as over. */
  private probe(terminal: Terminal): void {
    const { address, turn } = terminal
    if (this.probing.has(address)) return
    const probe = this.ended(terminal).catch(() => false)
    this.probing.set(address, probe)
    probe.then((ended) => {
      if (this.probing.get(address) !== probe) return
      this.probing.delete(address)
      if (!ended || this.over.has(address)) return
      const now = this.last.find((one) => one.address === address)
      if (now?.live && now.status?.state === "working" && now.turn === turn) {
        this.over.set(address, turn)
        void this.fleetChanged(this.last).catch((error: unknown) =>
          this.log(`chat queue: ${error instanceof Error ? error.message : String(error)}`),
        )
      }
    })
  }

  async fleetChanged(terminals: ReadonlyArray<Terminal>): Promise<void> {
    this.last = terminals
    const byAddress = new Map(terminals.map((one) => [one.address, one]))
    for (const [address, turn] of this.over) {
      const terminal = byAddress.get(address)
      if (!terminal?.live || terminal.status?.state !== "working" || terminal.turn !== turn)
        this.over.delete(address)
    }
    for (const address of Object.keys(await this.queue.all())) {
      const terminal = byAddress.get(address)
      if (!terminal?.live) continue
      const state = terminal.status?.state
      if (state === "blocked" || state === "starting") continue
      // Older clients and explicit queue requests can still leave omp messages here.
      if (
        state === "working" &&
        !isOmpAgent(terminal) &&
        !onlyBackgroundShells(terminal) &&
        !this.over.has(address)
      ) {
        this.probe(terminal)
        continue
      }
      if ((this.retryAt.get(address) ?? 0) > this.now()) continue
      const messages = await this.queue.take(address)
      if (messages.length === 0) continue
      // What it is sent starts a turn: the mark is spent.
      this.over.delete(address)
      this.send(address, queuedText(messages)).catch((error: unknown) => {
        this.log(
          `chat queue: ${address}: not sent, kept: ${error instanceof Error ? error.message : String(error)}`,
        )
        this.retryAt.set(address, this.now() + this.retryMs)
        return this.queue
          .restore(address, messages)
          .catch((lost: unknown) =>
            this.log(
              `chat queue: ${address}: could not put back ${messages.length} message(s): ${lost instanceof Error ? lost.message : String(lost)}`,
            ),
          )
      })
    }
  }
}
