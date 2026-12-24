// The translation between Anthropic's Messages API and OpenAI's Responses API,
// as ChatGPT's Codex backend takes it: a request going out (always streamed,
// nothing stored), and its stream coming back as Anthropic's events, or
// gathered into one message for a caller that did not ask to stream.
import { createHash } from "node:crypto"
import type { ProviderModel } from "@throne/protocol"
import { type Failure, failureFor, isObject, type Json, list } from "./anthropic.ts"
import { estimateTokens, reasoningEffort, type StreamEvent, type Usage } from "./openai.ts"

const str = (value: unknown): string => (typeof value === "string" ? value : "")
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

const blocksOf = (content: unknown): ReadonlyArray<Json> =>
  typeof content === "string"
    ? content === ""
      ? []
      : [{ type: "text", text: content }]
    : list(content).filter(isObject)

// ------------------------------------------------------------- reasoning

/**
 * A Codex model's reasoning comes back encrypted, to be sent again with the
 * next turn. It rides in the thinking block's signature, marked so that only
 * the same model gets it back; the gateway's own prefix keeps every other
 * provider from being sent it.
 */
const reasoningPrefix = "lasso-llm:codex:"

export const reasoningSignature = (model: string, encrypted: string): string =>
  `${reasoningPrefix}${Buffer.from(JSON.stringify({ m: model, e: encrypted })).toString("base64url")}`

export function reasoningFrom(signature: unknown, model: string): string | undefined {
  if (typeof signature !== "string" || !signature.startsWith(reasoningPrefix)) return undefined
  try {
    const held: unknown = JSON.parse(
      Buffer.from(signature.slice(reasoningPrefix.length), "base64url").toString("utf8"),
    )
    return isObject(held) && held.m === model && str(held.e) !== "" ? str(held.e) : undefined
  } catch {
    return undefined
  }
}

// ----------------------------------------------------------- tool names

const nameOk = /^[a-zA-Z0-9_.-]{1,64}$/

/**
 * A tool name as the backend takes it: as it is when valid, else each
 * character it refuses as "_", cut short, and a hash of the whole after it,
 * so the same name always comes out the same and two never collide.
 */
export function codexToolName(name: string): string {
  if (nameOk.test(name)) return name
  const safe = name.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 55)
  return `${safe}_${createHash("sha256").update(name).digest("hex").slice(0, 8)}`
}

// --------------------------------------------------------------- request

const billingLine = /^x-anthropic-billing-header:/

const systemText = (system: unknown): string =>
  blocksOf(system)
    .filter((block) => block.type === "text")
    .map((block) => str(block.text))
    .filter((text) => text !== "" && !billingLine.test(text))
    .join("\n\n")

const developer = (text: string): Json => ({
  type: "message",
  role: "developer",
  content: [{ type: "input_text", text }],
})

const imageOf = (source: unknown): Json | undefined => {
  if (!isObject(source)) return undefined
  if (source.type === "url" && str(source.url) !== "") {
    return { type: "input_image", image_url: str(source.url) }
  }
  if (source.type === "base64" && str(source.data) !== "") {
    const media = str(source.media_type) || "image/png"
    return { type: "input_image", image_url: `data:${media};base64,${str(source.data)}` }
  }
  return undefined
}

/** A user turn: tool results as their calls' outputs, then what the person said. */
function userItems(content: unknown): Array<Json> {
  const out: Array<Json> = []
  const parts: Array<Json> = []
  for (const block of blocksOf(content)) {
    if (block.type === "text") {
      if (str(block.text) !== "") parts.push({ type: "input_text", text: str(block.text) })
    } else if (block.type === "image") {
      const image = imageOf(block.source)
      if (image) parts.push(image)
    } else if (block.type === "document") {
      const source = isObject(block.source) ? block.source : {}
      const text = source.type === "text" ? str(source.data) : ""
      parts.push({
        type: "input_text",
        text: text === "" ? "[a document this model cannot read]" : text,
      })
    } else if (block.type === "tool_result") {
      const texts: Array<string> = []
      const images: Array<Json> = []
      for (const inner of blocksOf(block.content)) {
        if (inner.type === "text") texts.push(str(inner.text))
        else if (inner.type === "image") {
          const image = imageOf(inner.source)
          if (image) images.push(image)
        }
      }
      // An output is text, so a result's images follow in the user's message.
      if (images.length > 0) {
        texts.push(images.length === 1 ? "[the image follows]" : "[the images follow]")
        parts.push(...images)
      }
      const text = texts.join("\n")
      out.push({
        type: "function_call_output",
        call_id: str(block.tool_use_id),
        output: `${block.is_error === true ? "Error: " : ""}${text === "" ? "(no output)" : text}`,
      })
    }
  }
  if (parts.length > 0) out.push({ type: "message", role: "user", content: parts })
  return out
}

