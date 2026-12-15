import { afterEach, expect, test } from "bun:test"
import { EventDelivery, type EventDeliveryDeps, type EventItem } from "../src/event-delivery.ts"

const engines: EventDelivery[] = []
afterEach(() => {
  for (const delivery of engines.splice(0)) delivery.stop()
})

function setup() {
  const terminal = { program: "claude", state: "idle", live: true }
  const human: ReturnType<EventDeliveryDeps["human"]> = { lastKeyAt: null, typing: false }
  const editor = { text: "", cursor: 0, available: true, conflict: false, reads: 0 }
  const clock = { now: 0 }
  const sent: string[] = []
  const paths: string[] = []
  const logs: string[] = []
  const writes: Parameters<EventDeliveryDeps["drafts"]["write"]>[1][] = []
  const held = new Set<number>()
  const queue: EventItem[] = []
  let seq = 0
  const add = (line: string, mode: EventItem["mode"] = "now", address = "t1", key = address) =>
    queue.push({ seq: ++seq, line, mode, address, key })
  const deps: EventDeliveryDeps = {
    provider: {
      items: async () => queue.slice(),
      hold: async (id) => {
        if (held.has(id) || !queue.some((item) => item.seq === id)) return false
        held.add(id)
        return true
      },
      release: async (id) => {
        held.delete(id)
      },
      delivered: async (id) => {
        held.delete(id)
        queue.splice(
          queue.findIndex((item) => item.seq === id),
          1,
        )
      },
    },
    terminal: () => terminal,
    human: () => human,
    drafts: {
      read: async () => {
        editor.reads++
        return {
          text: editor.text,
          cursor: editor.cursor,
          status: editor.available ? "ok" : "unavailable",
        }
      },
      write: async (_, change) => {
        writes.push(change)
        if (editor.conflict || change.expected !== editor.text)
          return { status: "conflict", text: editor.text, cursor: editor.cursor }
        editor.text = change.text
        editor.cursor = change.cursor
        return { status: "ok", text: editor.text, cursor: editor.cursor }
      },
    },
    enter: async () => {
      paths.push("enter")
      sent.push(editor.text)
      editor.text = ""
      editor.cursor = 0
    },
    send: async (_, text, opts) => {
      sent.push(text)
      paths.push(opts?.ifState ? "idle" : "send")
    },
    now: () => clock.now,
    sleep: async () => {},
    log: (line) => logs.push(line),
  }
  const delivery = new EventDelivery(deps)
  engines.push(delivery)
  const pass = async (ms = 0) => {
    clock.now += ms
    await delivery.pass()
  }
  return {
    delivery,
    pass,
    add,
    terminal,
    human,
    editor,
    clock,
    sent,
    paths,
    logs,
    writes,
    held,
    queue,
    deps,
  }
}

test("an empty editor takes now while working, idle and following lines wait in order", async () => {
  const { add, terminal, pass, sent, writes, paths, delivery } = setup()
  terminal.state = "working"
  add("one")
  add("two", "idle")
  add("three")
  await pass()
  expect(sent).toEqual(["one"])
  terminal.state = "idle"
  delivery.fleetChanged()
  await pass()
  expect(sent).toEqual(["one", "two\nthree"])
  expect(paths).toEqual(["enter", "enter"])
  expect(writes.map((one) => one.text)).toEqual(sent)
})

test("recent keys defer to the end of the quiet window, including keys during a read", async () => {
  const { add, human, editor, sent, pass, deps, clock } = setup()
  add("one")
  human.lastKeyAt = 0
  await pass(19999)
  expect(editor.reads).toBe(0)
  const read = deps.drafts.read
  deps.drafts.read = async (address) => {
    human.lastKeyAt = clock.now
    return read(address)
  }
  await pass(1)
  expect(editor.reads).toBe(1)
  deps.drafts.read = read
  await pass(19999)
  expect(sent).toEqual([])
  await pass(1)
  expect(sent).toEqual(["one"])
})

