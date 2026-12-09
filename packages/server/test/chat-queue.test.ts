import type { Terminal } from "@lasso/protocol"
import { expect, test } from "bun:test"
import { ChatQueue, QueueDelivery, queuedText, turnEndedIn } from "../src/chat-queue.ts"
import { openStore } from "../src/store.ts"

const terminal = (
  address: string,
  state: string | null,
  live = true,
  msg: string | null = null,
): Terminal => ({
  address,
  name: null,
  title: address,
  cwd: null,
  program: "claude",
  live,
  status: state === null ? null : { state, kind: null, msg },
  statusMs: null,
  turn: 0,
  labels: {},
  cols: 80,
  rows: 24,
  createdMs: 0,
})

test("a queue holds messages in order until taken, and each is taken once", () => {
  let changes = 0
  const queue = new ChatQueue(openStore(":memory:"), () => changes++)
  queue.add("t1", "first")
  queue.add("t1", "second")
  queue.add("t2", "other")
  expect(queue.of("t1").map((one) => one.text)).toEqual(["first", "second"])
  expect(queuedText(queue.take("t1"))).toBe("first\n\nsecond")
  expect(queue.take("t1")).toEqual([])
  expect(queue.of("t2").map((one) => one.text)).toEqual(["other"])
  expect(changes).toBe(4)
})

test("a message taken back is gone; one the agent already took cannot be", () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const one = queue.add("t1", "edit me")
  const two = queue.add("t1", "keep me")
  expect(queue.remove("t1", one.id)?.text).toBe("edit me")
  expect(queue.of("t1").map((m) => m.text)).toEqual(["keep me"])
  queue.take("t1")
  expect(queue.remove("t1", two.id)).toBeUndefined()
})

test("the queue survives a reopen of the same database, and gone terminals' queues are pruned", () => {
  const db = openStore(":memory:")
  new ChatQueue(db).add("t1", "still here")
  new ChatQueue(db).add("t9", "gone")
  const reopened = new ChatQueue(db)
  expect(reopened.of("t1").map((m) => m.text)).toEqual(["still here"])
  reopened.prune(new Set(["t1"]))
  expect(Object.keys(reopened.all())).toEqual(["t1"])
})

test("lasso types an idle terminal's queue in as one message, and leaves a working one's", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  queue.add("t1", "a")
  queue.add("t1", "b")
  queue.add("t2", "busy")
  queue.add("t3", "on a dialog")
  delivery.fleetChanged([
    terminal("t1", "idle"),
    terminal("t2", "working"),
    terminal("t3", "blocked"),
  ])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "a\n\nb"]])
  expect(Object.keys(queue.all()).toSorted()).toEqual(["t2", "t3"])
})

test("a send that fails puts the messages back and waits before trying again", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  let now = 1000
  let fail = true
  const sent: string[] = []
  const delivery = new QueueDelivery(
    queue,
    async (_address, text) => {
      if (fail) throw new Error("herdr-core is away")
      sent.push(text)
    },
    () => undefined,
    () => now,
    5000,
  )
  queue.add("t1", "hello")
  delivery.fleetChanged([terminal("t1", "idle")])
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(queue.of("t1").map((m) => m.text)).toEqual(["hello"])
  fail = false
  delivery.fleetChanged([terminal("t1", "idle")])
  await Promise.resolve()
  expect(sent).toEqual([])
  now += 5001
  delivery.fleetChanged([terminal("t1", "idle")])
  await Promise.resolve()
  expect(sent).toEqual(["hello"])
})

test("a turn that ended with only a backgrounded shell left gets its queue", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  queue.add("t1", "while the dev server runs")
  queue.add("t2", "mid-turn")
  delivery.fleetChanged([
    terminal("t1", "working", true, "1 shell still running"),
    terminal("t2", "working", true, "Running 2 shells still running"),
  ])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "while the dev server runs"]])
  expect(Object.keys(queue.all())).toEqual(["t2"])
})

const at = (one: Terminal, turn: number): Terminal => ({ ...one, turn })

