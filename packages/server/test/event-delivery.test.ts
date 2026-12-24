import { memoryStore } from "../src/store.ts"
import type { Db } from "@throne/chat-server/pg"
import { HumanInput } from "../src/human-input.ts"
import { PageEvents, pageEventProvider, pageEventLine } from "../src/page-events.ts"
import { afterEach, expect, test } from "bun:test"
import { EventDelivery, type EventDeliveryDeps, type EventItem } from "../src/event-delivery.ts"

const stores: Db[] = []
async function database() {
  const db = await memoryStore()
  stores.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((db) => db.close()))
})

const engines: EventDelivery[] = []
afterEach(async () => {
  for (const delivery of engines.splice(0)) await delivery.stop()
})

function setup() {
  const terminal = { program: "claude", state: "idle", live: true }
  const human: ReturnType<EventDeliveryDeps["human"]> = { lastKeyAt: null, typing: false }
  const editor = { text: "", cursor: 0, available: true, noBridge: true, conflict: false, reads: 0 }
  const clock = { now: 0 }
  const sent: string[] = []
  const paths: string[] = []
  const logs: string[] = []
  const writes: Parameters<EventDeliveryDeps["drafts"]["write"]>[1][] = []
  const held = new Set<number>()
  const queue: EventItem[] = []
  const delivered = new Map<number, EventItem>()
  let seq = 0
  const add = (line: string, mode: EventItem["mode"] = "now", address = "t1", key = address) =>
    queue.push({ seq: ++seq, line, mode, address, key })
  const deps: EventDeliveryDeps = {
    provider: {
      items: async () => queue.slice(),
      holdForPull: async () => {
        throw new Error("use the store for pull tests")
      },
      notice: async () => undefined,
      announced: async () => {},
      requeue: async (ids) => {
        for (const id of ids) queue.push(delivered.get(id)!)
        queue.sort((a, b) => a.seq - b.seq)
      },
      hold: async (ids) => {
        if (ids.some((id) => held.has(id) || !queue.some((item) => item.seq === id))) return false
        for (const id of ids) held.add(id)
        return true
      },
      release: async (ids) => {
        for (const id of ids) held.delete(id)
      },
      delivered: async (ids) => {
        for (const id of ids) {
          held.delete(id)
          delivered.set(
            id,
            queue.find((item) => item.seq === id)!,
          )
          queue.splice(
            queue.findIndex((item) => item.seq === id),
            1,
          )
        }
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
          noBridge: !editor.available && editor.noBridge,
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
      paths.push(opts?.ifState ?? "send")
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
  expect(paths).toEqual(["working", "enter"])
  expect(writes.map((one) => one.text)).toEqual(["two\nthree"])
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
    { expected: "one\ntwo", text: "private", cursor: 2 },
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
    address === "t2"
      ? { status: "unavailable", text: "", cursor: 0, noBridge: true }
      : read(address)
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
  expect(attempts).toBe(6)
  expect(logs).toHaveLength(1)
  deps.drafts.write = write
  await pass(60000)
  expect(editor.text).toBe("private")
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
  editor.noBridge = false
  editor.text = "[image]"
  add("one", "idle")
  await pass()
  expect(paths).toEqual([])
  editor.text = ""
  await pass(15000)
  expect(paths).toEqual([])
  editor.available = true
  await pass(15000)
  expect(paths).toEqual(["enter"])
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

test("a slow Enter leaves the restore owed and blocks later events on that terminal", async () => {
  const { add, editor, pass, delivery, deps, sent, logs } = setup()
  editor.text = "saved"
  editor.cursor = 2
  const enter = deps.enter
  deps.enter = async () => {
    sent.push(editor.text)
  }
  add("one")
  await pass()
  expect(editor.text).toBe("one")
  add("two")
  await pass(500)
  expect(sent).toEqual(["one"])
  await pass(500)
  expect(logs).toHaveLength(0)
  editor.text = "theirs"
  deps.enter = enter
  delivery.fleetChanged()
  await pass()
  expect(editor.text).toBe("savedtheirs")
  expect(sent).toEqual(["one", "two"])
})

test("a delayed restore without queued events respects terminal lifetime and a lost successful reply", async () => {
  for (const state of ["gone", "reused", "restored", "recover"]) {
    const { add, editor, pass, deps, terminal, sent, logs } = setup()
    const live = { ...terminal, createdMs: 1 }
    deps.terminal = () => live
    editor.text = "saved"
    editor.cursor = 2
    const enter = deps.enter
    deps.enter = async (address) => {
      await enter(address)
      editor.available = false
    }
    add("one")
    await pass()
    expect(logs).toHaveLength(1)
    expect(logs[0]).not.toContain("saved")
    if (state === "gone") live.live = false
    if (state === "reused") live.createdMs = 2
    editor.available = true
    if (state === "restored") editor.text = "saved plus"
    await pass(1000)
    live.live = true
    await pass(30000)
    expect(editor.text).toBe(
      state === "recover" ? "saved" : state === "restored" ? "saved plus" : "",
    )
    expect(sent).toEqual(["one"])
  }
})

test("backing out of a fill removes only our prefix, even if the restore conflicts", async () => {
  for (const initial of ["saved", ""]) {
    const { add, editor, pass, deps, human, sent, queue } = setup()
    editor.text = initial
    const write = deps.drafts.write
    let first = true
    deps.drafts.write = async (address, change, options) => {
      expect(options?.delivery).toBe(true)
      if (change.expected === "lineX" && first) {
        editor.text += "Y"
        first = false
      }
      const result = await write(address, change)
      if (change.text === "line") {
        editor.text += "X"
        human.lastKeyAt = 0
      }
      return result
    }
    add("line")
    await pass()
    expect(sent).toEqual([])
    expect(editor.text).toBe(initial + "XY")
    expect(editor.cursor).toBe(initial.length + 2)
    expect(queue).toHaveLength(1)
  }
})

test("an altered editor fill is removed and a transition to working never gets a lone Enter", async () => {
  for (const altered of [true, false]) {
    const { add, editor, pass, deps, terminal, paths } = setup()
    const write = deps.drafts.write
    editor.text = "draft"
    deps.drafts.write = async (address, change) => {
      if (change.text === "line") {
        if (altered) return write(address, { ...change, text: "LINE" })
        terminal.state = "working"
      }
      return write(address, change)
    }
    add("line")
    await pass()
    expect(paths).toEqual([])
    expect(editor.text).toBe("draft")
  }
})

test("the byte limit applies after escaping mentions, including an oversized single line", async () => {
  const { add, pass, sent } = setup()
  for (const length of [510, 510, 2000])
    add(
      pageEventLine("Title", {
        page: "pane",
        id: "a",
        name: "pick",
        who: "owner",
        data: "@".repeat(length),
      }),
    )
  await pass()
  expect(sent.length).toBe(3)
  for (const text of sent) {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(6144)
    expect(text).not.toContain("@")
  }
})

test("after ten minutes of possible typing a missing bridge holds events and the next send announces them once", async () => {
  const { deps, clock, pass, sent, editor } = setup()
  const input = new HumanInput(() => clock.now)
  deps.human = (address) => input.read(address)
  const events = new PageEvents({
    db: await database(),
    config: () => ({ deliver: { pick: "now" } }),
    title: () => "Board",
    now: () => clock.now,
  })
  const target = "remote/t9"
  deps.provider = pageEventProvider(events, async () => () => ({ address: target, title: "Board" }))
  editor.available = false
  const add = (data: unknown) =>
    events.accept({ page: "board", id: "a", name: "pick", who: "owner", data })
  input.keys(target, Buffer.from("x"))
  await add(1)
  await add(2)
  await pass(585000)
  expect(await events.owed()).toHaveLength(2)
  await pass(15000)
  expect(await events.owed()).toEqual([])
  expect(sent).toEqual([])
  input.keys(target, Buffer.from("\r"))
  for (let n = 0; n < 20; n++) await add(n)
  await pass(20000)
  expect(sent[0]).toStartWith(
    "[throne page] 2 earlier events are held. Read them with page_events.\n",
  )
  expect(sent[0]!.split("\n")).toHaveLength(20)
  expect(sent[1]!.split("\n")).toHaveLength(1)
  expect(sent[1]).not.toContain("held")
  expect(await events.read({ page: "board", state: "held" })).toHaveLength(2)
})

test("fresh Enter and clear controls release a possible draft before it reaches the pull threshold", async () => {
  for (const end of [13, 3, 21]) {
    const { deps, clock, pass, sent, editor, add } = setup()
    const input = new HumanInput(() => clock.now)
    deps.human = (address) => input.read(address)
    editor.available = false
    add("one")
    input.keys("t1", Buffer.from("x"))
    await pass(30000)
    expect(sent).toEqual([])
    input.keys("t1", Uint8Array.of(end))
    await pass(19999)
    expect(sent).toEqual([])
    await pass(1)
    expect(sent).toEqual(["one"])
  }
})

test("an unconsumed Enter gets one retry, then the editor and queue are restored in order", async () => {
  for (const initial of ["draft", ""]) {
    const { add, pass, deps, editor, queue, sent } = setup()
    editor.text = initial
    editor.cursor = initial.length
    const enter = deps.enter
    let presses = 0
    deps.enter = async () => {
      presses++
    }
    add("one")
    add("two")
    await pass()
    expect(presses).toBe(1)
    expect(queue).toHaveLength(0)
    add("three")
    await pass(9999)
    expect(presses).toBe(1)
    await pass(1)
    expect(presses).toBe(2)
    await pass(9999)
    expect(editor.text).toBe("one\ntwo")
    await pass(1)
    expect(presses).toBe(2)
    expect(editor.text).toBe(initial)
    expect(queue.map((item) => item.line)).toEqual(["one", "two", "three"])
    deps.enter = enter
    await pass(15000)
    expect(sent).toEqual(["one\ntwo\nthree"])
    expect(editor.text).toBe(initial)
  }
})

test("a successful second Enter restores the draft once and does not requeue", async () => {
  const { add, pass, deps, editor, queue, sent } = setup()
  editor.text = "initial"
  const enter = deps.enter
  deps.enter = async () => {}
  add("one")
  await pass()
  deps.enter = enter
  await pass(10000)
  await pass(10000)
  expect(editor.text).toBe("initial")
  expect(sent).toEqual(["one"])
  expect(queue).toHaveLength(0)
})

test("a suffix typed after an unconsumed Enter is never submitted by a retry", async () => {
  const { add, pass, deps, editor, queue } = setup()
  editor.text = "initial"
  let presses = 0
  deps.enter = async () => {
    presses++
  }
  add("one")
  await pass()
  editor.text += "typed"
  await pass(10000)
  expect(presses).toBe(1)
  expect(editor.text).toBe("initialtyped")
  expect(queue).toHaveLength(1)
})

test("a notice uses the same byte budget and survives a failed send", async () => {
  const { deps, clock, pass, sent } = setup()
  const events = new PageEvents({
    db: await database(),
    config: () => ({ fields: { pick: { text: 4000 } } }),
    title: () => "Board",
    now: () => clock.now,
  })
  deps.provider = pageEventProvider(events, async () => () => ({ address: "t1", title: "Board" }))
  const event = {
    page: "board",
    id: "a",
    name: "pick",
    who: "owner",
    data: { text: "@".repeat(1010) },
  }
  await events.accept(event)
  await events.holdForPull("t1", [1])
  await events.accept(event)
  const enter = deps.enter
  deps.enter = async () => {
    throw Error("offline")
  }
  await pass()
  expect(await events.notice("board", "t1")).toBeDefined()
  deps.enter = enter
  await pass(15000)
  expect(sent).toHaveLength(1)
  expect(Buffer.byteLength(sent[0]!)).toBeLessThanOrEqual(6144)
  expect(sent[0]).toStartWith("[throne page] 1 earlier event is held.")
  expect(sent[0]).toContain('"truncated":true')
  expect(await events.notice("board", "t1")).toBeUndefined()
})

test("working or blocked sessions never receive a recovery Enter", async () => {
  const { add, pass, deps, terminal, editor } = setup()
  let presses = 0
  editor.text = "draft"
  deps.enter = async () => {
    presses++
  }
  add("line")
  await pass()
  terminal.state = "blocked"
  await pass(10000)
  terminal.state = "working"
  await pass(10000)
  expect(presses).toBe(1)
  expect(editor.text).toBe("draft")
})

test("shutdown restores a held draft before Enter times out without submitting a suffix", async () => {
  const { add, pass, editor, deps, delivery, queue, logs } = setup()
  editor.text = "draft"
  editor.cursor = 2
  let presses = 0
  deps.enter = async () => {
    presses++
  }
  add("event")
  await pass()
  editor.text += " suffix"
  await pass(1100)
  await delivery.stop()
  expect(editor.text).toBe("draft suffix")
  expect(queue.map((item) => item.line)).toEqual(["event"])
  expect(presses).toBe(1)
  expect(logs).toHaveLength(0)
})

test("shutdown leaves a recent Enter alone and requeues its event", async () => {
  const { add, pass, editor, deps, delivery, queue, logs } = setup()
  editor.text = "draft"
  deps.enter = async () => {}
  add("event")
  await pass()
  await delivery.stop()
  expect(editor.text).toBe("event")
  expect(queue.map((item) => item.line)).toEqual(["event"])
  expect(logs).toHaveLength(0)
})
