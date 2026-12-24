import type { Terminal } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import { afterEach, expect, test } from "bun:test"
import { ChatQueue, QueueDelivery, queuedText } from "../src/chat-queue.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  dbs.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

/** Waits for what a send's failure does in the background. */
const until = async (done: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 200 && !(await done()); i++) await new Promise((r) => setTimeout(r, 10))
}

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

test("a queue holds messages in order until taken, and each is taken once", async () => {
  let changes = 0
  const queue = new ChatQueue(await fresh(), () => changes++)
  await queue.add("t1", "first")
  await queue.add("t1", "second")
  await queue.add("t2", "other")
  expect((await queue.of("t1")).map((one) => one.text)).toEqual(["first", "second"])
  expect(queuedText(await queue.take("t1"))).toBe("first\n\nsecond")
  expect(await queue.take("t1")).toEqual([])
  expect((await queue.of("t2")).map((one) => one.text)).toEqual(["other"])
  expect(changes).toBe(4)
})

test("a message taken back is gone; one the agent already took cannot be", async () => {
  const queue = new ChatQueue(await fresh())
  const one = await queue.add("t1", "edit me")
  const two = await queue.add("t1", "keep me")
  expect((await queue.remove("t1", one.id))?.text).toBe("edit me")
  expect((await queue.of("t1")).map((m) => m.text)).toEqual(["keep me"])
  await queue.take("t1")
  expect(await queue.remove("t1", two.id)).toBeUndefined()
})

test("the queue survives a reopen of the same database, and gone terminals' queues are pruned", async () => {
  const db = await fresh()
  await new ChatQueue(db).add("t1", "still here")
  await new ChatQueue(db).add("t9", "gone")
  const reopened = new ChatQueue(db)
  expect((await reopened.of("t1")).map((m) => m.text)).toEqual(["still here"])
  await reopened.prune(new Set(["t1"]))
  expect(Object.keys(await reopened.all())).toEqual(["t1"])
})

test("omp takes queued steering in order while working, never through a dialog", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_, text) => {
    sent.push(text)
  })
  await queue.add("t1", "first")
  await queue.add("t1", "second")
  for (const state of ["starting", "blocked", "working"]) {
    await delivery.fleetChanged([{ ...terminal("t1", state), program: "omp" }])
    if (state !== "working") expect(sent).toEqual([])
  }
  await delivery.poke()
  expect(sent).toEqual(["first\n\nsecond"])
})

test("throne types an idle terminal's queue in as one message, and leaves a working one's", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  await queue.add("t1", "a")
  await queue.add("t1", "b")
  await queue.add("t2", "busy")
  await queue.add("t3", "on a dialog")
  await delivery.fleetChanged([
    terminal("t1", "idle"),
    terminal("t2", "working"),
    terminal("t3", "blocked"),
  ])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "a\n\nb"]])
  expect(Object.keys(await queue.all()).toSorted()).toEqual(["t2", "t3"])
})

test("a send that fails puts the messages back and waits before trying again", async () => {
  const queue = new ChatQueue(await fresh())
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
  await queue.add("t1", "hello")
  await delivery.fleetChanged([terminal("t1", "idle")])
  await until(async () => (await queue.of("t1")).length > 0)
  expect((await queue.of("t1")).map((m) => m.text)).toEqual(["hello"])
  fail = false
  await delivery.fleetChanged([terminal("t1", "idle")])
  await Promise.resolve()
  expect(sent).toEqual([])
  now += 5001
  await delivery.fleetChanged([terminal("t1", "idle")])
  await Promise.resolve()
  expect(sent).toEqual(["hello"])
})

test("a turn that ended with only a backgrounded shell left gets its queue", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  await queue.add("t1", "while the dev server runs")
  await queue.add("t2", "mid-turn")
  await delivery.fleetChanged([
    terminal("t1", "working", true, "1 shell still running"),
    terminal("t2", "working", true, "Running 2 shells still running"),
  ])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "while the dev server runs"]])
  expect(Object.keys(await queue.all())).toEqual(["t2"])
})

