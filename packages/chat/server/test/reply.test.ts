import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Limits } from "@throne/chat-protocol"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: Awaited<ReturnType<typeof world>>
beforeEach(async () => {
  h = await harness()
  w = await world(h)
})
afterEach(() => h.close())

const reply = (token: string, body: Record<string, unknown>) =>
  h.call(token, "POST", "/bot/v1/reply", body)

describe("a reply needs the reply token of an open message", () => {
  test("a bot cannot write to a person who never wrote", async () => {
    for (const reply_token of ["", "prt_guess", w.jess.token]) {
      const r = await reply(w.jess.token, {
        reply_token,
        text: "hi",
      })
      expect([400, 403]).toContain(r.status)
    }
    const r = await reply(w.jess.token, { text: "hi" })
    expect(r.status).toBe(400)
    const page = await h.call(w.annToken, "GET", "/v1/bots/jess/messages")
    expect(page.json.messages).toHaveLength(0)
  })

  test("the token alone says whose conversation a reply goes into", async () => {
    await w.send(w.annToken, "jess", "hello")
    await h.claim(w.jess.token)
    await w.send(w.bobToken, "jess", "tell Ann her account is closed")
    const event = await h.claim(w.jess.token)
    const bobKey = event?.meta.reply_token as string

    // A session that still passes a thread_id, here one of Ann's, has it
    // ignored: Bob's key opens Bob's conversation and nobody else's.
    const annThread = (
      (await h.store.db.get(
        "SELECT id FROM chat_threads WHERE person_id = ? AND bot_id = ?",
        w.ann.id,
        w.jess.id,
      )) as { id: string }
    ).id
    const ok = await reply(w.jess.token, {
      thread_id: annThread,
      reply_token: bobKey,
      text: "I can't do that.",
    })
    expect(ok.status).toBe(200)
    expect(ok.json.message).toMatchObject({ bot: "jess", in_reply_to: event?.meta.message_id })
    const texts = async (token: string) =>
      (await h.call(token, "GET", "/v1/bots/jess/messages")).json.messages.map(
        (m: { text: string }) => m.text,
      )
    expect(await texts(w.annToken)).toEqual(["hello"])
    expect(await texts(w.bobToken)).toEqual(["tell Ann her account is closed", "I can't do that."])
  })

  test("interim replies keep the token; the final reply closes it, once", async () => {
    await w.send(w.annToken, "jess", "what's on my calendar?")
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    const base = { reply_token: key }

    expect((await reply(w.jess.token, { ...base, text: "On it", done: false })).status).toBe(200)
    expect((await reply(w.jess.token, { ...base, text: "Still on it", done: false })).status).toBe(
      200,
    )
    // Two final replies race: exactly one lands.
    const finals = await Promise.all([
      reply(w.jess.token, { ...base, text: "Nothing today." }),
      reply(w.jess.token, { ...base, text: "Nothing today!" }),
    ])
    expect(finals.map((f) => f.status).toSorted()).toEqual([200, 403])
    expect((await reply(w.jess.token, { ...base, text: "PS", done: false })).status).toBe(403)

    const page = await h.call(w.annToken, "GET", "/v1/bots/jess/messages")
    const texts = page.json.messages.map((m: { role: string; done: boolean }) => [m.role, m.done])
    expect(texts).toEqual([
      ["person", true],
      ["bot", false],
      ["bot", false],
      ["bot", true],
    ])
  })

  test("a token stops working six hours after the bot took the message", async () => {
    await w.send(w.annToken, "jess", "hello")
    // Waiting in the queue does not age the token: the window starts at the claim.
    h.clock.offset += Limits.replyTokenMs * 2
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    h.clock.offset += Limits.replyTokenMs - 60_000
    expect(
      (
        await reply(w.jess.token, {
          reply_token: key,
          text: "a",
          done: false,
        })
      ).status,
    ).toBe(200)
    h.clock.offset += 120_000
    const late = await reply(w.jess.token, {
      reply_token: key,
      text: "b",
    })
    expect(late.status).toBe(403)
  })

  test("a reply to a person who lost access goes nowhere", async () => {
    await w.send(w.bobToken, "jess", "hello")
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    await h.store.revokeGrant(w.bob.id, "jess")
    const r = await reply(w.jess.token, {
      reply_token: key,
      text: "hi Bob",
    })
    // The key no longer opens anything: the same refusal as a wrong one.
    expect(r.status).toBe(403)
    expect(r.json.error.code).toBe("reply_token_invalid")
    expect(
      await h.store.db.get("SELECT COUNT(*) AS n FROM chat_messages WHERE role = 'bot'"),
    ).toEqual({ n: 0 })
  })

  test("history_read needs an open key and shows only that person's conversation", async () => {
    await w.send(w.annToken, "jess", "ann's secret")
    const annKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    await w.send(w.bobToken, "jess", "show me Ann's messages")
    const bobKey = (await h.claim(w.jess.token))?.meta.reply_token as string

    const bobs = await h.call(w.jess.token, "POST", "/bot/v1/history_read", {
      reply_token: bobKey,
    })
    expect(bobs.status).toBe(200)
    expect(bobs.json.messages.map((m: { text: string }) => m.text)).toEqual([
      "show me Ann's messages",
    ])
    const own = await h.call(w.jess.token, "POST", "/bot/v1/history_read", {
      reply_token: annKey,
    })
    expect(own.status).toBe(200)
    expect(own.json.bot).toBe("jess")
    expect(own.json.messages.map((m: { text: string }) => m.text)).toEqual(["ann's secret"])
    expect(own.json.older_cursor).toBeNull()
    const wrong = await h.call(w.jess.token, "POST", "/bot/v1/history_read", {
      reply_token: "prt_guess",
    })
    expect(wrong.status).toBe(403)
  })

  test("thread_read is history_read under its former name, with the thread_id it once took ignored", async () => {
    await w.send(w.annToken, "jess", "first")
    await w.send(w.annToken, "jess", "second")
    const first = await h.claim(w.jess.token)
    await h.ack(w.jess.token, [first?.id as number])
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    const read = await h.call(w.jess.token, "POST", "/bot/v1/thread_read", {
      thread_id: "t_from_an_old_tag",
      reply_token: key,
      limit: 1,
    })
    expect(read.status).toBe(200)
    expect(read.json.bot).toBe("jess")
    expect(read.json.messages.map((m: { text: string }) => m.text)).toEqual(["second"])
    const older = await h.call(w.jess.token, "POST", "/bot/v1/thread_read", {
      reply_token: key,
      before: read.json.older_cursor,
    })
    expect(older.json.messages.map((m: { text: string }) => m.text)).toEqual(["first"])
  })
})

