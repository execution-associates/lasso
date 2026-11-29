import { describe, expect, it } from "vitest"
import { bot, terminal } from "./fleet.fixtures.ts"
import { busyWithOf, channelOf, stallMs, threadActivity, turnStartOf } from "./botActivity.ts"

const t0 = Date.parse("2026-11-29T09:52:04.000Z")
const iso = (ms: number) => new Date(t0 + ms).toISOString()

const delivery = (ms: number, attrs: string, text = "render the schema") => ({
  type: "user",
  isMeta: true,
  timestamp: iso(ms),
  origin: { kind: "channel", server: "lasso-chat" },
  message: { role: "user", content: `<channel ${attrs}>\n${text}\n</channel>` },
})
const toolUse = (ms: number, id: string, name: string, input: unknown) => ({
  type: "assistant",
  timestamp: iso(ms),
  message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
})
const toolResult = (ms: number, id: string, output: string) => ({
  type: "user",
  timestamp: iso(ms),
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: output }] },
})

const here =
  'source="lasso-chat" event="message" thread_id="t_here" thread_kind="thread" thread_title="Reladraw schema"'
const other =
  'source="lasso-chat" event="message" thread_id="t_other" thread_kind="thread" thread_title="Invoices &amp; bills"'

const records = [
  delivery(0, here),
  toolUse(5_000, "a", "Bash", { command: "rg -n reladraw ~/.claude/projects" }),
  toolResult(9_000, "a", "found 3"),
  toolUse(12_000, "b", "mcp__lasso__read_agent", {}),
]

const jessica = (state: string, statusMs: number, fields = {}) =>
  bot(
    "jessica",
    "t7d",
    terminal("t7d", { status: { state, kind: null, msg: null }, statusMs, ...fields }),
  )