/** An assistant turn, block by block: its reasoning back to the model that wrote it. */
function assistantItems(content: unknown, model: string): Array<Json> {
  const out: Array<Json> = []
  let text = ""
  const flush = () => {
    if (text === "") return
    out.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] })
    text = ""
  }
  for (const block of blocksOf(content)) {
    if (block.type === "text") text += str(block.text)
    else if (block.type === "thinking") {
      const encrypted = reasoningFrom(block.signature, model)
      if (encrypted === undefined) continue
      flush()
      const summary = str(block.thinking)
      out.push({
        type: "reasoning",
        summary: summary === "" ? [] : [{ type: "summary_text", text: summary }],
        encrypted_content: encrypted,
      })
    } else if (block.type === "tool_use") {
      flush()
      out.push({
        type: "function_call",
        call_id: str(block.id),
        name: codexToolName(str(block.name)),
        arguments: JSON.stringify(block.input ?? {}),
      })
    }
  }
  flush()
  return out
}

/** GPT-6.2 and later read top-level instructions after the input, so theirs go first in it. */
export function instructionsInInput(model: string): boolean {
  const found = /^gpt-(\d+)(?:\.(\d+))?(?:$|-)/.exec(model.toLowerCase())
  if (!found) return false
  const major = Number(found[1])
  const minor = Number(found[2] ?? 0)
  return major > 6 || (major === 6 && minor >= 2)
}

export interface ResponsesRequest {
  readonly body: Json
  /** Names the conversation: its cached prompt is found by it. */
  readonly cacheKey: string | undefined
  /** Each tool name changed for the backend, back to the client's. */
  readonly names: ReadonlyMap<string, string>
}

/**
 * An Anthropic Messages request as the Responses request Codex CLI would
 * send: Codex's instructions for the model, the client's own system prompt
 * as a developer message, the conversation as items, function tools not
 * held to strict schemas, reasoning with its encrypted content kept. What
 * the backend refuses (`max_output_tokens`, sampling, `previous_response_id`)
 * is left out.
 */
export function toResponsesRequest(
  body: Json,
  model: ProviderModel,
  instructions: string,
): ResponsesRequest {
  const system = systemText(body.system)
  const input: Array<Json> = []
  for (const message of list(body.messages)) {
    if (!isObject(message)) continue
    if (message.role === "assistant") input.push(...assistantItems(message.content, model.id))
    else if (message.role === "system") {
      const text = systemText(message.content)
      if (text !== "") input.push(developer(text))
    } else input.push(...userItems(message.content))
  }

  // The same for every turn of a conversation: how it starts.
  let cacheKey: string | undefined
  const firstUser = input.findIndex((item) => item.role === "user")
  if (firstUser !== -1) {
    cacheKey = createHash("sha256")
      .update(system)
      .update(JSON.stringify(input.slice(0, firstUser + 1)))
      .digest("hex")
  }

  const lead: Array<Json> = []
  let topLevel = instructions
  if (instructions !== "" && instructionsInInput(model.id)) {
    lead.push(developer(instructions))
    topLevel = ""
  }
  if (system !== "") lead.push(developer(system))

  const names = new Map<string, string>()
  const tools = list(body.tools)
    .filter(isObject)
    .filter((tool) => str(tool.name) !== "" && isObject(tool.input_schema))
    .map((tool) => {
      const name = codexToolName(str(tool.name))
      if (name !== str(tool.name)) names.set(name, str(tool.name))
      return {
        type: "function",
        name,
        ...(str(tool.description) === "" ? {} : { description: str(tool.description) }),
        parameters: tool.input_schema,
        // Codex sends every function tool so; strict mode refuses many schemas.
        strict: false,
      }
    })
  const choice = isObject(body.tool_choice) ? body.tool_choice : {}

  const out: Json = {
    model: model.id,
    ...(topLevel === "" ? {} : { instructions: topLevel }),
    input: [...lead, ...input],
    tools,
    tool_choice: "auto",
    parallel_tool_calls: choice.disable_parallel_tool_use !== true,
    store: false,
    stream: true,
    include: ["reasoning.encrypted_content"],
    text: { verbosity: "medium" },
    ...(cacheKey === undefined ? {} : { prompt_cache_key: cacheKey }),
  }
  const effort = reasoningEffort(body, model)
  out.reasoning = { ...(effort === undefined ? {} : { effort }), summary: "auto" }
  return { body: out, cacheKey, names }
}

