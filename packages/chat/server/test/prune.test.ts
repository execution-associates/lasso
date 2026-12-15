/** Old finished records are deleted by the loop holder; nothing open or said is. */
import { afterEach, describe, expect, test } from "bun:test"
import { type Harness, harness, world } from "./helpers.ts"

const DAY = 24 * 60 * 60 * 1000
let h: Harness
afterEach(() => h.close())

const count = async (table: string, where = "1 = 1") =>
  (
    (await h.store.db.get(`SELECT COUNT(*) AS n FROM chat_${table} WHERE ${where}`)) as {
      n: number
    }
  ).n

async function history(w: Awaited<ReturnType<typeof world>>) {
  await w.send(w.annToken, "jess", "an old message")
  const e = await h.claim(w.jess.token)
  await h.call(w.jess.token, "POST", "/bot/v1/reply", {
    reply_token: e?.meta.reply_token,
    text: "an old reply",
  })
  const ask = (body: Record<string, unknown> = {}) =>
    h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "Old?", ...body })
  const answered = (await ask()).json.ask_id
  await h.call(w.annToken, "POST", `/v1/asks/${answered}/answer`, { other: "yes" })
  const stillOpen = (await ask({ question: "Still waiting?" })).json.ask_id
  return { answered, stillOpen }
}

describe("pruning", () => {
  test("after 30 days the stream log and closed asks go; open asks and messages stay", async () => {
    h = await harness()
    const w = await world(h)
    const { answered, stillOpen } = await history(w)
    expect(await count("events")).toBeGreaterThan(3)

    h.clock.offset += 29 * DAY
    await h.runner.tick()
    expect(await count("asks")).toBe(2)
    expect(await count("events")).toBeGreaterThan(3)

    h.clock.offset += 2 * DAY
    await h.runner.tick()
    expect(await count("events", "type <> 'bot_presence'")).toBe(0)
    expect(await count("bot_events", "state IN ('acked', 'dropped')")).toBe(0)
    expect((await h.call(w.annToken, "GET", `/v1/asks/${answered}`)).status).toBe(404)
    // What is still waiting on someone is never pruned, however old.
    expect((await h.call(w.annToken, "GET", `/v1/asks/${stillOpen}`)).json.ask.state).toBe("open")
    expect(await count("bot_events", "kind = 'ask_answered' AND state = 'queued'")).toBe(1)
    // Nor is anything that was said.
    const kept = await h.call(w.annToken, "GET", "/v1/bots/jess/messages")
    expect(kept.json.messages.map((m: any) => m.text)).toEqual(["an old message", "an old reply"])
    // The answer the bot never took names an ask that is gone: it is dropped, not delivered broken.
    expect(await h.claim(w.jess.token)).toBeNull()
  })

  test("the age is configurable, and 0 keeps everything", async () => {
    h = await harness({ retentionMs: 2 * DAY })
    let w = await world(h)
    const first = await history(w)
    h.clock.offset += 3 * DAY
    await h.runner.tick()
    expect((await h.call(w.annToken, "GET", `/v1/asks/${first.answered}`)).status).toBe(404)
    await h.close()

    h = await harness({ retentionMs: 0 })
    w = await world(h)
    const second = await history(w)
    h.clock.offset += 400 * DAY
    await h.runner.tick()
    expect((await h.call(w.annToken, "GET", `/v1/asks/${second.answered}`)).json.ask.state).toBe(
      "answered",
    )
  })

  test("only the loop holder prunes, and not at every pass", async () => {
    h = await harness({ retentionMs: DAY })
    const w = await world(h)
    await history(w)
    h.clock.offset += 2 * DAY
    // Another process holds the lock: this one's pass does nothing.
    await h.store.acquireLock("runner", "someone-else", 60_000)
    expect(await h.runner.tick()).toBe(false)
    expect(await count("asks")).toBe(2)
    await h.store.releaseLock("runner", "someone-else")
    expect(await h.runner.tick()).toBe(true)
    expect(await count("asks")).toBe(1)

    // The next look is an hour on, not five seconds on.
    const again = await history(w)
    await h.store.db.run(
      "UPDATE chat_asks SET closed_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
      again.answered,
    )
    h.clock.offset += 10_000
    await h.runner.tick()
    expect((await h.call(w.annToken, "GET", `/v1/asks/${again.answered}`)).status).toBe(200)
    h.clock.offset += 60 * 60_000
    await h.runner.tick()
    expect((await h.call(w.annToken, "GET", `/v1/asks/${again.answered}`)).status).toBe(404)
  })
})
