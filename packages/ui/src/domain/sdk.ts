// An agent's turn as it streams (read_sdk_stream): an Agent SDK agent's
// partial messages, or Claude Code's through throne's tap, folded into the
// blocks of the reply being written, text and thinking growing delta by
// delta, a tool call's input as it builds up. The finished conversation is
// the transcript's; this is only the message under way.
//
// The stream arrives in bursts, a poll's worth at a time, so its text is
// revealed word by word at a pace that drains each burst by the next one
// (`shown`). A block gives way to the transcript only once the transcript
// holds that very block of that very message (`onScreen`), so nothing
// vanishes between the stream's end and the transcript's read.
import { Schema } from "effect"
import { ClaudeEfforts, TapMeta } from "./session.ts"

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
  /** Its message's id, as the transcript's records carry it. */
  message: Schema.NullOr(Schema.String),
  /** It ended whole: it stays until the transcript has it. */
  done: Schema.Boolean,
  /** How much of its text blocks, in order, is revealed. */
  shown: Schema.Number,
  /** The session it is of: a live reply belongs to one conversation. */
  session: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /**
   * What the turn was asked, while its transcript is not written yet: an omp
   * session writes the person's prompt with the reply, at the reply's end.
   */
  prompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** What its latest turn asked for, as the tap saw it: model, effort, window. */
  meta: Schema.optionalKey(Schema.NullOr(TapMeta)),
  /** What Claude Code's settings start each model on. */
  efforts: Schema.optionalKey(Schema.NullOr(ClaudeEfforts)),
})
export type SdkLive = typeof SdkLive.Type

export const emptyLive: SdkLive = {
  next: 0,
  busy: false,
  error: null,
  blocks: [],
  message: null,
  done: false,
  shown: 0,
  prompt: null,
}

interface StreamEvent {
  readonly type: string
  readonly index?: number
  readonly message?: { readonly id?: string }
  readonly content_block?: { readonly type: string; readonly name?: string; readonly text?: string }
  readonly delta?: {
    readonly type: string
    readonly text?: string
    readonly thinking?: string
    readonly partial_json?: string
  }
}

type Folded = Pick<SdkLive, "blocks" | "message" | "done">

/** The stream's messages folded into the live reply. */
export function foldSdkEvents(live: Folded, events: ReadonlyArray<unknown>): Folded {
  let blocks = [...live.blocks]
  let message = live.message
  let done = live.done
  for (const raw of events) {
    const one = raw as {
      readonly type?: string
      readonly parent_tool_use_id?: string | null
      readonly message?: { readonly id?: string }
      readonly event?: StreamEvent
    }
    // The message is whole: the transcript takes it over, block by block, as it reads it.
    if (one.type === "assistant" && !one.parent_tool_use_id) {
      done = true
      message ??= one.message?.id ?? null
      continue
    }
    // The turn is over: a reply it cut short is dropped, a whole one stays for the transcript.
    if (one.type === "result") {
      if (!done) {
        blocks = []
        message = null
      }
      continue
    }
    if (one.type !== "stream_event" || one.parent_tool_use_id) continue
    const event = one.event
    if (!event) continue
    if (event.type === "message_start") {
      blocks = []
      message = event.message?.id ?? null
      done = false
    } else if (event.type === "content_block_start" && event.content_block) {
      const block = event.content_block
      blocks.push(
        block.type === "tool_use"
          ? { kind: "tool", text: "", name: block.name ?? "tool" }
          : block.type === "thinking"
            ? { kind: "thinking", text: "" }
            : { kind: "text", text: block.text ?? "" },
      )
    } else if (event.type === "content_block_delta" && event.delta) {
      const last = blocks.at(-1)
      if (!last) continue
      const add = event.delta.text ?? event.delta.thinking ?? event.delta.partial_json ?? ""
      blocks[blocks.length - 1] = { ...last, text: last.text + add }
    }
  }
  return { blocks, message, done }
}

/** What the transcript says of a message, as the chat reads it. */
export interface Said {
  readonly kind: string
  readonly text?: string
  readonly message?: string
}

const toolKinds: ReadonlySet<string> = new Set(["tool", "todos", "task", "spawn"])

