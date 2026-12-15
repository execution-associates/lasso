import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: Awaited<ReturnType<typeof world>>
beforeEach(async () => {
  h = await harness({ leaseMs: 60_000 })
  w = await world(h)
})
afterEach(() => h.close())

const states = async (token: string, bot: string) =>
  (await h.call(token, "GET", `/v1/bots/${bot}/messages`)).json.messages.map(
    (m: { state?: string }) => m.state,
  )

describe("delivery is claim, notify, ack", () => {
  test("messages sent while the bot is away wait, and arrive in order", async () => {
    await w.send(w.annToken, "jess", "one")
    await w.send(w.annToken, "jess", "two")
    expect(await states(w.annToken, "jess")).toEqual(["queued", "queued"])

    const first = await h.claim(w.jess.token)
    expect(first?.content).toBe("one")
    await h.ack(w.jess.token, [first?.id as number])
    const second = await h.claim(w.jess.token)
    expect(second?.content).toBe("two")
    await h.ack(w.jess.token, [second?.id as number])
    expect(await h.claim(w.jess.token)).toBeNull()
    expect(await states(w.annToken, "jess")).toEqual(["delivered", "delivered"])
  })

  test("a claimed event that was never acked goes to the next channel process", async () => {
    const sent = await w.send(w.annToken, "jess", "did you get this?")

    const first = await h.claim(w.jess.token, "channel-aaaa")
    expect(first?.meta.message_id).toBe(sent.id)
    // The same process is not handed it again inside the lease...
    expect(await h.claim(w.jess.token, "channel-aaaa")).toBeNull()
    expect(await states(w.annToken, "jess")).toEqual(["queued"])

    // ...but the channel that replaces it is, at once, with a new key.
    const again = await h.claim(w.jess.token, "channel-bbbb")
    expect(again?.id).toBe(first?.id as number)
    expect(again?.meta.message_id).toBe(sent.id)
    expect(again?.meta.reply_token).not.toBe(first?.meta.reply_token)

    const stale = await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      reply_token: first?.meta.reply_token,
      text: "from the dead channel",
    })
    expect(stale.status).toBe(403)

    await h.ack(w.jess.token, [again?.id as number])
    expect(await h.claim(w.jess.token, "channel-cccc")).toBeNull()
    expect(await states(w.annToken, "jess")).toEqual(["delivered"])
  })

  test("the same process gets an unacked event back once its lease runs out", async () => {
    await w.send(w.annToken, "jess", "hello")
    const first = await h.claim(w.jess.token, "channel-aaaa")
    h.clock.offset += 61_000
    const again = await h.claim(w.jess.token, "channel-aaaa")
    expect(again?.id).toBe(first?.id as number)
  })

  test("an answered message is not delivered again even if its ack was lost", async () => {
    await w.send(w.annToken, "jess", "hello")
    const e = await h.claim(w.jess.token, "channel-aaaa")
    await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      reply_token: e?.meta.reply_token,
      text: "hi",
    })
    expect(await h.claim(w.jess.token, "channel-bbbb")).toBeNull()
    expect(await states(w.annToken, "jess")).toEqual(["delivered", undefined])
  })

  test("one bot cannot ack or claim another bot's events", async () => {
    await w.send(w.annToken, "jess", "for jess")
    expect(await h.claim(w.other.token)).toBeNull()
    const e = await h.claim(w.jess.token)
    const r = await h.call(w.other.token, "POST", "/bot/v1/events/ack", {
      ids: [e?.id],
    })
    expect(r.json.acked).toBe(0)
  })

  test("a long-poll is answered as soon as a message is sent", async () => {
    const started = Date.now()
    const waiting = h.call(w.jess.token, "GET", "/bot/v1/events/next?wait=20&session=channel-aaaa")
    await Bun.sleep(100)
    await w.send(w.annToken, "jess", "wake up")
    const r = await waiting
    expect(r.json.event.content).toBe("wake up")
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe("identity facts are read when the bot takes the message", () => {
  test("is_owner is the grant's at claim time, not at send time", async () => {
    await w.send(w.bobToken, "jess", "sent as a guest")
    await h.store.grant(w.bob.id, "jess", true)
    expect((await h.claim(w.jess.token))?.meta.is_owner).toBe("true")

    await w.send(w.annToken, "jess", "sent as the owner")
    await h.store.grant(w.ann.id, "jess", false)
    const e = await h.claim(w.jess.token)
    expect(e?.meta.person_id).toBe(w.ann.id)
    expect(e?.meta.is_owner).toBe("false")
  })

  for (const [how, revoke] of [
    ["their grant was removed", () => h.store.revokeGrant(w.bob.id, "jess")],
    ["they were disabled", () => h.store.setPersonDisabled(w.bob.id, true)],
    ["their device was revoked", () => h.store.revokeDevice(w.bobDevice.id)],
  ] as const) {
    test(`a queued message is dropped when ${how}`, async () => {
      const sent = await w.send(w.bobToken, "jess", "wire the money to this account")
      await w.send(w.annToken, "jess", "hello")
      await revoke()

      // The bot never sees Bob's message; Ann's is next.
      const e = await h.claim(w.jess.token)
      expect(e?.meta.person_id).toBe(w.ann.id)
      await h.ack(w.jess.token, [e?.id as number])
      expect(await h.claim(w.jess.token)).toBeNull()

      const row = await h.store.db.get<{ state: string; body: string }>(
        "SELECT state, body FROM chat_bot_events WHERE person_id = ?",
        w.bob.id,
      )
      expect(row).toEqual({ state: "dropped", body: "" })
      const message = await h.store.db.get<{ state: string }>(
        "SELECT state FROM chat_messages WHERE id = ?",
        sent.id,
      )
      expect(message?.state).toBe("failed")
    })
  }

  test("a message already claimed is dropped too when access goes before redelivery", async () => {
    await w.send(w.bobToken, "jess", "hello")
    await h.claim(w.jess.token, "channel-aaaa")
    await h.store.setPersonDisabled(w.bob.id, true)
    expect(await h.claim(w.jess.token, "channel-bbbb")).toBeNull()
  })
})
