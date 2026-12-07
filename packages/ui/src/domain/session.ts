// A Claude Code session's model, thinking effort and how full its context is,
// as its Chat shows them under the composer. The transcript says which model
// answered last and how many tokens that turn sent; a `/model` or `/effort`
// typed since says what the next turn will use. The tap (read_sdk_stream's
// `meta`) says what the latest turn asked for, effort included, which the
// transcript never records.
import { Schema } from "effect"

export const TapMeta = Schema.Struct({
  model: Schema.NullOr(Schema.String),
  effort: Schema.NullOr(Schema.String),
  window: Schema.NullOr(Schema.Number),
})
export type TapMeta = typeof TapMeta.Type

/** The effort Claude Code's settings start each model on (`modelSettings`), else its default. */
export const ClaudeEfforts = Schema.Struct({
  default: Schema.NullOr(Schema.String),
  models: Schema.Record(Schema.String, Schema.String),
})
export type ClaudeEfforts = typeof ClaudeEfforts.Type

/** Claude Code's model aliases, offered to switch to (any id may be typed in the terminal). */
export const modelAliases: ReadonlyArray<string> = ["fable", "opus", "sonnet", "haiku"]
/** Claude Code's thinking efforts (`/effort`). */
export const effortLevels: ReadonlyArray<string> = ["low", "medium", "high", "xhigh", "max"]

/** The context window of Haiku 4.5 and older models without the 1M beta. */
export const standardWindow = 200_000
const millionWindow = 1_000_000

/**
 * A model's context window as Claude Code runs it: 1M for Fable and Mythos,
 * Opus and Sonnet from 4.6, Haiku from 5, every alias (each names a current
 * model) and any `[1m]` id; 200k for the older ones and for ids it cannot read.
 */
export function windowOf(model: string): number {
  if (/\[1m\]/i.test(model)) return millionWindow
  const bare = model.replace(/\[[^\]]*\]$/, "").toLowerCase()
  if (modelAliases.includes(bare)) return millionWindow
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(bare)
  if (!match) return standardWindow
  const family = match[1]!
  const version = Number(match[2]) + Number(match[3] ?? 0) / 10
  if (family === "fable" || family === "mythos") return millionWindow
  if (family === "opus" || family === "sonnet")
    return version >= 4.6 ? millionWindow : standardWindow
  if (family === "haiku") return version >= 5 ? millionWindow : standardWindow
  return standardWindow
}

export interface SessionSettings {
  /** As Claude Code names it: an id (claude-opus-5-5) or an alias just picked (opus). */
  readonly model: string | undefined
  readonly effort: string | undefined
  /** Tokens the last turn sent and got back: the context it fills. */
  readonly used: number | undefined
  readonly window: number
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const command = (text: string): { name: string; args: string } | undefined => {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim()
  if (name === undefined) return undefined
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() ?? ""
  return { name, args }
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block) => (isObject(block) && typeof block.text === "string" ? block.text : ""))
          .join("")
      : ""

const tokens = (usage: Record<string, unknown>): number =>
  ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
    .map((key) => usage[key])
    .reduce<number>((sum, one) => sum + (typeof one === "number" ? one : 0), 0)

/**
 * The session's settings, newest word first: a `/model` or `/effort` since its
 * last reply, then what the tap saw its latest turn ask for, then the last
 * reply's own model, then any earlier `/effort`, then the effort it was
 * started with (`lasso.effort`), then what Claude Code's settings start that
 * model on.
 */
export function sessionSettingsOf(
  records: ReadonlyArray<unknown>,
  meta: TapMeta | null | undefined,
  labels: Readonly<Record<string, string>>,
  efforts?: ClaudeEfforts | null,
): SessionSettings {
  let pickedModel: string | undefined
  let pickedEffort: string | undefined
  let earlierEffort: string | undefined
  let replyModel: string | undefined
  let replyEffort: string | undefined
  let used: number | undefined
  for (let at = records.length - 1; at >= 0; at--) {
    const record = records[at]
    if (!isObject(record) || record.isSidechain === true) continue
    const message = isObject(record.message) ? record.message : undefined
    if (!message) continue
    if (record.type === "assistant" && replyModel === undefined) {
      const model = message.model
      if (typeof model !== "string" || model === "<synthetic>") continue
      replyModel = model
      // Claude Code records the effort each reply ran on beside its message.
      if (typeof record.effort === "string" && record.effort !== "") replyEffort = record.effort
      if (isObject(message.usage)) used = tokens(message.usage)
      continue
    }
    if (record.type !== "user") continue
    const said = command(textOf(message.content))
    if (!said || said.args === "") continue
    const word = said.args.split(/\s+/)[0]!
    if (said.name === "/model" && replyModel === undefined) pickedModel ??= word
    if (said.name === "/effort") {
      if (replyModel === undefined) pickedEffort ??= word
      else earlierEffort ??= word
    }
    if (replyModel !== undefined && earlierEffort !== undefined) break
  }
  const model = pickedModel ?? meta?.model ?? replyModel ?? labels["lasso.model"]
  const configured = (efforts?.models[replyModel ?? model ?? ""] ?? efforts?.default) || undefined
  const effort =
    pickedEffort ??
    meta?.effort ??
    replyEffort ??
    earlierEffort ??
    (labels["lasso.effort"] || configured)
  const window =
    meta?.window ?? ((used ?? 0) > standardWindow ? millionWindow : windowOf(model ?? ""))
  return {
    model: model === undefined || model === "" ? undefined : model,
    effort: effort === undefined || effort === "" ? undefined : effort,
    used,
    window,
  }
}

/** A model as people say it: claude-opus-5-5 is Opus 5.5, opus is Opus, a dated id loses its date. */
export function modelName(model: string): string {
  const million = model.includes("[1m]")
  const bare = model.replace(/\[1m\]$/i, "")
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(bare)
  const family = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
  const named = match
    ? `${family(match[1]!)} ${match[2]}${match[3] ? `.${match[3]}` : ""}`
    : modelAliases.includes(bare)
      ? family(bare)
      : bare
  return million ? `${named} 1M` : named
}

/** A token count, short: 950, 42k, 1.2M. */
export function tokenCount(count: number): string {
  if (count < 1000) return String(count)
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`
  const millions = count / 1_000_000
  return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`
}
