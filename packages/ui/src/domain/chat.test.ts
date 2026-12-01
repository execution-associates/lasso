import { describe, expect, it } from "vitest"
import { blocked } from "./fleet.fixtures.ts"
import { type Terminal, waiting } from "./fleet.ts"
import { ask, at, epoch, message, thread } from "./chat.fixtures.ts"
import {
  closedWords,
  doneAsk,
  nowThreads,
  presenceOf,
  stateOfMessage,
  streamEventOf,
  threadItems,
  threadsOf,
  type Thread,
  undoable,
  withAsk,
  withClosedAsk,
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

describe("settled asks", () => {
  it("say how they ended, the bot's note after", () => {
    expect(
      closedWords(
        ask("a1", 1, {
          bot: "jessica",
          state: "withdrawn",
          resolution: "Superseded: see the draft.",
        }),
      ),
    ).toBe("Withdrawn by jessica · Superseded: see the draft.")
    expect(
      closedWords(
        ask("a2", 1, {
          bot: "",
          state: "withdrawn",
          agent: { address: "t7", title: "Sweep old agents", source: "tool" },
        }),
      ),
    ).toBe("Withdrawn by Sweep old agents")
    expect(
      closedWords(ask("a3", 1, { state: "answered", answer: { choice: "y", label: "Yes" } })),
    ).toBe("Answered · Yes")
    expect(closedWords(ask("a4", 1, { state: "dropped" }))).toBe("Dismissed")
    expect(closedWords(ask("a5", 1, { state: "expired" }))).toBe("Expired")
  })

  it("join the closed ones when they close and leave when opened again; approvals and dialogs stay out of Done", () => {
    const open = ask("a1", 1)
    const closed = withClosedAsk([], { ...open, state: "withdrawn" })
    expect(closed.map((one) => one.state)).toEqual(["withdrawn"])
    expect(withClosedAsk(closed, { ...open, state: "open", revision: 2 })).toEqual([])
    expect(doneAsk(ask("p1", 1, { state: "answered", category: "permission" }))).toBe(false)
    expect(
      doneAsk(
        ask("h1", 1, {
          state: "withdrawn",
          agent: { address: "t7", title: "x", source: "hook" },
        }),
      ),
    ).toBe(false)
    expect(doneAsk(ask("a2", 1, { state: "expired" }))).toBe(true)
    expect(doneAsk(open)).toBe(false)
  })

  it("sit in their thread: in their message's place, else where they ended; an open one last", () => {
    const order = (
      complete: boolean,
      messages = [
        message("m1", 10),
        message("m2", 20, { ask_id: "carried" }),
        message("m3", 30, { ask_id: "carried" }),
        message("m4", 40),
      ],
    ) => {
      const { items, trailing } = threadItems(
        messages,
        [
          ask("carried", 15, { state: "withdrawn", closed_at: at(50) }),
          ask("early", 1, { state: "expired", closed_at: at(5) }),
          ask("between", 1, { state: "answered", closed_at: at(35) }),
          ask("late", 1, { state: "dropped", closed_at: at(60) }),
          ask("open", 1),
        ],
        complete,
      )
      return [
        ...items.map((one) => (one.kind === "ask" ? `ask:${one.ask.id}` : one.message.id)),
        ...trailing.map((one) => `open:${one.id}`),
      ]
    }
    expect(order(true)).toEqual([
      "ask:early",
      "m1",
      "ask:carried",
      // A later message carrying it is the bot's own words.
      "m3",
      "ask:between",
      "m4",
      "ask:late",
      "open:open",
    ])
    // With older pages unread, one that ended before the first loaded message waits for its page.
    expect(order(false)).not.toContain("ask:early")
  })
})

describe("nowThreads", () => {
  const opened = (id: string, at: string, more: Partial<Thread> = {}): Thread => ({
    id,
    bot: "exa",
    kind: "thread",
    title: id,
    archived: false,
    created_at: at,
    ...more,
  })
  const threads = [
    opened("old", "2026-11-01T00:00:00Z"),
    opened("main", "2026-11-29T00:00:00Z", { kind: "main" }),
    opened("gone", "2026-11-29T00:00:00Z", { archived: true }),
    opened("new", "2026-11-28T00:00:00Z", { bot: "stub" }),
    opened("mid", "2026-11-15T00:00:00Z"),
    opened("deleted", "2026-11-30T00:00:00Z", { bot: "slowpoke" }),
  ]
  const bots = ["exa", "stub"]

  it("lists every bot's open threads, newest first, without main, archived or gone bots' ones", () => {
    const { threads: open, shown, more } = nowThreads(threads, bots, false)
    expect(open.map((one) => one.id)).toEqual(["new", "mid", "old"])
    expect(shown).toEqual(open)
    expect(more).toBe(0)
  })

  it("shows the newest few until all are asked for", () => {
    expect(nowThreads(threads, bots, false, 2)).toMatchObject({ more: 1 })
    expect(nowThreads(threads, bots, false, 2).shown.map((one) => one.id)).toEqual(["new", "mid"])
    expect(nowThreads(threads, bots, true, 2)).toMatchObject({ more: 0 })
  })
})
