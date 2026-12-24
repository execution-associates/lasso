// The translation between Anthropic's Messages API and OpenAI's chat
// completions, both ways: a request going out, an answer coming back whole,
// and an answer coming back as a stream.
import type { ProviderModel } from "@throne/protocol"
import { isObject, type Json, list, streamFailure } from "./anthropic.ts"

const str = (value: unknown): string => (typeof value === "string" ? value : "")
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

/** Content as blocks, whether it came as a string or a list. */
const blocksOf = (content: unknown): ReadonlyArray<Json> =>
  typeof content === "string"
    ? content === ""
      ? []
      : [{ type: "text", text: content }]
    : list(content).filter(isObject)

// ---------------------------------------------------------------- request

/** Claude Code's own accounting line, which is not part of the prompt. */
const billingLine = /^x-anthropic-billing-header:/

const systemText = (system: unknown): string =>
  blocksOf(system)
    .filter((block) => block.type === "text")
    .map((block) => str(block.text))
    .filter((text) => text !== "" && !billingLine.test(text))
    .join("\n\n")

const imagePart = (source: unknown): Json | undefined => {
  if (!isObject(source)) return undefined
  if (source.type === "url" && str(source.url) !== "") {
    return { type: "image_url", image_url: { url: str(source.url) } }
  }
  if (source.type === "base64" && str(source.data) !== "") {
    const media = str(source.media_type) || "image/png"
    return { type: "image_url", image_url: { url: `data:${media};base64,${str(source.data)}` } }
  }
  return undefined
}

const documentPart = (block: Json): Json => {
  const source = isObject(block.source) ? block.source : {}
  const text = source.type === "text" ? str(source.data) : ""
  return { type: "text", text: text === "" ? "[a document this model cannot read]" : text }
}

/** A user turn: tool results first, as `tool` messages, then what the person said. */
const userMessages = (content: unknown): Array<Json> => {
  const out: Array<Json> = []
  const parts: Array<Json> = []
  for (const block of blocksOf(content)) {
    if (block.type === "text") {
      if (str(block.text) !== "") parts.push({ type: "text", text: str(block.text) })
    } else if (block.type === "image") {
      const image = imagePart(block.source)
      if (image) parts.push(image)
    } else if (block.type === "document") {
      parts.push(documentPart(block))
    } else if (block.type === "tool_result") {
      const texts: Array<string> = []
      const images: Array<Json> = []
      for (const inner of blocksOf(block.content)) {
        if (inner.type === "text") texts.push(str(inner.text))
        else if (inner.type === "image") {
          const image = imagePart(inner.source)
          if (image) images.push(image)
        }
      }
      // A tool message holds text only, so a result's images follow in the user turn.
      if (images.length > 0) {
        texts.push(images.length === 1 ? "[the image follows]" : "[the images follow]")
        parts.push(...images)
      }
      const text = texts.join("\n")
      out.push({
        role: "tool",
        tool_call_id: str(block.tool_use_id),
        content: `${block.is_error === true ? "Error: " : ""}${text === "" ? "(no output)" : text}`,
      })
    }
  }
  if (parts.length > 0) {
    out.push({
      role: "user",
      content: parts.every((part) => part.type === "text")
        ? parts.map((part) => str(part.text)).join("\n")
        : parts,
    })
  }
  return out
}

/**
 * An assistant turn. Thinking goes back only to the model that wrote it, and
 * only when that model reasons: such a model wants its reasoning returned
 * between tool calls. Everything else that is not text or a tool call is left out.
 */