test("a turn the mod says is over gets its queue while a subagent keeps herdr-core saying working", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  queue.add("t1", "while the subagent runs")
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toEqual([])
  delivery.turnOver("t1", true, 5)
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "while the subagent runs"]])
  // The send started a turn: the mark is spent, and the next message waits.
  queue.add("t1", "mid-turn")
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toHaveLength(1)
})

test("a turn's end the mod reported holds no longer once a turn began or herdr-core's turn moved on", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_address, text) => {
    sent.push(text)
  })
  queue.add("t1", "hold")
  delivery.turnOver("t1", true, 5)
  delivery.turnOver("t1", false, 5)
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  // Marked at turn 5, but herdr-core went idle and a new turn is working at 6.
  queue.add("t2", "hold too")
  delivery.turnOver("t2", true, 5)
  delivery.fleetChanged([at(terminal("t1", "working"), 5), at(terminal("t2", "working"), 6)])
  // Marked while idle: the mark is dropped, so the turn that follows keeps it.
  queue.add("t3", "after")
  delivery.turnOver("t3", true, 7)
  delivery.fleetChanged([
    at(terminal("t1", "working"), 5),
    at(terminal("t2", "working"), 6),
    at(terminal("t3", "blocked"), 7),
  ])
  delivery.fleetChanged([
    at(terminal("t1", "working"), 5),
    at(terminal("t2", "working"), 6),
    at(terminal("t3", "working"), 7),
  ])
  await Promise.resolve()
  expect(sent).toEqual([])
})

const lines = (...records: ReadonlyArray<object>) =>
  records.map((one) => JSON.stringify(one)).join("\n")

test("a transcript shows its main turn ended by its turn_duration, whatever a subagent or bookkeeping writes after", () => {
  const ended = { type: "system", subtype: "turn_duration" }
  expect(turnEndedIn(lines({ type: "user" }, { type: "assistant" }))).toBe(false)
  expect(
    turnEndedIn(
      lines(
        { type: "assistant" },
        ended,
        { type: "assistant", isSidechain: true },
        { type: "queue-operation", operation: "enqueue" },
        { type: "queue-operation", operation: "remove" },
        { type: "data-flow-records" },
        { type: "ai-title" },
      ),
    ),
  ).toBe(true)
  // A next turn: its prompt, its API request, or the queued input it takes.
  expect(turnEndedIn(lines(ended, { type: "user" }))).toBe(false)
  expect(turnEndedIn(lines(ended, { type: "api-request" }))).toBe(false)
  expect(turnEndedIn(lines(ended, { type: "queue-operation", operation: "dequeue" }))).toBe(false)
  // A line cut short at the read's start is skipped.
  expect(turnEndedIn(`{"type":"us\n${lines(ended)}\n`)).toBe(true)
})

test("a turn its transcript shows ended gets its queue, mod or no mod", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  let ended = false
  const asked: string[] = []
  delivery.ended = async (one) => {
    asked.push(one.address)
    return ended
  }
  queue.add("t1", "while the subagent runs")
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await new Promise((done) => setTimeout(done, 0))
  expect(asked).toEqual(["t1"])
  expect(sent).toEqual([])
  // The turn ends with nothing in the fleet changing: a poke looks again.
  ended = true
  delivery.poke()
  await new Promise((done) => setTimeout(done, 0))
  expect(sent).toEqual([["t1", "while the subagent runs"]])
  // The send started a turn: the mark is spent, and the transcript is asked again.
  ended = false
  queue.add("t1", "mid-turn")
  delivery.poke()
  await new Promise((done) => setTimeout(done, 0))
  expect(sent).toHaveLength(1)
})

test("a transcript's answer for a turn herdr-core has moved past is not used", async () => {
  const queue = new ChatQueue(openStore(":memory:"))
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_address, text) => {
    sent.push(text)
  })
  let answer: (ended: boolean) => void = () => undefined
  delivery.ended = () => new Promise((done) => (answer = done))
  queue.add("t1", "hold")
  delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  delivery.fleetChanged([at(terminal("t1", "working"), 6)])
  answer(true)
  await new Promise((done) => setTimeout(done, 0))
  expect(sent).toEqual([])
})
