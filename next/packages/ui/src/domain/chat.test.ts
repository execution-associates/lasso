import { describe, expect, it } from "vitest"
import { blocked } from "./fleet.fixtures.ts"
import { type Terminal, waiting } from "./fleet.ts"
import { ask, at, epoch, message, thread } from "./chat.fixtures.ts"
import {
  presenceOf,
  stateOfMessage,
  streamEventOf,
  threadsOf,
  undoable,
  withAsk,
  withMessage,
  withOpenAsks,
  withoutPending,
} from "./chat.ts"

const names = (terminals: ReadonlyArray<Terminal>, asks: Parameters<typeof waiting>[0]["asks"]) =>
  waiting({ terminals, asks }).map((one) =>
    one.kind === "ask" ? one.ask.id : one.kind === "agent" ? one.terminal.address : one.bot.name,
  )

describe("the Needs you queue", () => {
  it("orders asks and agent questions together, the longest wait first", () => {
    expect(
      names(
        [blocked("t-late", epoch + 300_000, "answer: Ship? (Yes · No)"), blocked("t-early", epoch)],
        [ask("a-mid", 120), ask("a-last", 600)],
      ),
    ).toEqual(["t-early", "a-mid", "t-late", "a-last"])
  })

  it("puts money, people and permission asks first within the same minute", () => {
    expect(
      names(
        [blocked("t1", epoch + 2_000)],
        [
          ask("plain", 1),
          ask("money", 50, { category: "money" }),
          ask("people", 40, { category: "people" }),
          ask("permission", 30, { category: "permission" }),
        ],
      ),
    ).toEqual(["permission", "people", "money", "plain", "t1"])
  })

  it("never lets a pressing ask jump an older minute", () => {
    expect(names([blocked("old", epoch)], [ask("money", 61, { category: "money" })])).toEqual([
      "old",
      "money",
    ])
  })

  it("holds only open asks", () => {
    expect(names([], [ask("gone", 1, { state: "dropped", reopen_until: at(90) })])).toEqual([])
  })
})

describe("the asks lasso holds", () => {
  it("takes a newer revision and ignores an older one", () => {
    const open = ask("a", 1, { revision: 3 })
    expect(withAsk([open], ask("a", 1, { revision: 2, question: "Older?" }), epoch)).toEqual([open])
    expect(
      withAsk([open], ask("a", 1, { revision: 4, question: "Newer?" }), epoch)[0]?.question,
    ).toBe("Newer?")
  })

  it("lets go of an answered ask and keeps a dropped one while its undo runs", () => {
    const dropped = ask("a", 1, { state: "dropped", revision: 2, reopen_until: at(60) })
    expect(withAsk([ask("a", 1)], ask("a", 1, { state: "answered", revision: 2 }), epoch)).toEqual(
      [],
    )
    expect(withAsk([ask("a", 1)], dropped, epoch + 10_000)).toEqual([dropped])
    expect(withAsk([ask("a", 1)], dropped, epoch + 61_000)).toEqual([])
    expect(undoable(ask("a", 1, { state: "dropped" }), epoch)).toBe(false)
  })

  it("keeps a dropped ask through a reading of the open ones, until its undo is over", () => {
    const dropped = ask("d", 1, { state: "dropped", reopen_until: at(60) })
    const open = ask("o", 2)
    expect(withOpenAsks([dropped, ask("stale", 0)], [open], epoch + 30_000)).toEqual([
      open,
      dropped,
    ])
    expect(withOpenAsks([dropped], [open], epoch + 90_000)).toEqual([open])
  })
})

describe("the stream", () => {
  it("reads each event lasso uses by its name", () => {
    expect(streamEventOf("message", JSON.stringify(message("m1", 1)))).toEqual({
      type: "message",
      message: message("m1", 1),
    })
    expect(streamEventOf("ask", JSON.stringify({ ask: ask("a", 1) }))?.type).toBe("ask")
    expect(streamEventOf("hello", JSON.stringify({ events_cursor: "7" }))).toEqual({
      type: "hello",
    })
    expect(
      streamEventOf("bot_presence", JSON.stringify({ bot: "stub", bot_id: "b", connected: true })),
    ).toEqual({ type: "bot_presence", bot: "stub", connected: true })
  })

  it("skips what makes no sense", () => {
    expect(streamEventOf("message", "{")).toBeUndefined()
    expect(streamEventOf("ask", JSON.stringify({ ask: { id: 1 } }))).toBeUndefined()
    expect(streamEventOf("attachment_removed", "{}")).toBeUndefined()
  })
})

describe("threads and messages", () => {
  it("lists a bot's threads, the one last written in first; its main thread is its session, not one of them", () => {
    const threads = [
      thread("old", { created_at: at(10) }),
      thread("new", { created_at: at(20) }),
      thread("main", { kind: "main", created_at: at(0) }),
      thread("other-bot", { bot: "clem" }),
      thread("archived", { archived: true }),
    ]
    expect(threadsOf(threads, "stub", {}).map((one) => one.id)).toEqual(["new", "old"])
    expect(threadsOf(threads, "stub", { old: epoch + 99_000 }).map((one) => one.id)).toEqual([
      "old",
      "new",
    ])
  })

  it("says what became of a message the person sent", () => {
    const sent = message("m1", 1, { role: "person", state: "delivered" })
    expect(stateOfMessage(sent, [sent])).toBe("delivered")
    expect(stateOfMessage(sent, [sent, message("m2", 2, { in_reply_to: "m1", done: false })])).toBe(
      "delivered",
    )
    expect(stateOfMessage(sent, [sent, message("m2", 2, { in_reply_to: "m1" })])).toBe("answered")
    expect(stateOfMessage(message("m3", 3), [])).toBeNull()
  })

  it("never holds a message twice, and drops what was on its way once it arrives", () => {
    const first = message("m1", 1, { role: "person", client_id: "c1", state: "queued" })
    const again = { ...first, state: "delivered" as const }
    expect(withMessage([first], again)).toEqual([again])
    expect(withMessage([first], message("m2", 2)).map((one) => one.id)).toEqual(["m1", "m2"])
    expect(
      withoutPending(
        [
          { clientId: "c1", text: "a" },
          { clientId: "c2", text: "b" },
        ],
        first,
      ),
    ).toEqual([{ clientId: "c2", text: "b" }])
  })

  it("says whether a bot's channel is there", () => {
    expect(presenceOf({ name: "stub", connected: true }, epoch)).toBe("connected")
    expect(
      presenceOf({ name: "stub", connected: false, last_seen_at: at(0) }, epoch + 185_000),
    ).toBe("last seen 3m ago")
    expect(presenceOf({ name: "stub", connected: false }, epoch)).toBe("never connected")
  })
})
