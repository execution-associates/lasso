// An Agent SDK agent's turn as it streams (read_sdk_stream): the SDK's partial
// messages folded into the blocks of the reply being written, text and
// thinking growing delta by delta, a tool call's input as it builds up. The
// finished conversation is the transcript's; this is only the turn under way,
// dropped once its message is whole.
import { Schema } from "effect"

export const LiveBlock = Schema.Struct({
  kind: Schema.Literals(["text", "thinking", "tool"]),
  text: Schema.String,
  /** A tool call's tool. */
  name: Schema.optionalKey(Schema.String),
})
export type LiveBlock = typeof LiveBlock.Type

export const SdkLive = Schema.Struct({
  /** Where the next read starts. */
  next: Schema.Number,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The main agent's reply under way (a subagent's own stream is not drawn here). */
  blocks: Schema.Array(LiveBlock),
})
export type SdkLive = typeof SdkLive.Type

export const emptyLive: SdkLive = { next: 0, busy: false, error: null, blocks: [] }

interface StreamEvent {
  readonly type: string
  readonly index?: number
  readonly content_block?: { readonly type: string; readonly name?: string; readonly text?: string }
  readonly delta?: {
    readonly type: string
    readonly text?: string
    readonly thinking?: string
    readonly partial_json?: string
  }
}

/** The SDK's messages folded into the live reply. */
export function foldSdkEvents(
  blocks: ReadonlyArray<LiveBlock>,
  events: ReadonlyArray<unknown>,
): ReadonlyArray<LiveBlock> {
  let out = [...blocks]
  for (const raw of events) {
    const message = raw as {
      readonly type?: string
      readonly parent_tool_use_id?: string | null
      readonly event?: StreamEvent
    }
    // A whole assistant message (or the turn's end) is the transcript's now.
    if (message.type === "assistant" && !message.parent_tool_use_id) {
      out = []
      continue
    }
    if (message.type === "result") {
      out = []
      continue
    }
    if (message.type !== "stream_event" || message.parent_tool_use_id) continue
    const event = message.event
    if (!event) continue
    if (event.type === "message_start") out = []
    else if (event.type === "content_block_start" && event.content_block) {
      const block = event.content_block
      out.push(
        block.type === "tool_use"
          ? { kind: "tool", text: "", name: block.name ?? "tool" }
          : block.type === "thinking"
            ? { kind: "thinking", text: "" }
            : { kind: "text", text: block.text ?? "" },
      )
    } else if (event.type === "content_block_delta" && event.delta) {
      const last = out.at(-1)
      if (!last) continue
      const add = event.delta.text ?? event.delta.thinking ?? event.delta.partial_json ?? ""
      out[out.length - 1] = { ...last, text: last.text + add }
    }
  }
  return out
}