// ---------------------------------------------------------------- errors

const inWords = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.ceil((seconds % 3600) / 60)
  return hours > 0 ? `${hours}h ${minutes}m` : `${Math.max(1, minutes)}m`
}

/** The backend's error object, out of whichever shape it used. */
const errorOf = (body: unknown): Json => {
  let value: unknown = body
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return { message: value }
    }
  }
  if (!isObject(value)) return {}
  if (isObject(value.error)) return value.error
  if (isObject(value.detail)) return value.detail
  return value
}

/**
 * A refusal from the Codex backend as Claude Code reads it: a used-up
 * allowance says so and when it comes back, a plan without Codex says that,
 * and a refused login says to sign in to Codex again.
 */
export function codexFailure(status: number, body: unknown, retryAfter?: string | null): Failure {
  const error = errorOf(body)
  const code = `${str(error.type)} ${str(error.code)}`
  if (
    /usage_limit_reached/.test(code) ||
    (status === 429 && /usage limit/i.test(str(error.message)))
  ) {
    const resets = num(error.resets_in_seconds)
    return {
      status: 429,
      type: "rate_limit_error",
      message: `the ChatGPT plan's Codex allowance is used up${resets === undefined ? "" : `; it comes back in ${inWords(resets)}`}`,
      ...(resets === undefined
        ? retryAfter
          ? { retryAfter }
          : {}
        : { retryAfter: String(Math.ceil(resets)) }),
    }
  }
  if (/usage_not_included/.test(code)) {
    return {
      status: 403,
      type: "permission_error",
      message: "this ChatGPT plan does not include Codex",
    }
  }
  if (status === 401) {
    return {
      status: 502,
      type: "authentication_error",
      message: "ChatGPT refused Codex's login; sign in to Codex again",
    }
  }
  return failureFor("codex", status, body, retryAfter)
}

/** An error the backend sent inside its stream. */
const streamFailureOf = (error: unknown): { type: string; message: string } => {
  const found = errorOf({ error })
  const code = `${str(found.type)} ${str(found.code)}`
  if (/usage_limit_reached|usage_not_included/.test(code)) {
    const failure = codexFailure(429, { error: found })
    return { type: failure.type, message: failure.message }
  }
  const said = str(found.message).replace(/\s+/g, " ").trim().slice(0, 400)
  const detail = said === "" ? "" : `: ${said}`
  if (/context[ _-]?(length|window)|too long|maximum context/i.test(`${code} ${said}`)) {
    return { type: "invalid_request_error", message: `prompt is too long${detail}` }
  }
  if (/rate[ _-]?limit|too many requests/i.test(`${code} ${said}`)) {
    return { type: "rate_limit_error", message: `codex is rate limiting throne${detail}` }
  }
  return { type: "overloaded_error", message: `codex failed while answering${detail}` }
}

// ---------------------------------------------------------------- stream

export interface ResponsesContext {
  /** The id the client asked for, `codex/<model>`, which the answer names. */
  readonly model: string
  /** The model as the backend knows it, which its reasoning is kept for. */
  readonly backendModel: string
  readonly inputEstimate: number
  readonly names: ReadonlyMap<string, string>
}