/**
 * Which of the live blocks the transcript already holds: a text or thinking
 * block the transcript has word for word (or as the whole message the live
 * one is the start of), a tool call by its place among the message's calls.
 */
export function heldBlocks(live: SdkLive, said: ReadonlyArray<Said>): ReadonlyArray<boolean> {
  const mine = live.message === null ? [] : said.filter((one) => one.message === live.message)
  // omp writes every block of a message in one record. Claude Code may
  // still be writing later blocks even after the stream says it is done.
  if (mine.length > 0 && (live.message?.startsWith("omp:") || (!live.busy && live.done))) {
    return live.blocks.map(() => true)
  }
  let tools = mine.filter((one) => toolKinds.has(one.kind)).length
  const held = live.blocks.map((block) => {
    if (block.kind === "tool") return tools-- > 0
    const text = block.text.trim()
    // An empty block is never drawn: the transcript leaves it out too.
    if (text === "") return true
    return mine.some((one) => one.kind === block.kind && (one.text ?? "").trim() === text)
  })
  // The transcript is written in order: a block before one it holds is its too.
  let later = false
  for (let index = held.length - 1; index >= 0; index--) {
    if (later) held[index] = true
    else if (held[index] && live.blocks[index]!.text.trim() !== "") later = true
  }
  return held
}

/** How often the next words come out (ms), and in how many steps a poll's worth (500 ms) is all out. */
export const revealEvery = 33
export const revealSteps = 15

/** The text blocks' length, in order: what `shown` counts toward. */
export const textLength = (blocks: ReadonlyArray<LiveBlock>) =>
  blocks.reduce((sum, block) => sum + (block.kind === "text" ? block.text.length : 0), 0)

/**
 * `shown` one step on: a word at least, and enough that what is waiting is
 * all out in `steps` more steps, by when the next poll has brought more. A
 * block the transcript holds counts as shown, so the next starts at once.
 */
export function revealStep(live: SdkLive, held: ReadonlyArray<boolean>, steps: number): number {
  let shown = live.shown
  let at = 0
  live.blocks.forEach((block, index) => {
    if (block.kind !== "text") return
    at += block.text.length
    if (held[index]) shown = Math.max(shown, at)
  })
  const text = live.blocks
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("")
  if (shown >= text.length) return text.length
  const want = shown + Math.ceil((text.length - shown) / steps)
  // To the end of the word it lands in, and the space after it.
  const space = /\s/g
  space.lastIndex = Math.max(want, shown + 1)
  const found = space.exec(text)
  return found ? found.index + 1 : text.length
}

/** A live block as drawn: its text so far, or nothing yet. */
export interface ShownBlock {
  readonly index: number
  readonly block: LiveBlock
  readonly text: string
}

/**
 * What the live turn's prompt said, while the transcript does not hold it
 * yet: an omp session writes the person's prompt with the reply, at the
 * reply's end, so until then only the stream has it. Once the message is
 * read, or the newest prompt read is these words, the transcript's is shown.
 */
export function livePrompt(live: SdkLive, said: ReadonlyArray<Said>): string | undefined {
  const prompt = live.prompt?.trim() ?? ""
  if (prompt === "") return undefined
  if (live.message !== null && said.some((one) => one.message === live.message)) return undefined
  const newest = said.findLast((one) => one.kind === "user")
  const sameWords =
    newest !== undefined &&
    (newest.text ?? "").replace(/\s+/g, " ").trim() === prompt.replace(/\s+/g, " ").trim()
  return sameWords ? undefined : prompt
}

/**
 * The live blocks to draw: those the transcript does not hold yet, text cut
 * to what is revealed, and nothing after a text block still being revealed.
 */
export function onScreen(live: SdkLive, said: ReadonlyArray<Said>): ReadonlyArray<ShownBlock> {
  const held = heldBlocks(live, said)
  const out: Array<ShownBlock> = []
  let left = live.shown
  for (const [index, block] of live.blocks.entries()) {
    if (block.kind !== "text") {
      if (!held[index]) out.push({ index, block, text: block.text })
      continue
    }
    const length = block.text.length
    const visible = block.text.slice(0, Math.max(0, left))
    left -= length
    if (held[index]) continue
    if (visible.trim() !== "") out.push({ index, block, text: visible })
    if (visible.length < length) break
  }
  return out
}
