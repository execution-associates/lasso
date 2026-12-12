import { describe, expect, it } from "vitest"
import { emptyLive, foldSdkEvents, livePrompt, onScreen, revealStep, type SdkLive } from "./sdk.ts"

const stream = (event: unknown, parent: string | null = null) => ({
  type: "stream_event",
  event,
  parent_tool_use_id: parent,
})

const none = { blocks: [], message: null, done: false }

describe("an agent's live turn", () => {
  it("grows text, thinking and a tool call's input delta by delta, and stays whole once the message ends", () => {
    const events = [
      stream({ type: "message_start", message: { id: "m1" } }),
      stream({ type: "content_block_start", index: 0, content_block: { type: "thinking" } }),
      stream({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Hmm" } }),
      stream({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } }),
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: "lo" } }),
      stream({
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", name: "Bash" },
      }),
      stream({
        type: "content_block_delta",
        delta: { type: "input_json_delta", partial_json: '{"command":' },
      }),
      // A subagent's own stream stays out.
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: "nope" } }, "t1"),
    ]
    const live = foldSdkEvents(none, events)
    expect(live).toEqual({
      blocks: [
        { kind: "thinking", text: "Hmm" },
        { kind: "text", text: "Hello" },
        { kind: "tool", text: '{"command":', name: "Bash" },
      ],
      message: "m1",
      done: false,
    })
    // Whole, it waits for the transcript rather than vanishing.
    const whole = foldSdkEvents(live, [{ type: "assistant", parent_tool_use_id: null }])
    expect(whole.done).toBe(true)
    expect(whole.blocks).toEqual(live.blocks)
    // The turn's end keeps a whole message, and drops one cut short.
    expect(foldSdkEvents(whole, [{ type: "result" }]).blocks).toEqual(live.blocks)
    expect(foldSdkEvents(live, [{ type: "result" }]).blocks).toEqual([])
  })

  it("picks up where the last read stopped", () => {
    const first = foldSdkEvents(none, [
      stream({ type: "content_block_start", content_block: { type: "text", text: "" } }),
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: "a" } }),
    ])
    expect(
      foldSdkEvents(first, [
        stream({ type: "content_block_delta", delta: { type: "text_delta", text: "b" } }),
      ]).blocks,
    ).toEqual([{ kind: "text", text: "ab" }])
  })
})

const liveOf = (blocks: SdkLive["blocks"], more: Partial<SdkLive> = {}): SdkLive => ({
  ...emptyLive,
  busy: true,
  message: "m1",
  blocks,
  ...more,
})

describe("revealing a live reply", () => {
  it("comes out a word at a time, all of a burst within the steps given", () => {
    const live = liveOf([{ kind: "text", text: "one two three four five six" }])
    let shown = 0
    const seen: Array<string> = []
    for (let step = 0; step < 5 && shown < 27; step++) {
      shown = revealStep({ ...live, shown }, [false], 5)
      seen.push(onScreen({ ...live, shown }, [])[0]!.text)
    }
    expect(shown).toBe(27)
    // Every step ends on a word's end.
    for (const text of seen.slice(0, -1)) expect(text.endsWith(" ")).toBe(true)
    expect(seen.length).toBeGreaterThan(1)
  })

  it("draws nothing after a text block still coming out", () => {
    const live = liveOf(
      [
        { kind: "text", text: "Looking now. " },
        { kind: "tool", text: "{}", name: "Bash" },
      ],
      { shown: 5 },
    )
    expect(onScreen(live, []).map((one) => one.text)).toEqual(["Looki"])
    expect(onScreen({ ...live, shown: 13 }, []).map((one) => one.block.kind)).toEqual([
      "text",
      "tool",
    ])
  })

  it("gives each block way only once the transcript holds that block of that message", () => {
    const live = liveOf(
      [
        { kind: "thinking", text: "Hmm" },
        { kind: "text", text: "All done." },
      ],
      { shown: 9, done: true },
    )
    // Not read yet: still drawn, so nothing vanishes in between.
    expect(onScreen(live, []).length).toBe(2)
    // Another message's words are not this one's.
    expect(onScreen(live, [{ kind: "text", text: "All done.", message: "m0" }]).length).toBe(2)
    // The text read: it and the thinking before it are the transcript's now.
    expect(onScreen(live, [{ kind: "text", text: "All done.", message: "m1" }])).toEqual([])
  })

  it("lets the transcript have a held block's words at once, so the next starts", () => {
    const live = liveOf([
      { kind: "text", text: "First. " },
      { kind: "text", text: "Second" },
    ])
    expect(revealStep(live, [true, false], 100)).toBeGreaterThan(7)
  })

  it("gives way to a transcript that has the whole message the stream had in part", () => {
    // omp writes a message whole at its end: the live text is its start, not another copy.
    const live = liveOf([{ kind: "text", text: "All do" }], { shown: 6, message: "omp:1" })
    expect(onScreen(live, [{ kind: "text", text: "All done.", message: "omp:1" }])).toEqual([])
    // Several live blocks, one persisted text: still that message, still the transcript's.
    const split = liveOf(
      [
        { kind: "text", text: "Hi" },
        { kind: "text", text: "there" },
      ],
      { shown: 8, done: true, message: "omp:1" },
    )
    expect(onScreen(split, [{ kind: "text", text: "Hi there", message: "omp:1" }])).toEqual([])
  })

  it("keeps a partial reply the transcript does not have, and another message's words", () => {
    const live = liveOf([{ kind: "text", text: "Checking" }], { shown: 8 })
    expect(onScreen(live, [{ kind: "text", text: "All done.", message: "m1" }])).toHaveLength(1)
    expect(onScreen(live, [{ kind: "text", text: "Checking", message: "m0" }])).toHaveLength(1)
  })
})

describe("the prompt a live turn showed first", () => {
  const live = (more: Partial<SdkLive> = {}) => ({
    ...emptyLive,
    busy: true,
    message: "omp:1",
    prompt: "Fix  the\nlogin",
    ...more,
  })

  it("is shown until the transcript has those words", () => {
    expect(livePrompt(live(), [])).toBe("Fix  the\nlogin")
    expect(
      livePrompt(live(), [{ kind: "user", text: "Fix the login", message: "omp:0" }]),
    ).toBeUndefined()
  })

  it("gives way once the message it asked for is read", () => {
    expect(
      livePrompt(live({ done: true }), [{ kind: "text", text: "On it.", message: "omp:1" }]),
    ).toBeUndefined()
  })

  it("stays for another turn's words, and is absent with none", () => {
    expect(livePrompt(live(), [{ kind: "user", text: "Something else" }])).toBe("Fix  the\nlogin")
    expect(livePrompt(live({ prompt: null }), [])).toBeUndefined()
    expect(livePrompt(live({ prompt: "  \n " }), [])).toBeUndefined()
  })
})