const assistantMessages = (content: unknown, signature: string, fold: boolean): Array<Json> => {
  let text = ""
  let reasoning = ""
  const calls: Array<Json> = []
  for (const block of blocksOf(content)) {
    if (block.type === "text") text += str(block.text)
    else if (block.type === "thinking") {
      if (fold && block.signature === signature) reasoning += str(block.thinking)
    } else if (block.type === "tool_use") {
      calls.push({
        id: str(block.id),
        type: "function",
        function: { name: str(block.name), arguments: JSON.stringify(block.input ?? {}) },
      })
    }
  }
  if (text === "" && calls.length === 0) return []
  return [
    {
      role: "assistant",
      content: text === "" ? null : text,
      ...(calls.length > 0 ? { tool_calls: calls } : {}),
      ...(reasoning === "" ? {} : { reasoning_content: reasoning }),
    },
  ]
}

const scale = ["minimal", "low", "medium", "high", "xhigh", "max"]
const offNames = ["off", "none", "disabled"]

/**
 * The provider's `reasoning_effort` for what the request asked of thinking,
 * chosen only from the efforts the model lists. No thinking asked is the
 * list's off value; on a list without one it is the effort the request names
 * (Claude Code's --effort), else the list's lowest, so the model does not
 * think at its own default, which may be higher. A level the list lacks
 * becomes the nearest it has, the higher of two equally near. A model with no
 * list gets no field.
 */
export function reasoningEffort(body: Json, model: ProviderModel): string | undefined {
  const efforts = model.reasoningEfforts ?? []
  if (efforts.length === 0) return undefined
  const thinking = isObject(body.thinking) ? body.thinking : {}
  const asked = isObject(body.output_config) ? str(body.output_config.effort) : ""
  let want = scale.includes(asked) ? asked : "high"
  if (thinking.type !== "enabled" && thinking.type !== "adaptive") {
    const off = efforts.find((effort) => offNames.includes(effort))
    if (off !== undefined) return off
    if (!scale.includes(asked)) {
      const listed = efforts.filter((effort) => scale.includes(effort))
      return listed.sort((a, b) => scale.indexOf(a) - scale.indexOf(b))[0]
    }
  }
  const budget = num(thinking.budget_tokens)
  if (thinking.type === "enabled" && budget !== undefined) {
    want = budget <= 2048 ? "low" : budget <= 10_000 ? "medium" : budget <= 32_000 ? "high" : "max"
  }
  if (efforts.includes(want)) return want
  const at = scale.indexOf(want)
  let best: string | undefined
  let bestGap = Number.POSITIVE_INFINITY
  for (const effort of efforts) {
    const index = scale.indexOf(effort)
    if (index === -1) continue
    const gap = Math.abs(index - at)
    if (gap < bestGap || (gap === bestGap && best !== undefined && index > scale.indexOf(best))) {
      best = effort
      bestGap = gap
    }
  }
  return best
}

/**
 * An Anthropic Messages request as a chat-completions request for `model`.
 * What the provider cannot take (cache marks, server tools, beta fields,
 * `top_k`, `metadata`) is left out, never refused.
 */