test("an idle draft is cleared by comparison and restored with its cursor even on a thrown send", async () => {
  const { add, editor, pass, deps, writes, held, sent, queue, logs } = setup()
  editor.text = "private"
  editor.cursor = 2
  add("one")
  add("two")
  const send = deps.enter
  deps.enter = async () => {
    throw new Error(editor.text + "private")
  }
  await pass()
  expect(writes).toEqual([
    { expected: "private", text: "", cursor: 0 },
    { expected: "", text: "one\ntwo", cursor: 7 },
    { expected: "one\ntwo", text: "", cursor: 0 },
    { expected: "", text: "private", cursor: 2 },
  ])
  expect(editor.text).toBe("private")
  expect(held.size).toBe(0)
  expect(queue.length).toBe(2)
  expect(logs.join("")).not.toContain("private")
  deps.enter = send
  await pass(14999)
  expect(sent).toEqual([])
  await pass(1)
  await pass()
  expect(sent).toEqual(["one\ntwo"])
  expect(editor.cursor).toBe(2)
})

test("a person who returns during the send keeps their text after the saved draft", async () => {
  const { add, editor, pass, deps, writes, paths } = setup()
  editor.text = "saved"
  editor.cursor = 1
  add("one")
  const send = deps.enter
  deps.enter = async (...args) => {
    await send(...args)
    editor.text = "theirs"
  }
  await pass()
  expect(paths).toEqual(["enter"])
  expect(writes.at(-1)).toEqual({ expected: "theirs", text: "savedtheirs", cursor: 11 })
  expect(editor.text).toBe("savedtheirs")
})

test("a working draft waits, and a conflict during clear leaves the event queued", async () => {
  const { add, terminal, editor, pass, sent, writes, delivery } = setup()
  add("one")
  editor.text = "draft"
  terminal.state = "working"
  await pass()
  expect(writes).toEqual([])
  terminal.state = "idle"
  editor.conflict = true
  delivery.fleetChanged()
  await pass()
  expect(sent).toEqual([])
  expect(writes.length).toBe(1)
  editor.conflict = false
  await pass(15000)
  expect(sent).toEqual(["one"])
  expect(editor.text).toBe("draft")
})

test("an unavailable editor with possible typing holds until the person sends", async () => {
  const { add, editor, human, pass, sent, writes, paths } = setup()
  add("one")
  editor.available = false
  human.typing = true
  await pass()
  await pass(60000)
  expect(sent).toEqual([])
  human.typing = false
  await pass(15000)
  expect(sent).toEqual(["one"])
  expect(paths).toEqual(["send"])
  expect(writes).toEqual([])
})

test("blocked terminals retry after 30 seconds, missing terminals back off and shells never receive lines", async () => {
  const { add, terminal, pass, sent, editor } = setup()
  add("one")
  terminal.live = false
  await pass()
  terminal.live = true
  terminal.program = "bash"
  await pass(20000)
  terminal.program = "omp"
  await pass(39999)
  expect(editor.reads).toBe(0)
  terminal.state = "blocked"
  await pass(1)
  terminal.state = "idle"
  await pass(29999)
  expect(sent).toEqual([])
  await pass(1)
  expect(sent).toEqual(["one"])
})

test("a failed later batch retries only its unsent lines, bounded by bytes and count", async () => {
  const { add, pass, deps, sent, queue } = setup()
  const lines = Array.from({ length: 21 }, (_, i) => String(i))
  for (const line of lines) add(line)
  add("é".repeat(3072))
  add("é".repeat(3200))
  const send = deps.enter
  deps.enter = async (...args) => {
    if (sent.length === 1) throw new Error("offline")
    await send(...args)
  }
  await pass()
  expect(sent).toEqual([lines.slice(0, 20).join("\n")])
  expect(queue.length).toBe(3)
  deps.enter = send
  await pass(15000)
  await pass()
  expect(sent.map((text) => Buffer.byteLength(text))).toEqual([49, 2, 6144, 6143])
  expect(sent[1]).toBe("20")
  expect(sent[3]!.endsWith("…")).toBe(true)
})