const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`

interface Item {
  kind: "reasoning" | "message" | "call" | "other"
  /** Text held until the item's block is open. */
  held: string
  id: string
  name: string
  streamed: boolean
  state: "waiting" | "open" | "closed"
}

/**
 * Turns a Responses stream into Anthropic's event sequence. Feed it each
 * event; it answers the events to send. One block is open at a time; an
 * item whose deltas arrive while another is open is held and sent when it is
 * done, so interleaved items never corrupt each other.
 */
export class ResponsesStream {
  private index = 0
  private open: { kind: "thinking" | "text" | "tool"; index: number; item?: Item } | undefined
  private readonly items = new Map<string, Item>()
  private calledTool = false
  private stop: string | undefined
  private chars = 0
  private settled = false
  private completed = false
  usage: Usage | undefined
  failed: string | undefined

  constructor(private readonly context: ResponsesContext) {}

  start(): Array<StreamEvent> {
    return [
      {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: newId("msg"),
            type: "message",
            role: "assistant",
            model: this.context.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
      },
    ]
  }

  private keyOf(data: Json): string {
    const id = str(data.item_id) || (isObject(data.item) ? str(data.item.id) : "")
    const at = num(data.output_index)
    return at !== undefined ? `#${at}` : id !== "" ? id : "#0"
  }

  private item(data: Json, kind?: Item["kind"]): Item {
    const key = this.keyOf(data)
    let item = this.items.get(key)
    if (!item) {
      item = {
        kind: kind ?? "other",
        held: "",
        id: "",
        name: "",
        streamed: false,
        state: "waiting",
      }
      this.items.set(key, item)
    } else if (kind && item.kind === "other") item.kind = kind
    return item
  }

  push(name: string | undefined, chunk: unknown): Array<StreamEvent> {
    if (this.settled || !isObject(chunk)) return []
    const type = str(chunk.type) || str(name)
    if (type === "error" || type === "response.error") {
      const failure = streamFailureOf(chunk.error ?? chunk)
      return this.fail(failure.type, failure.message)
    }
    if (type === "response.failed") {
      const response = isObject(chunk.response) ? chunk.response : {}
      const failure = streamFailureOf(response.error ?? {})
      return this.fail(failure.type, failure.message)
    }
    if (type === "response.completed" || type === "response.incomplete") {
      const response = isObject(chunk.response) ? chunk.response : {}
      this.takeUsage(response.usage)
      const reason = isObject(response.incomplete_details)
        ? str(response.incomplete_details.reason)
        : ""
      if (reason === "max_output_tokens") this.stop = "max_tokens"
      else if (reason === "content_filter") this.stop = "refusal"
      this.completed = true
      return []
    }
    if (type === "response.output_item.added") {
      const added = isObject(chunk.item) ? chunk.item : {}
      const kind =
        added.type === "reasoning"
          ? "reasoning"
          : added.type === "function_call"
            ? "call"
            : added.type === "message"
              ? "message"
              : "other"
      const item = this.item(chunk, kind)
      if (kind === "call") {
        item.id = str(added.call_id) || str(added.id)
        const said = str(added.name)
        item.name = this.context.names.get(said) ?? said
        if (this.open === undefined || this.open.kind !== "tool") return this.openTool(item)
      }
      return []
    }
    if (
      type === "response.reasoning_summary_text.delta" ||
      type === "response.reasoning_text.delta"
    ) {
      return this.text(this.item(chunk, "reasoning"), "thinking", str(chunk.delta))
    }
    if (type === "response.reasoning_summary_part.added") {
      const item = this.item(chunk, "reasoning")
      // Parts of one summary read as paragraphs.
      return item.streamed ? this.text(item, "thinking", "\n\n") : []
    }
    if (type === "response.output_text.delta") {
      return this.text(this.item(chunk, "message"), "text", str(chunk.delta))
    }
    if (type === "response.function_call_arguments.delta") {
      const item = this.item(chunk, "call")
      const delta = str(chunk.delta)
      if (delta === "") return []
      item.streamed = true
      if (item.state === "open") {
        this.chars += delta.length
        return [this.delta({ type: "input_json_delta", partial_json: delta })]
      }
      item.held += delta
      return []
    }
    if (type === "response.output_item.done") {
      const done = isObject(chunk.item) ? chunk.item : {}
      const item = this.item(chunk)
      if (done.type === "reasoning") return this.reasoningDone(item, done)
      if (done.type === "function_call") return this.callDone(item, done)
      if (done.type === "message" && this.open?.item === item) return this.close()
      return []
    }
    return []
  }

  private takeUsage(usage: unknown): void {
    if (!isObject(usage)) return
    const input = num(usage.input_tokens)
    const output = num(usage.output_tokens)
    if (input === undefined && output === undefined) return
    const details = isObject(usage.input_tokens_details) ? usage.input_tokens_details : {}
    const cached = num(details.cached_tokens) ?? 0
    this.usage = {
      input_tokens: Math.max(0, (input ?? 0) - cached),
      output_tokens: output ?? 0,
      cache_read_input_tokens: cached,
      cache_creation_input_tokens: 0,
    }
  }

  private text(item: Item, kind: "thinking" | "text", delta: string): Array<StreamEvent> {
    if (delta === "") return []
    if (this.open?.item !== item && this.open?.kind === "tool") {
      // A tool's block is open: this waits for it.
      item.held += delta
      item.streamed = true
      return []
    }
    const out = this.open?.item === item ? [] : this.openBlock(kind, item)
    item.streamed = true
    this.chars += delta.length
    out.push(
      this.delta(
        kind === "thinking"
          ? { type: "thinking_delta", thinking: delta }
          : { type: "text_delta", text: delta },
      ),
    )
    return out
  }

  private reasoningDone(item: Item, done: Json): Array<StreamEvent> {
    const encrypted = str(done.encrypted_content)
    const out: Array<StreamEvent> = []
    if (this.open?.item !== item) {
      const summary =
        item.held !== ""
          ? item.held
          : list(done.summary)
              .filter(isObject)
              .map((part) => str(part.text))
              .join("\n\n")
      // Nothing to show and nothing to keep: no block.
      if (summary === "" && encrypted === "") return []
      out.push(...this.openBlock("thinking", item))
      item.held = ""
      if (summary !== "") {
        this.chars += summary.length
        out.push(this.delta({ type: "thinking_delta", thinking: summary }))
      }
    }
    out.push(
      this.delta({
        type: "signature_delta",
        signature: reasoningSignature(this.context.backendModel, encrypted),
      }),
    )
    out.push(...this.closeBlock())
    item.state = "closed"
    return out
  }

  private callDone(item: Item, done: Json): Array<StreamEvent> {
    if (item.id === "") item.id = str(done.call_id) || str(done.id) || newId("toolu")
    if (item.name === "") {
      const said = str(done.name)
      item.name = this.context.names.get(said) ?? said
    }
    if (item.name === "") return []
    const out: Array<StreamEvent> = []
    if (item.state === "waiting") out.push(...this.openTool(item))
    if (!item.streamed) {
      const args = str(done.arguments)
      if (args !== "") {
        this.chars += args.length
        out.push(this.delta({ type: "input_json_delta", partial_json: args }))
      }
      item.streamed = true
    }
    out.push(...this.close())
    return out
  }

  /** The stream is over: `completed` said so, or it was cut short, which is an error. */
  end(): Array<StreamEvent> {
    if (this.settled) return []
    if (!this.completed) {
      return this.fail("overloaded_error", "codex's answer ended before it was complete")
    }
    const out = this.close()
    // Anything still held (an item whose block never got its turn) goes now.
    for (const item of this.items.values()) {
      if (item.state !== "waiting" || item.held === "") continue
      if (item.kind === "call" && item.name !== "") {
        out.push(...this.openTool(item), ...this.close())
      } else if (item.kind === "message") {
        out.push(...this.openBlock("text", item))
        out.push(this.delta({ type: "text_delta", text: item.held }))
        item.held = ""
        out.push(...this.close())
      }
    }
    this.settled = true
    const usage = this.usage ?? {
      input_tokens: this.context.inputEstimate,
      output_tokens: estimateTokens(this.chars),
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    }
    this.usage = usage
    out.push(
      {
        event: "message_delta",
        data: {
          type: "message_delta",
          delta: {
            stop_reason: this.stop ?? (this.calledTool ? "tool_use" : "end_turn"),
            stop_sequence: null,
          },
          usage,
        },
      },
      { event: "message_stop", data: { type: "message_stop" } },
    )
    return out
  }

  fail(type: string, message: string): Array<StreamEvent> {
    if (this.settled) return []
    this.settled = true
    this.failed = type
    return [{ event: "error", data: { type: "error", error: { type, message } } }]
  }

  private delta(delta: Json): StreamEvent {
    return {
      event: "content_block_delta",
      data: { type: "content_block_delta", index: this.open?.index ?? 0, delta },
    }
  }

  private closeBlock(): Array<StreamEvent> {
    const open = this.open
    if (!open) return []
    if (open.item) open.item.state = "closed"
    this.open = undefined
    return [
      { event: "content_block_stop", data: { type: "content_block_stop", index: open.index } },
    ]
  }

  /** Closes the open block; thinking that got no signature from its item gets an empty one. */
  private close(): Array<StreamEvent> {
    const open = this.open
    if (!open) return []
    const out: Array<StreamEvent> = []
    if (open.kind === "thinking") {
      out.push(
        this.delta({
          type: "signature_delta",
          signature: reasoningSignature(this.context.backendModel, ""),
        }),
      )
    }
    out.push(...this.closeBlock())
    return out
  }

  private openBlock(kind: "thinking" | "text", item: Item): Array<StreamEvent> {
    const out = this.close()
    this.open = { kind, index: this.index++, item }
    item.state = "open"
    out.push({
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: this.open.index,
        content_block:
          kind === "thinking"
            ? { type: "thinking", thinking: "", signature: "" }
            : { type: "text", text: "" },
      },
    })
    if (item.held !== "") {
      out.push(
        this.delta(
          kind === "thinking"
            ? { type: "thinking_delta", thinking: item.held }
            : { type: "text_delta", text: item.held },
        ),
      )
      this.chars += item.held.length
      item.held = ""
    }
    return out
  }

  private openTool(item: Item): Array<StreamEvent> {
    if (item.id === "" || item.name === "") return []
    const out = this.close()
    this.open = { kind: "tool", index: this.index++, item }
    item.state = "open"
    this.calledTool = true
    out.push({
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: this.open.index,
        content_block: { type: "tool_use", id: item.id, name: item.name, input: {} },
      },
    })
    if (item.held !== "") {
      out.push(this.delta({ type: "input_json_delta", partial_json: item.held }))
      this.chars += item.held.length
      item.held = ""
    }
    return out
  }
}

