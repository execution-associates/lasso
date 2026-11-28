/** An ask's whole life: category, deadline and expiry, drop with its undo, and the resolution note. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { type Harness, harness, openStream, world } from "./helpers.ts"

const UNDO = 60_000
let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness({ askUndoMs: UNDO })
  w = world(h)
})
afterEach(() => h.close())

const options = [
  { id: "send", label: "Send as is" },
  { id: "hold", label: "Hold" },
]
const ask = (body: Record<string, unknown> = {}) =>
  h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "Send the reply?", options, ...body })
const act = (id: string, what: "answer" | "drop" | "reopen", body?: unknown, token = w.annToken) =>
  h.call(token, "POST", `/v1/asks/${id}/${what}`, body)
const get = async (id: string) => (await h.call(w.annToken, "GET", `/v1/asks/${id}`)).json.ask
const inFuture = (ms: number) => new Date(Date.now() + h.clock.offset + ms).toISOString()
const botEvents = (askId: string) =>
  h.store.db
    .query<{ kind: string }, [string]>(
      "SELECT kind FROM chat_bot_events WHERE ask_id = ? ORDER BY id",
    )
    .all(askId)
    .map((e) => e.kind)

describe("what an ask carries", () => {
  test("options with ids and labels, why, and a category", async () => {
    const id = (await ask({ why: "Curtis is waiting", category: "money" })).json.ask_id
    expect(await get(id)).toMatchObject({
      question: "Send the reply?",
      why: "Curtis is waiting",
      category: "money",
      options,
      allow_other: true,
      state: "open",
    })
    expect((await get((await ask()).json.ask_id)).category).toBe("other")
    // `permission` is Chat's own category: a bot cannot file under it.
    expect((await ask({ category: "permission" })).status).toBe(400)
    expect((await ask({ category: "urgent" })).status).toBe(400)

    await act(id, "answer", { choice: "hold" })
    const e = await h.claim(w.jess.token)
    expect(e?.meta).toMatchObject({ event: "ask_answered", category: "money", choice: "hold" })
  })

  test("an answer in the person's own words is the event's body", async () => {
    const id = (await ask()).json.ask_id
    const r = await act(id, "answer", { other: "Send it, but drop the last paragraph" })
    expect(r.json.ask.answer.other).toBe("Send it, but drop the last paragraph")
    const e = await h.claim(w.jess.token)
    expect(e?.meta.other).toBe("true")
    expect(e?.content).toBe("Send it, but drop the last paragraph")
  })
})

describe("a deadline", () => {
  test("is an instant with an offset, ahead of now and at most 30 days out", async () => {
    for (const deadline of [
      "tomorrow",
      "2026-11-18 17:00",
      "2026-11-18T17:00:00", // no offset: whose clock?
      inFuture(-1000),
      inFuture(31 * 24 * 60 * 60 * 1000),
    ]) {
      const r = await ask({ deadline })
      expect(r.status).toBe(400)
      expect(r.json.error.message).toContain("deadline")
    }
    const at = inFuture(60 * 60 * 1000)
    const id = (await ask({ deadline: at })).json.ask_id
    expect((await get(id)).deadline).toBe(at)
  })

  test("past it the ask expires and the bot is told, once", async () => {
    const id = (await ask({ deadline: inFuture(60_000), dedupe_key: "nda" })).json.ask_id
    const s = await openStream(h.url, w.annToken)
    await s.next()
    await h.runner.tick()
    expect((await get(id)).state).toBe("open")

    h.clock.offset += 61_000
    await h.runner.tick()
    await h.runner.tick()
    const said = await s.until((e) => e.event === "ask" && e.data.ask.state === "expired")
    expect(said.data.ask.id).toBe(id)
    s.close()
    expect(botEvents(id)).toEqual(["ask_expired"])

    const e = await h.claim(w.jess.token)
    expect(e?.meta).toMatchObject({
      event: "ask_expired",
      ask_id: id,
      dedupe_key: "nda",
      question: "Send the reply?",
      person_id: w.ann.id,
      is_owner: "true",
    })
    expect(e?.meta.reply_token).toBeUndefined()
    expect(e?.content).toContain("not a go-ahead")

    const late = await act(id, "answer", { choice: "send" })
    expect(late.status).toBe(409)
    expect(late.json.error.code).toBe("ask_closed")
    expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toHaveLength(0)
  })

  test("an answer cannot slip in between the deadline and the runner's next look", async () => {
    const id = (await ask({ deadline: inFuture(60_000) })).json.ask_id
    h.clock.offset += 61_000
    // No runner pass has happened: the route itself reads the clock.
    expect((await act(id, "answer", { choice: "send" })).status).toBe(409)
    expect((await get(id)).state).toBe("expired")
    expect(botEvents(id)).toEqual(["ask_expired"])
  })

  test("the key of an expired ask is free again", async () => {
    await ask({ deadline: inFuture(60_000), dedupe_key: "k" })
    h.clock.offset += 61_000
    const again = await ask({ dedupe_key: "k" })
    expect(again.json.state).toBe("created")
  })
})

describe("dropping an ask", () => {
  test("the bot hears nothing until the undo window has passed, then ask_dropped once", async () => {
    const id = (await ask({ dedupe_key: "nda" })).json.ask_id
    const dropped = await act(id, "drop")
    expect(dropped.status).toBe(200)
    expect(dropped.json.ask.state).toBe("dropped")
    expect(typeof dropped.json.ask.reopen_until).toBe("string")
    expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toHaveLength(0)
    // Dropping again changes nothing.
    expect((await act(id, "drop")).json.ask.reopen_until).toBe(dropped.json.ask.reopen_until)

    h.clock.offset += UNDO - 5000
    await h.runner.tick()
    expect(botEvents(id)).toEqual([])
    expect(await h.claim(w.jess.token)).toBeNull()

    h.clock.offset += 6000
    await h.runner.tick()
    await h.runner.tick()
    expect(botEvents(id)).toEqual(["ask_dropped"])
    const e = await h.claim(w.jess.token)
    expect(e?.meta).toMatchObject({ event: "ask_dropped", ask_id: id, dedupe_key: "nda" })
    expect(e?.content).toContain("not a go-ahead")

    // Told is told: the drop stands.
    expect((await get(id)).reopen_until).toBeUndefined()
    const late = await act(id, "reopen")
    expect(late.status).toBe(409)
    expect(late.json.error.code).toBe("reopen_closed")
    expect((await act(id, "answer", { choice: "send" })).status).toBe(409)
  })

  test("reopened within the window, it is an open ask again and the bot never knew", async () => {
    const id = (await ask()).json.ask_id
    await act(id, "drop")
    h.clock.offset += UNDO / 2
    const back = await act(id, "reopen")
    expect(back.status).toBe(200)
    expect(back.json.ask.state).toBe("open")
    expect(back.json.ask.closed_at).toBeUndefined()
    // Reopening an open ask reads it.
    expect((await act(id, "reopen")).status).toBe(200)

    h.clock.offset += UNDO * 2
    await h.runner.tick()
    expect(botEvents(id)).toEqual([])

    expect((await act(id, "answer", { choice: "send" })).status).toBe(200)
    expect(botEvents(id)).toEqual(["ask_answered"])
  })

  test("drop is one of the closes: it loses to an answer and an answer loses to it", async () => {
    const a = (await ask()).json.ask_id
    await act(a, "answer", { choice: "send" })
    const dropAnswered = await act(a, "drop")
    expect(dropAnswered.status).toBe(409)
    expect(dropAnswered.json.error.code).toBe("ask_closed")
    expect((await act(a, "reopen")).status).toBe(409)

    const b = (await ask()).json.ask_id
    const results = await Promise.all([
      act(b, "drop"),
      act(b, "answer", { choice: "send" }),
      h.call(w.jess.token, "POST", "/bot/v1/ask_withdraw", { ask_id: b }),
    ])
    const state = (await get(b)).state
    expect(["dropped", "answered", "withdrawn"]).toContain(state)
    // Exactly one of the three closed it.
    const won = [
      results[0].status === 200 && results[0].json.ask.state === "dropped",
      results[1].status === 200,
      results[2].json.withdrawn === 1,
    ].filter(Boolean)
    expect(won).toHaveLength(1)
  })

  test("a dropped ask the bot has asked again is not reopened over the new one", async () => {
    const first = (await ask({ dedupe_key: "k" })).json.ask_id
    await act(first, "drop")
    const second = await ask({ dedupe_key: "k" })
    expect(second.json.state).toBe("created")
    const r = await act(first, "reopen")
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe("ask_superseded")
  })

  test("only the person asked can drop or reopen: anyone else gets the one 404", async () => {
    const id = (await ask()).json.ask_id
    for (const token of [w.bobToken, w.cyToken]) {
      for (const what of ["drop", "reopen"] as const) {
        const r = await act(id, what, undefined, token)
        expect(r.status).toBe(404)
        expect(r.json.error.code).toBe("not_found")
      }
    }
    expect((await get(id)).state).toBe("open")
  })

  test("a drop by someone who then lost the bot is never told", async () => {
    const thread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.bobToken, thread, "hi")
    const key = (await h.claim(w.jess.token))?.meta.reply_token
    const id = (await ask({ to: w.bob.id, reply_token: key })).json.ask_id
    await act(id, "drop", undefined, w.bobToken)
    h.store.revokeGrant(w.bob.id, "jess")
    h.clock.offset += UNDO * 2
    await h.runner.tick()
    expect(botEvents(id)).toEqual([])
  })
})

describe("ask_resolve", () => {
  test("posts its note as the bot's message in the thread the ask was filed on", async () => {
    const id = (await ask()).json.ask_id
    await act(id, "answer", { choice: "send" })
    const s = await openStream(h.url, w.annToken)
    await s.next()
    const resolved = await h.call(w.jess.token, "POST", "/bot/v1/ask_resolve", {
      ask_id: id,
      note: "Sent at 9:02. Curtis confirmed.",
    })
    expect(resolved.json.ask.resolution).toBe("Sent at 9:02. Curtis confirmed.")

    const said = await s.until((e) => e.event === "message")
    expect(said.data).toMatchObject({
      role: "bot",
      text: "Sent at 9:02. Curtis confirmed.",
      ask_id: id,
      thread_id: resolved.json.ask.thread_id,
      done: true,
    })
    s.close()

    const main = await w.mainThread(w.annToken, "jess")
    expect(resolved.json.ask.thread_id).toBe(main)
    const history = await h.call(w.annToken, "GET", `/v1/threads/${main}/messages`)
    expect(history.json.messages.map((m: any) => [m.role, m.text, m.ask_id])).toEqual([
      ["bot", "Sent at 9:02. Curtis confirmed.", id],
    ])
    // Once: a second note is refused and adds no message.
    const again = await h.call(w.jess.token, "POST", "/bot/v1/ask_resolve", {
      ask_id: id,
      note: "And again.",
    })
    expect(again.status).toBe(409)
    expect(
      (await h.call(w.annToken, "GET", `/v1/threads/${main}/messages`)).json.messages,
    ).toHaveLength(1)
  })

  test("another bot cannot resolve it, and a resolved drop is not told again", async () => {
    const id = (await ask()).json.ask_id
    const foreign = await h.call(w.other.token, "POST", "/bot/v1/ask_resolve", {
      ask_id: id,
      note: "Not mine.",
    })
    expect(foreign.status).toBe(404)

    await act(id, "drop")
    await h.call(w.jess.token, "POST", "/bot/v1/ask_resolve", { ask_id: id, note: "Moot." })
    h.clock.offset += UNDO * 2
    await h.runner.tick()
    expect(botEvents(id)).toEqual([])
    expect((await act(id, "reopen")).status).toBe(409)
  })
})

describe("an ask's own thread", () => {
  test("is made the first time, titled from the question and started with the ask, and the same after", async () => {
    const id = (await ask({ why: "Curtis is waiting" })).json.ask_id
    const first = await h.call(w.annToken, "POST", `/v1/asks/${id}/thread`)
    expect(first.status).toBe(200)
    const thread = first.json.thread
    expect(thread).toMatchObject({ bot: "jess", kind: "thread", title: "Send the reply?" })
    expect(thread.id).not.toBe((await get(id)).thread_id)
    expect((await get(id)).discussion_thread_id).toBe(thread.id)
    const again = await h.call(w.annToken, "POST", `/v1/asks/${id}/thread`)
    expect(again.json.thread.id).toBe(thread.id)
    const messages = (await h.call(w.annToken, "GET", `/v1/threads/${thread.id}/messages`)).json
      .messages
    expect(messages.length).toBe(1)
    expect(messages[0]).toMatchObject({
      role: "bot",
      text: "Send the reply?\n\nCurtis is waiting",
      ask_id: id,
    })
    // The ask is still answerable from its card.
    expect((await act(id, "answer", { choice: "send" })).json.ask.state).toBe("answered")
  })

  test("someone else's ask is the one 404", async () => {
    const id = (await ask()).json.ask_id
    expect((await h.call(w.bobToken, "POST", `/v1/asks/${id}/thread`)).status).toBe(404)
    expect((await h.call(w.annToken, "POST", `/v1/asks/nope/thread`)).status).toBe(404)
  })
})