export function toChatRequest(body: Json, model: ProviderModel, signature: string): Json {
  const messages: Array<Json> = []
  const system = systemText(body.system)
  if (system !== "") messages.push({ role: "system", content: system })
  for (const message of list(body.messages)) {
    if (!isObject(message)) continue
    if (message.role === "assistant") {
      messages.push(...assistantMessages(message.content, signature, model.reasoning === true))
    } else if (message.role === "system") {
      // Claude Code puts system text between turns. Before the first turn it is
      // part of the system prompt; later it goes as Claude Code's own reminders
      // do, marked inside a user turn, since many chat APIs take a system
      // message only at the start.
      const text = systemText(message.content)
      if (text === "") continue
      const first = messages[0]
      if (messages.length === 0) messages.push({ role: "system", content: text })
      else if (messages.length === 1 && first?.role === "system") {
        first.content = `${str(first.content)}\n\n${text}`
      } else {
        messages.push({ role: "user", content: `<system-reminder>\n${text}\n</system-reminder>` })
      }
    } else {
      messages.push(...userMessages(message.content))
    }
  }

  const out: Json = { model: model.id, messages }
  const limit = num(body.max_tokens)
  if (limit !== undefined) {
    out.max_tokens =
      model.maxOutputTokens === undefined ? limit : Math.min(limit, model.maxOutputTokens)
  }
  if (num(body.temperature) !== undefined) out.temperature = body.temperature
  if (num(body.top_p) !== undefined) out.top_p = body.top_p
  const stops = list(body.stop_sequences).filter((one) => typeof one === "string" && one !== "")
  if (stops.length > 0) out.stop = stops

  // A server tool has a `type` and no schema; only the client's own tools go on.
  const tools = list(body.tools)
    .filter(isObject)
    .filter((tool) => str(tool.name) !== "" && isObject(tool.input_schema))
    .map((tool) => ({
      type: "function",
      function: {
        name: str(tool.name),
        ...(str(tool.description) === "" ? {} : { description: str(tool.description) }),
        parameters: tool.input_schema,
      },
    }))
  if (tools.length > 0) {
    out.tools = tools
    const choice = isObject(body.tool_choice) ? body.tool_choice : {}
    if (choice.type === "auto") out.tool_choice = "auto"
    else if (choice.type === "any") out.tool_choice = "required"
    else if (choice.type === "none") out.tool_choice = "none"
    else if (
      choice.type === "tool" &&
      tools.some((tool) => tool.function.name === str(choice.name))
    ) {
      out.tool_choice = { type: "function", function: { name: str(choice.name) } }
    }
    if (choice.disable_parallel_tool_use === true) out.parallel_tool_calls = false
  }

  const effort = reasoningEffort(body, model)
  if (effort !== undefined) out.reasoning_effort = effort
  if (body.stream === true) {
    out.stream = true
    out.stream_options = { include_usage: true }
  }
  return out
}

/**
 * The id of a tool result whose call is not in the request, if there is one.
 * Such a request is not a whole conversation: a model given it answers as if
 * nothing had been asked.
 */
export function orphanToolResult(body: Json): string | undefined {
  const called = new Set<string>()
  for (const message of list(body.messages)) {
    if (!isObject(message)) continue
    for (const block of blocksOf(message.content)) {
      if (block.type === "tool_use" || block.type === "server_tool_use") called.add(str(block.id))
      else if (block.type === "tool_result" && !called.has(str(block.tool_use_id))) {
        return str(block.tool_use_id)
      }
    }
  }
  return undefined
}

// ----------------------------------------------------------------- answer

export interface Usage {
  /** Input tokens that were not read from the provider's cache, as Anthropic counts them. */
  readonly input_tokens: number
  readonly output_tokens: number
  readonly cache_read_input_tokens: number
  readonly cache_creation_input_tokens: number
}

/** A provider's usage in Anthropic's terms, or nothing when it gave none. */
export function usageFrom(usage: unknown): Usage | undefined {
  if (!isObject(usage)) return undefined
  const prompt = num(usage.prompt_tokens)
  const completion = num(usage.completion_tokens)
  if (prompt === undefined && completion === undefined) return undefined
  const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {}
  const cached = num(details.cached_tokens) ?? num(usage.prompt_cache_hit_tokens) ?? 0
  return {
    input_tokens: Math.max(0, (prompt ?? 0) - cached),
    output_tokens: completion ?? 0,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
  }
}

/** About how many tokens some text is, for when a provider counts nothing. */
export const estimateTokens = (chars: number): number => Math.ceil(chars / 3.5)

const stopReason = (finish: string | undefined, calledTool: boolean): string => {
  if (finish === "length") return "max_tokens"
  if (finish === "content_filter") return "refusal"
  // Some providers say "stop" after a tool call; the call is what decides.
  if (calledTool || finish === "tool_calls" || finish === "function_call") return "tool_use"
  return "end_turn"
}