const at = (one: Terminal, turn: number): Terminal => ({ ...one, turn })

test("a turn the mod says is over gets its queue while a subagent keeps herdr-core saying working", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: Array<[string, string]> = []
  const delivery = new QueueDelivery(queue, async (address, text) => {
    sent.push([address, text])
  })
  await queue.add("t1", "while the subagent runs")
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toEqual([])
  delivery.turnOver("t1", true, 5)
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toEqual([["t1", "while the subagent runs"]])
  // The send started a turn: the mark is spent, and the next message waits.
  await queue.add("t1", "mid-turn")
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await Promise.resolve()
  expect(sent).toHaveLength(1)
})

test("a turn's end the mod reported holds no longer once a turn began or herdr-core's turn moved on", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_address, text) => {
    sent.push(text)
  })
  await queue.add("t1", "hold")
  delivery.turnOver("t1", true, 5)
  delivery.turnOver("t1", false, 5)
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  // Marked at turn 5, but herdr-core went idle and a new turn is working at 6.
  await queue.add("t2", "hold too")
  delivery.turnOver("t2", true, 5)
  await delivery.fleetChanged([at(terminal("t1", "working"), 5), at(terminal("t2", "working"), 6)])
  // Marked while idle: the mark is dropped, so the turn that follows keeps it.
  await queue.add("t3", "after")
  delivery.turnOver("t3", true, 7)
  await delivery.fleetChanged([
    at(terminal("t1", "working"), 5),
    at(terminal("t2", "working"), 6),
    at(terminal("t3", "blocked"), 7),
  ])
  await delivery.fleetChanged([
    at(terminal("t1", "working"), 5),
    at(terminal("t2", "working"), 6),
    at(terminal("t3", "working"), 7),
  ])
  await Promise.resolve()
  expect(sent).toEqual([])
})

test("a foreground turn starting during a transcript read invalidates it even at the same count", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_address, text) => {
    sent.push(text)
  })
  const reading = Promise.withResolvers<boolean>()
  delivery.ended = () => reading.promise
  await queue.add("t1", "hold")
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  delivery.turnOver("t1", false, 5)
  reading.resolve(true)
  await reading.promise
  await Promise.resolve()
  expect(sent).toEqual([])
  expect((await queue.of("t1"))[0]?.text).toBe("hold")
})

test("a turn its transcript shows ended gets its queue, mod or no mod", async () => {
  const queue = new ChatQueue(await fresh())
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
  await queue.add("t1", "while the subagent runs")
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await new Promise((done) => setTimeout(done, 0))
  expect(asked).toEqual(["t1"])
  expect(sent).toEqual([])
  // The turn ends with nothing in the fleet changing: a poke looks again.
  ended = true
  await delivery.poke()
  // The transcript's answer looks at the fleet again, in the background.
  await until(async () => sent.length > 0)
  expect(sent).toEqual([["t1", "while the subagent runs"]])
  // The send started a turn: the mark is spent, and the transcript is asked again.
  ended = false
  await queue.add("t1", "mid-turn")
  await delivery.poke()
  await new Promise((done) => setTimeout(done, 0))
  expect(sent).toHaveLength(1)
})

test("a transcript's answer for a turn herdr-core has moved past is not used", async () => {
  const queue = new ChatQueue(await fresh())
  const sent: string[] = []
  const delivery = new QueueDelivery(queue, async (_address, text) => {
    sent.push(text)
  })
  let answer: (ended: boolean) => void = () => undefined
  delivery.ended = () => new Promise((done) => (answer = done))
  await queue.add("t1", "hold")
  await delivery.fleetChanged([at(terminal("t1", "working"), 5)])
  await delivery.fleetChanged([at(terminal("t1", "working"), 6)])
  answer(true)
  await new Promise((done) => setTimeout(done, 0))
  expect(sent).toEqual([])
})
