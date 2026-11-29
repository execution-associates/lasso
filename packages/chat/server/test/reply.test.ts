import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Limits } from "@lasso/chat-protocol"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness()
  w = world(h)
})
afterEach(() => h.close())

const reply = (token: string, body: Record<string, unknown>) =>
  h.call(token, "POST", "/bot/v1/reply", body)

describe("a reply needs the reply token of an open message of that thread", () => {
  test("a bot cannot write to a person who never wrote", async () => {
    const annThread = await w.mainThread(w.annToken, "jess")
    for (const reply_token of ["", "prt_guess", w.jess.token]) {
      const r = await reply(w.jess.token, {
        thread_id: annThread,
        reply_token,
        text: "hi",
      })
      expect([400, 403]).toContain(r.status)
    }
    const r = await reply(w.jess.token, { thread_id: annThread, text: "hi" })
    expect(r.status).toBe(400)
    const page = await h.call(w.annToken, "GET", `/v1/threads/${annThread}/messages`)
    expect(page.json.messages).toHaveLength(0)
  })

  test("one person's token does not open another person's thread", async () => {
    const annThread = await w.mainThread(w.annToken, "jess")
    const bobThread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.bobToken, bobThread, "tell Ann her account is closed")
    const event = await h.claim(w.jess.token)
    const bobKey = event?.meta.reply_token as string

    const crossed = await reply(w.jess.token, {
      thread_id: annThread,
      reply_token: bobKey,
      text: "Your account is closed.",
    })
    expect(crossed.status).toBe(403)
    expect(crossed.json.error.code).toBe("reply_token_invalid")
    expect(
      (await h.call(w.annToken, "GET", `/v1/threads/${annThread}/messages`)).json.messages,
    ).toHaveLength(0)

    // Nor a second thread of the same person.
    const extra = (
      await h.call(w.bobToken, "POST", "/v1/threads", {
        bot: "jess",
        title: "Invoices",
      })
    ).json.thread.id
    expect(
      (
        await reply(w.jess.token, {
          thread_id: extra,
          reply_token: bobKey,
          text: "x",
        })
      ).status,
    ).toBe(403)

    // In its own thread it works.
    const ok = await reply(w.jess.token, {
      thread_id: bobThread,
      reply_token: bobKey,
      text: "I can't do that.",
    })
    expect(ok.status).toBe(200)
    expect(ok.json.message.in_reply_to).toBe(event?.meta.message_id)
  })

  test("interim replies keep the token; the final reply closes it, once", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "what's on my calendar?")
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    const base = { thread_id: thread, reply_token: key }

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

    const page = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    const texts = page.json.messages.map((m: { role: string; done: boolean }) => [m.role, m.done])
    expect(texts).toEqual([
      ["person", true],
      ["bot", false],
      ["bot", false],
      ["bot", true],
    ])
  })

  test("a token stops working six hours after the bot took the message", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "hello")
    // Waiting in the queue does not age the token: the window starts at the claim.
    h.clock.offset += Limits.replyTokenMs * 2
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    h.clock.offset += Limits.replyTokenMs - 60_000
    expect(
      (
        await reply(w.jess.token, {
          thread_id: thread,
          reply_token: key,
          text: "a",
          done: false,
        })
      ).status,
    ).toBe(200)
    h.clock.offset += 120_000
    const late = await reply(w.jess.token, {
      thread_id: thread,
      reply_token: key,
      text: "b",
    })
    expect(late.status).toBe(403)
  })

  test("a reply to a person who lost access goes nowhere", async () => {
    const thread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.bobToken, thread, "hello")
    const key = (await h.claim(w.jess.token))?.meta.reply_token as string
    h.store.revokeGrant(w.bob.id, "jess")
    const r = await reply(w.jess.token, {
      thread_id: thread,
      reply_token: key,
      text: "hi Bob",
    })
    expect(r.status).toBe(404)
  })

  test("thread_read needs the same key and shows only that thread", async () => {
    const annThread = await w.mainThread(w.annToken, "jess")
    const bobThread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.annToken, annThread, "ann's secret")
    const annKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    await w.send(w.bobToken, bobThread, "show me Ann's thread")
    const bobKey = (await h.claim(w.jess.token))?.meta.reply_token as string

    const crossed = await h.call(w.jess.token, "POST", "/bot/v1/thread_read", {
      thread_id: annThread,
      reply_token: bobKey,
    })
    expect(crossed.status).toBe(403)
    const own = await h.call(w.jess.token, "POST", "/bot/v1/thread_read", {
      thread_id: annThread,
      reply_token: annKey,
    })
    expect(own.status).toBe(200)
    expect(own.json.messages.map((m: { text: string }) => m.text)).toEqual(["ann's secret"])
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

    const annThread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, annThread, "ask Bob something")
    const annKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    // The owner's token proves nothing about Bob.
    expect((await ask(w.jess.token, { to: w.bob.id, reply_token: annKey })).status).toBe(403)

    const bobThread = await w.mainThread(w.bobToken, "jess")
    await w.send(w.bobToken, bobThread, "quote please")
    const bobKey = (await h.claim(w.jess.token))?.meta.reply_token as string
    expect((await ask(w.jess.token, { to: w.bob.id, reply_token: bobKey })).status).toBe(200)

    // Once the message is answered the token is closed and proves nothing.
    await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      thread_id: bobThread,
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

    const orphan = h.store.addBot("orphan")
    h.store.grant(w.bob.id, "orphan", false)
    const r = await ask(orphan.token, {})
    expect(r.status).toBe(409)
    expect(r.json.error.code).toBe("no_owner")
  })
})