/** Anthropic's stream events gathered into the one message they describe. */
export function gatherMessage(events: ReadonlyArray<StreamEvent>): Json | { error: Json } {
  let message: Json = {}
  const blocks: Array<Json> = []
  const json = new Map<number, string>()
  for (const { data } of events) {
    if (data.type === "error") return { error: isObject(data.error) ? data.error : {} }
    if (data.type === "message_start" && isObject(data.message)) message = { ...data.message }
    else if (data.type === "content_block_start" && isObject(data.content_block)) {
      blocks[num(data.index) ?? blocks.length] = { ...data.content_block }
    } else if (data.type === "content_block_delta" && isObject(data.delta)) {
      const at = num(data.index) ?? 0
      const block = blocks[at]
      const delta = data.delta
      if (!block) continue
      if (delta.type === "text_delta") block.text = str(block.text) + str(delta.text)
      else if (delta.type === "thinking_delta")
        block.thinking = str(block.thinking) + str(delta.thinking)
      else if (delta.type === "signature_delta") block.signature = str(delta.signature)
      else if (delta.type === "input_json_delta")
        json.set(at, (json.get(at) ?? "") + str(delta.partial_json))
    } else if (data.type === "message_delta") {
      if (isObject(data.delta)) message.stop_reason = data.delta.stop_reason ?? null
      if (isObject(data.usage)) message.usage = data.usage
    }
  }
  for (const [at, text] of json) {
    const block = blocks[at]
    if (!block) continue
    try {
      const parsed: unknown = JSON.parse(text === "" ? "{}" : text)
      block.input = isObject(parsed) ? parsed : {}
    } catch {
      block.input = {}
    }
  }
  return { ...message, content: blocks.filter(Boolean), stop_sequence: null }
}