test("overlapping passes serialize the same terminal through restore and leave others free", async () => {
  const { add, pass, deps, sent, editor, writes } = setup()
  const entered = Promise.withResolvers<void>()
  const leave = Promise.withResolvers<void>()
  editor.text = "draft"
  const send = deps.enter
  deps.enter = async (...args) => {
    if (args[0] === "t1" && editor.text === "one") {
      entered.resolve()
      await leave.promise
    }
    await send(...args)
  }
  add("one")
  const first = pass()
  await entered.promise
  add("two", "now", "t1", "other")
  const read = deps.drafts.read
  deps.drafts.read = async (address) =>
    address === "t2" ? { status: "unavailable", text: "", cursor: 0 } : read(address)
  add("independent", "now", "t2")
  await pass()
  expect(sent).toEqual(["independent"])
  expect(writes.length).toBe(2)
  leave.resolve()
  await first
  await pass()
  expect(sent).toEqual(["independent", "one", "two"])
  expect(editor.text).toBe("draft")
  expect(writes.length).toBe(6)
})

test("restore retries without exposing a lost draft or sending the event again", async () => {
  const { add, pass, deps, sent, editor, logs } = setup()
  editor.text = "private"
  add("one")
  const write = deps.drafts.write
  let attempts = 0
  deps.drafts.write = async (address, change) => {
    if (change.text === "private") {
      attempts++
      throw new Error(change.text)
    }
    return write(address, change)
  }
  await pass()
  await pass(60000)
  expect(attempts).toBe(5)
  expect(sent).toEqual(["one"])
  expect(logs[0]).toContain("ERROR")
  expect(logs[0]).not.toContain("private")
})

test("a lost clear reply restores only when the clear took effect and never sends", async () => {
  for (const applied of [true, false]) {
    const { editor, add, pass, deps, sent, queue } = setup()
    editor.text = "private"
    editor.cursor = 2
    add("one")
    const write = deps.drafts.write
    deps.drafts.write = async (address, change) => {
      if (change.text) return write(address, change)
      if (applied) await write(address, change)
      throw new Error("lost reply")
    }
    await pass()
    expect(editor.text).toBe("private")
    expect(editor.cursor).toBe(2)
    expect(sent).toEqual([])
    expect(queue).toHaveLength(1)
  }
})

test("the retry timer wakes a leased queue without a fleet change, and stop cancels future pokes", async () => {
  const { delivery, queue, add, clock, sent, deps } = setup()
  add("one")
  queue[0]!.until = 5
  const done = Promise.withResolvers<void>()
  const send = deps.enter
  deps.enter = async (...args) => {
    await send(...args)
    done.resolve()
  }
  await delivery.pass()
  clock.now = 5
  await done.promise
  delivery.stop()
  add("two")
  delivery.poke()
  await delivery.pass()
  expect(sent).toEqual(["one"])
})

test("a mismatched fill or a changed program never receives Enter", async () => {
  for (const mismatch of [true, false]) {
    const { add, pass, editor, deps, terminal, paths, queue } = setup()
    const write = deps.drafts.write
    deps.drafts.write = async (address, change) => {
      const result = await write(address, change)
      if (change.text && mismatch) return { ...result, text: "different" }
      terminal.program = "omp"
      return result
    }
    add("line")
    await pass()
    expect(paths).toEqual([])
    expect(queue.length).toBe(1)
    expect(editor.text).toBe("")
  }
})

test("an unavailable editor with a chip never falls through to paste", async () => {
  const { add, pass, editor, paths } = setup()
  editor.available = false
  editor.text = "[image]"
  add("one", "idle")
  await pass()
  expect(paths).toEqual([])
  editor.text = ""
  await pass(15000)
  expect(paths).toEqual(["idle"])
})

test("idle delivery waits while working and fills the editor after a turn reports done", async () => {
  const { add, terminal, pass, delivery, editor, sent, paths } = setup()
  terminal.state = "working"
  add("line", "idle")
  await pass()
  expect(editor.reads).toBe(0)
  expect(sent).toEqual([])
  terminal.state = "done"
  delivery.fleetChanged()
  await pass()
  expect(sent).toEqual(["line"])
  expect(paths).toEqual(["enter"])
})

test("the fallback send guards an idle item with the terminal's actual done state", async () => {
  const { add, terminal, pass, editor, deps, delivery } = setup()
  const attempts: unknown[] = []
  deps.send = async (...args) => {
    attempts.push(args)
  }
  terminal.state = "working"
  editor.available = false
  add("line", "idle")
  await pass()
  expect(attempts).toEqual([])
  terminal.state = "done"
  delivery.fleetChanged()
  await pass()
  expect(attempts).toEqual([["t1", "line", { ifState: "done" }]])
})
