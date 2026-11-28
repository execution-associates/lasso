import { describe, expect, it } from "vitest"
import { foldSdkEvents } from "./sdk.ts"

const stream = (event: unknown, parent: string | null = null) => ({
  type: "stream_event",
  event,
  parent_tool_use_id: parent,
})

describe("an SDK agent's live turn", () => {
  it("grows text, thinking and a tool call's input delta by delta, and ends with the whole message", () => {
    const events = [
      stream({ type: "message_start" }),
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
    expect(foldSdkEvents([], events)).toEqual([
      { kind: "thinking", text: "Hmm" },
      { kind: "text", text: "Hello" },
      { kind: "tool", text: '{"command":', name: "Bash" },
    ])
    expect(
      foldSdkEvents(foldSdkEvents([], events), [{ type: "assistant", parent_tool_use_id: null }]),
    ).toEqual([])
  })

  it("picks up where the last read stopped", () => {
    const first = foldSdkEvents(
      [],
      [
        stream({ type: "content_block_start", content_block: { type: "text", text: "" } }),
        stream({ type: "content_block_delta", delta: { type: "text_delta", text: "a" } }),
      ],
    )
    expect(
      foldSdkEvents(first, [
        stream({ type: "content_block_delta", delta: { type: "text_delta", text: "b" } }),
      ]),
    ).toEqual([{ kind: "text", text: "ab" }])
  })
})