const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`

const toolInput = (args: unknown): Json => {
  if (isObject(args)) return args
  try {
    const parsed: unknown = JSON.parse(str(args) === "" ? "{}" : str(args))
    return isObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

const contentText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : list(content)
        .filter(isObject)
        .map((part) => str(part.text))
        .join("")

export interface ChatContext {
  /** The id the client asked for, `<provider>/<model>`, which the answer names. */
  readonly model: string
  readonly signature: string
  /** Used for the input count when the provider reports no usage. */
  readonly inputEstimate: number
}

/** A whole chat completion as an Anthropic message. */
export function fromChatResponse(response: Json, context: ChatContext): Json {
  const choice = list(response.choices).find(isObject) ?? {}
  const message = isObject(choice.message) ? choice.message : {}
  const content: Array<Json> = []
  const reasoning = str(message.reasoning_content) || str(message.reasoning)
  if (reasoning !== "") {
    content.push({ type: "thinking", thinking: reasoning, signature: context.signature })
  }
  const text = contentText(message.content)
  if (text !== "") content.push({ type: "text", text })
  for (const call of list(message.tool_calls).filter(isObject)) {
    const fn = isObject(call.function) ? call.function : {}
    if (str(fn.name) === "") continue
    content.push({
      type: "tool_use",
      id: str(call.id) || newId("toolu"),
      name: str(fn.name),
      input: toolInput(fn.arguments),
    })
  }
  const calledTool = content.some((block) => block.type === "tool_use")
  return {
    id: newId("msg"),
    type: "message",
    role: "assistant",
    model: context.model,
    content,
    stop_reason: stopReason(str(choice.finish_reason) || undefined, calledTool),
    stop_sequence: null,
    usage: usageFrom(response.usage) ?? {
      input_tokens: context.inputEstimate,
      output_tokens: estimateTokens(reasoning.length + text.length),
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  }
}

// ----------------------------------------------------------------- stream

export interface StreamEvent {
  readonly event: string
  readonly data: Json
}

interface ToolCall {
  id: string
  name: string
  /** Argument text held until the call's block is open. */
  held: string
  state: "waiting" | "open" | "closed"
}

/**
 * Turns a chat-completions stream into Anthropic's event sequence. Feed it
 * each chunk; it answers the events to send. Blocks never overlap: one opens,
 * takes its deltas and stops before the next. A tool call's block opens once
 * its id and name are known. The first call streams its arguments as they
 * arrive; a call that starts while another is open is held and sent whole
 * when the stream finishes, so chunks that interleave calls cannot corrupt one.
 */
export class ChatStream {
  private index = 0
  private open: { kind: "thinking" | "text" | "tool"; index: number; call?: ToolCall } | undefined
  private readonly calls = new Map<number, ToolCall>()
  private finish: string | undefined
  private calledTool = false
  private chars = 0
  private settled = false
  /** What the provider counted, or the estimate; set when the stream finishes. */
  usage: Usage | undefined
  /** Set when the stream ended in an `error` event. */
  failed: string | undefined

  constructor(
    private readonly context: ChatContext,
    private readonly provider: string,
  ) {}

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

  push(chunk: unknown): Array<StreamEvent> {
    if (this.settled || !isObject(chunk)) return []
    if (chunk.error !== undefined && chunk.error !== null) {
      const failure = streamFailure(this.provider, chunk.error)
      return this.fail(failure.type, failure.message)
    }
    const usage = usageFrom(chunk.usage)
    if (usage) this.usage = usage
    const choice = list(chunk.choices).find(isObject)
    if (!choice) return []
    const out: Array<StreamEvent> = []
    const delta = isObject(choice.delta) ? choice.delta : {}
    const reasoning = str(delta.reasoning_content) || str(delta.reasoning)
    if (reasoning !== "") {
      out.push(...this.block("thinking"))
      out.push(this.delta({ type: "thinking_delta", thinking: reasoning }))
      this.chars += reasoning.length
    }
    const text = contentText(delta.content)
    if (text !== "") {
      out.push(...this.block("text"))
      out.push(this.delta({ type: "text_delta", text }))
      this.chars += text.length
    }
    const calls = list(delta.tool_calls).filter(isObject)
    for (const call of calls) out.push(...this.toolDelta(call))
    if (typeof choice.finish_reason === "string") this.finish = choice.finish_reason
    return out
  }

  /**
   * The provider's stream is over. `complete` says it ended properly (its
   * `[DONE]`); without that and without a finish reason the answer was cut
   * short, which is an error, not an end of turn.
   */
  end(complete: boolean): Array<StreamEvent> {
    if (this.settled) return []
    if (!complete && this.finish === undefined) {
      return this.fail("overloaded_error", `${this.provider}'s answer ended before it was complete`)
    }
    const out = this.close()
    for (const call of [...this.calls.entries()]
      .toSorted((a, b) => a[0] - b[0])
      .map((one) => one[1])) {
      if (call.state !== "waiting" || call.name === "") continue
      if (call.id === "") call.id = newId("toolu")
      out.push(...this.openTool(call), ...this.close())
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
          delta: { stop_reason: stopReason(this.finish, this.calledTool), stop_sequence: null },
          usage,
        },
      },
      { event: "message_stop", data: { type: "message_stop" } },
    )
    return out
  }

  /** Ends the stream with Anthropic's `error` event. Nothing follows it. */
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

  private close(): Array<StreamEvent> {
    const open = this.open
    if (!open) return []
    const out: Array<StreamEvent> = []
    if (open.kind === "thinking") {
      out.push(this.delta({ type: "signature_delta", signature: this.context.signature }))
    }
    if (open.call) open.call.state = "closed"
    out.push({
      event: "content_block_stop",
      data: { type: "content_block_stop", index: open.index },
    })
    this.open = undefined
    return out
  }

  private block(kind: "thinking" | "text"): Array<StreamEvent> {
    if (this.open?.kind === kind) return []
    const out = this.close()
    this.open = { kind, index: this.index++ }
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
    return out
  }

  private openTool(call: ToolCall): Array<StreamEvent> {
    const out = this.close()
    this.open = { kind: "tool", index: this.index++, call }
    call.state = "open"
    this.calledTool = true
    out.push({
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: this.open.index,
        content_block: { type: "tool_use", id: call.id, name: call.name, input: {} },
      },
    })
    if (call.held !== "") {
      out.push(this.delta({ type: "input_json_delta", partial_json: call.held }))
      this.chars += call.held.length
      call.held = ""
    }
    return out
  }

  /** Which call a fragment belongs to: its index, else its id, else the newest. */
  private slot(call: Json): number {
    const index = num(call.index)
    if (index !== undefined) return index
    const id = str(call.id)
    if (id !== "") {
      for (const [slot, known] of this.calls) if (known.id === id) return slot
      return this.calls.size
    }
    return Math.max(0, this.calls.size - 1)
  }

  private toolDelta(fragment: Json): Array<StreamEvent> {
    const slot = this.slot(fragment)
    let call = this.calls.get(slot)
    if (!call) {
      call = { id: "", name: "", held: "", state: "waiting" }
      this.calls.set(slot, call)
    }
    const fn = isObject(fragment.function) ? fragment.function : {}
    if (call.id === "") call.id = str(fragment.id)
    if (call.name === "") call.name = str(fn.name)
    const args = isObject(fn.arguments) ? JSON.stringify(fn.arguments) : str(fn.arguments)
    if (call.state === "closed") return []
    if (call.state === "open") {
      if (args === "") return []
      this.chars += args.length
      return [this.delta({ type: "input_json_delta", partial_json: args })]
    }
    call.held += args
    if (call.id !== "" && call.name !== "" && this.open?.kind !== "tool") return this.openTool(call)
    return []
  }
}
