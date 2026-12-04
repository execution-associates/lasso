import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { type Harness, harness, openStream, world } from "./helpers.ts"

let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness()
  w = world(h)
})
afterEach(() => h.close())

describe("GET /v1/stream", () => {
  test("starts at now, carries a person's own events, and nobody else's", async () => {
    const annThread = await w.mainThread(w.annToken, "jess")
    const bobThread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.annToken, annThread, "before the stream")

    const s = await openStream(h.url, w.annToken)
    const hello = await s.next()
    expect(hello.event).toBe("hello")
    expect(hello.id).toBeUndefined()

    await w.send(w.bobToken, bobThread, "bob's business")
    const sent = await w.send(w.annToken, annThread, "after the stream")
    const e = await s.next()
    expect(e.event).toBe("message")
    expect(e.data.id).toBe(sent.id)
    expect(Number(e.id)).toBeGreaterThan(Number(hello.data.events_cursor))

    const claimed = await h.claim(w.jess.token) // Ann's first message
    await h.ack(w.jess.token, [claimed?.id as number])
    const state = await s.until((x) => x.event !== "bot_presence")
    expect(state.event).toBe("message_state")
    expect(state.data.state).toBe("delivered")

    await h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "Lunch?" })
    const ask = await s.next()
    expect(ask.event).toBe("ask")
    expect(ask.data.ask.question).toBe("Lunch?")
    s.close()
  })

  test("Last-Event-ID replays what was missed, once, then goes live", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const page = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    const cursor = page.json.events_cursor as string
    const one = await w.send(w.annToken, thread, "one")
    const two = await w.send(w.annToken, thread, "two")

    const s = await openStream(h.url, w.annToken, cursor)
    expect((await s.next()).data.events_cursor).toBe(cursor)
    const first = await s.next()
    const second = await s.next()
    expect([first.data.id, second.data.id]).toEqual([one.id, two.id])
    s.close()

    // Resuming from the first event replays only the second.
    const resumed = await openStream(h.url, w.annToken, first.id)
    await resumed.next()
    expect((await resumed.next()).data.id).toBe(two.id)
    const three = await w.send(w.annToken, thread, "three")
    expect((await resumed.next()).data.id).toBe(three.id)
    resumed.close()
  })

  test("an event goes out at once, not on the stream's next tick", async () => {
    await h.close()
    h = harness({ streamTickMs: 60_000 })
    w = world(h)
    const s = await openStream(h.url, w.annToken)
    await s.next()
    // Lasso's own asks reach the stream this way, with no bot behind them.
    h.store.emit(w.ann.id, "", "ask", { ask: { id: "a1" } })
    const e = await s.next(1000)
    expect(e.event).toBe("ask")
    expect(e.data.ask.id).toBe("a1")
    s.close()
  })

  test("a revoked device's stream is closed", async () => {
    const s = await openStream(h.url, w.annToken)
    await s.next()
    h.store.revokeDevice(w.annDevice.id)
    const closed = await s.next()
    expect(closed.event).toBe("closed")
    expect(closed.data.reason).toBe("access_revoked")
    s.close()
  })

  test("events of a bot the person lost are not replayed", async () => {
    const thread = await w.mainThread(w.bobToken, "jess")
    const other = await w.mainThread(w.bobToken, "other")
    await w.send(w.bobToken, thread, "to jess")
    const kept = await w.send(w.bobToken, other, "to other")
    h.store.revokeGrant(w.bob.id, "jess")
    const s = await openStream(h.url, w.bobToken, "0")
    await s.next()
    const e = await s.next()
    expect(e.data.id).toBe(kept.id)
    s.close()
  })

  test("history pages are oldest first and page backwards", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    for (const n of [1, 2, 3, 4, 5]) await w.send(w.annToken, thread, `m${n}`)
    const texts = (r: { json: any }) => r.json.messages.map((m: { text: string }) => m.text)
    const newest = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages?limit=2`)
    expect(texts(newest)).toEqual(["m4", "m5"])
    const older = await h.call(
      w.annToken,
      "GET",
      `/v1/threads/${thread}/messages?limit=2&before=${newest.json.older_cursor}`,
    )
    expect(texts(older)).toEqual(["m2", "m3"])
    const oldest = await h.call(
      w.annToken,
      "GET",
      `/v1/threads/${thread}/messages?limit=2&before=${older.json.older_cursor}`,
    )
    expect(texts(oldest)).toEqual(["m1"])
    expect(oldest.json.older_cursor).toBeNull()
    const after = await h.call(
      w.annToken,
      "GET",
      `/v1/threads/${thread}/messages?after=${older.json.messages[1].cursor}`,
    )
    expect(texts(after)).toEqual(["m4", "m5"])
    expect((await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages?limit=0`)).status).toBe(
      400,
    )
  })

  test("client_id makes a send idempotent", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const body = { text: "once", client_id: "7b1c-1" }
    const first = await h.call(w.annToken, "POST", `/v1/threads/${thread}/messages`, body)
    const again = await h.call(w.annToken, "POST", `/v1/threads/${thread}/messages`, body)
    expect(first.status).toBe(202)
    expect(again.status).toBe(200)
    expect(again.json.replayed).toBe(true)
    expect(again.json.message.id).toBe(first.json.message.id)
    const only = await h.claim(w.jess.token)
    await h.ack(w.jess.token, [only?.id as number])
    expect(await h.claim(w.jess.token)).toBeNull()
  })
})