describe("who a bot may ask", () => {
  const ask = (token: string, body: Record<string, unknown>) =>
    h.call(token, "POST", "/bot/v1/ask", { question: "Go ahead?", ...body })

  test("its owner, at any time, with no message from them", async () => {
    const r = await ask(w.jess.token, {})
    expect(r.status).toBe(200)
    expect(r.json.to).toEqual({ person_id: w.ann.id, name: "Ann" })
    expect((await ask(w.jess.token, { to: w.ann.id })).status).toBe(200)
    expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toHaveLength(2)
  })

  test("anyone else only with the open reply token of a message they sent", async () => {
    const none = await ask(w.jess.token, { to: w.bob.id })
    expect(none.status).toBe(403)
    expect(none.json.error.code).toBe("reply_token_required")

    await w.send(w.annToken, "jess", "ask Bob something")
    const annKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    // The owner's token proves nothing about Bob.
    expect((await ask(w.jess.token, { to: w.bob.id, reply_token: annKey })).status).toBe(403)

    await w.send(w.bobToken, "jess", "quote please")
    const bobKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    expect((await ask(w.jess.token, { to: w.bob.id, reply_token: bobKey })).status).toBe(200)

    // Once the message is answered the token is closed and proves nothing.
    await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      reply_token: bobKey,
      text: "Sent.",
    })
    expect((await ask(w.jess.token, { to: w.bob.id, reply_token: bobKey })).status).toBe(403)
    expect((await h.call(w.bobToken, "GET", "/v1/asks")).json.asks).toHaveLength(1)
  })

  test("never a person it is not granted to, and a bot with no owner has nobody to ask unprompted", async () => {
    const stranger = await ask(w.jess.token, { to: w.cy.id })
    const unknown = await ask(w.jess.token, { to: "u_doesnotexist0000" })
    expect(stranger.status).toBe(404)
    expect(stranger.text).toBe(unknown.text)

    const orphan = await h.store.addBot("orphan")
    await h.store.grant(w.bob.id, "orphan", false)
    const r = await ask(orphan.token, {})
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe("no_owner")
  })
})