describe("a bot's activity on a thread", () => {
  it("reads a channel tag's attributes, entities decoded", () => {
    expect(channelOf(`<channel ${other}>\nhi`)?.attrs.thread_title).toBe("Invoices & bills")
    expect(channelOf("plain words")).toBeUndefined()
  })

  it("finds the turn's start: the newest delivery, or what was typed", () => {
    expect(turnStartOf(records)?.channel?.attrs.thread_id).toBe("t_here")
    const typed = [
      ...records,
      { type: "user", timestamp: iso(20_000), message: { content: "status?" } },
    ]
    expect(turnStartOf(typed)).toEqual({ index: 4, at: t0 + 20_000 })
    expect(busyWithOf(turnStartOf(typed))).toBe("its session")
  })

  it("is nothing while herdr-core says the bot is idle or done", () => {
    for (const state of ["idle", "done"])
      expect(
        threadActivity({
          terminal: jessica(state, t0),
          records,
          thread: "t_here",
          now: t0 + 20_000,
        }),
      ).toBeNull()
    expect(threadActivity({ terminal: undefined, records, thread: "t_here", now: t0 })).toBeNull()
  })

  it("works on this thread: since its delivery, the turn's tools, last written at the newest record", () => {
    const seen = threadActivity({
      terminal: jessica("working", t0 + 1_000),
      records,
      thread: "t_here",
      now: t0 + 60_000,
    })
    expect(seen?.state).toBe("working")
    if (seen?.state !== "working") return
    expect(seen.since).toBe(t0)
    expect(seen.quietSince).toBe(t0 + 12_000)
    expect(seen.work.map((event) => event.name)).toEqual(["Bash", "mcp__lasso__read_agent"])
  })

  it("says stalled once nothing was written for more than three minutes", () => {
    const seen = threadActivity({
      terminal: jessica("working", t0 + 1_000),
      records,
      thread: "t_here",
      now: t0 + 12_000 + stallMs + 1,
    })
    expect(seen?.state).toBe("stalled")
  })

  it("never calls a bot stuck while only its backgrounded shell runs", () => {
    const seen = threadActivity({
      terminal: jessica("working", t0 + 1_000, {
        status: { state: "working", kind: null, msg: "1 shell still running" },
      }),
      records,
      thread: "t_here",
      now: t0 + 12_000 + stallMs + 1,
    })
    expect(seen?.state).toBe("working")
  })

  it("waits for the person on a dialog, with the dialog's question", () => {
    const seen = threadActivity({
      terminal: bot(
        "jessica",
        "t7d",
        terminal("t7d", {
          status: { state: "blocked", kind: "question", msg: "answer: Send it now? (Yes · No)" },
          statusMs: t0 + 30_000,
        }),
      ),
      records,
      thread: "t_here",
      now: t0 + 40_000,
    })
    expect(seen).toEqual({ state: "blocked", since: t0, waiting: "Send it now?" })
  })

  it("is busy elsewhere on another thread's word, a job, or another channel", () => {
    const busy = (start: object) =>
      threadActivity({
        terminal: jessica("working", t0),
        records: [start],
        thread: "t_here",
        now: t0 + 1_000,
      })
    expect(busy(delivery(0, other))).toEqual({
      state: "elsewhere",
      busyWith: "“Invoices & bills”",
    })
    expect(
      busy(delivery(0, 'source="lasso-chat" event="job" job="morning-brief" thread_id="t_job"')),
    ).toEqual({ state: "elsewhere", busyWith: "the job “morning-brief”" })
    expect(busy(delivery(0, 'source="triage-channel" type="message"'))).toEqual({
      state: "elsewhere",
      busyWith: "a triage message",
    })
  })

  it("a thread's message as Claude Code wrote jessica's delivery is this thread's working row", () => {
    // The record jessica's session holds for "draft a text with both images…" (2026-11-29).
    const record = {
      parentUuid: "15496aec-5f5c-486c-a4a2-bfd48559a264",
      isSidechain: false,
      promptId: "927ce603-d52c-4852-be9b-4e3d41055cef",
      type: "user",
      message: {
        role: "user",
        content:
          '<channel source="lasso-chat" event="message" event_id="41" person_id="u_q4utLWjDFKWnr_e1" person="stephan" is_owner="true" thread_id="t_tfAl0eQYftkiIeyP" thread_kind="thread" thread_title="Reladraw Schema Rendering Before Lasso Migration" message_id="m_lz2Y6YZ37SQNIRmQ" reply_token="prt_x" sent_at="2026-11-29T10:44:10.076Z">\ndraft a text with both images and notes on what we want to change and why\n</channel>',
      },
      isMeta: true,
      uuid: "815c6fcd-da69-44ec-831e-373e99fdd185",
      timestamp: iso(0),
      origin: { kind: "channel", server: "lasso-chat" },
      promptSource: "system",
      turnOrigin: "peer",
    }
    const seen = threadActivity({
      terminal: jessica("working", t0 + 1_000),
      records: [
        record,
        { type: "system", subtype: "turn_duration", timestamp: iso(500) },
        {
          type: "user",
          isMeta: true,
          timestamp: iso(600),
          message: { content: "<system-reminder>x</system-reminder>" },
        },
        toolUse(5_000, "a", "Bash", { command: "ls" }),
      ],
      thread: "t_tfAl0eQYftkiIeyP",
      now: t0 + 30_000,
    })
    expect(seen?.state).toBe("working")
    if (seen?.state !== "working") return
    expect(seen.since).toBe(t0)
    expect(seen.work.map((event) => event.name)).toEqual(["Bash"])
  })

  it("an origin it cannot tell is the working row, never busy elsewhere", () => {
    const unknown = (records: ReadonlyArray<unknown>) =>
      threadActivity({
        terminal: jessica("working", t0 + 1_000),
        records,
        thread: "t_here",
        now: t0 + 30_000,
      })
    // Nothing read (a session not read yet, or one the server could not read).
    const none = unknown([])
    expect(none?.state).toBe("working")
    if (none?.state !== "working") return
    expect(none.since).toBe(t0 + 1_000)
    expect(none.work).toEqual([])
    // A turn longer than the page read: its start is not among the records.
    const long = unknown([toolUse(5_000, "a", "Bash", { command: "ls" })])
    expect(long?.state).toBe("working")
    if (long?.state !== "working") return
    expect(long.work).toEqual([])
    expect(long.quietSince).toBe(t0 + 5_000)
    // A delivery that names no thread, or no source.
    expect(unknown([delivery(0, 'source="lasso-chat" event="message"')])?.state).toBe("working")
    expect(unknown([delivery(0, 'event="message"')])?.state).toBe("working")
  })
})
