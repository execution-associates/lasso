// A Claude Code session's model, thinking effort and how full its context is,
// as its Chat shows them under the composer. The transcript says which model
// answered last and how many tokens that turn sent; a `/model` or `/effort`
// typed since says what the next turn will use. The tap (read_sdk_stream's
// `meta`) says what the latest turn asked for, effort included, which the
// transcript never records.
import { findModel, type Provider } from "@throne/protocol"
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

/**
 * omp's thinking levels (`--thinking`), cheapest first. The machine's own
 * catalog (`loadHarnesses`) is used when it has arrived; this is the ladder
 * its picker starts from, and the only levels a switch may name.
 */
export const ompEffortLevels: ReadonlyArray<string> = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "auto",
]

/** omp's models on a machine (its role aliases first), the model each role names, and its levels. */
export const OmpCatalog = Schema.Struct({
  models: Schema.Array(Schema.String),
  aliases: Schema.Record(Schema.String, Schema.String),
  efforts: Schema.Array(Schema.String),
  windows: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
})
export type OmpCatalog = typeof OmpCatalog.Type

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
 * The session's settings, newest word first: an omp switch's bookkeeping line
 * (`model_change`, `thinking_level_change`), a Claude `/model` or `/effort`
 * since its last reply, then what the tap saw its latest turn ask for (omp's
 * live stream, when its records are on an earlier page), then the last reply's
 * own model, then any earlier `/effort`, then the effort it was started with
 * (`throne.effort`), then what Claude Code's settings start that model on.
 */
export function sessionSettingsOf(
  records: ReadonlyArray<unknown>,
  meta: TapMeta | null | undefined,
  labels: Readonly<Record<string, string>>,
  efforts?: ClaudeEfforts | null,
  providers: ReadonlyArray<Provider> = [],
  omp?: OmpCatalog | null,
): SessionSettings {
  let pickedModel: string | undefined
  let pickedEffort: string | undefined
  let changedModel: string | undefined
  let changedEffort: string | undefined
  let earlierEffort: string | undefined
  let replyModel: string | undefined
  let replyEffort: string | undefined
  let used: number | undefined
  for (let at = records.length - 1; at >= 0; at--) {
    const record = records[at]
    if (!isObject(record) || record.isSidechain === true) continue
    // omp records a switch as a bookkeeping line, not as the command the
    // person typed: the newest one is what its next turn will use. Keep
    // reading past it for the last reply's context fill.
    if (
      changedModel !== undefined &&
      changedEffort !== undefined &&
      replyModel !== undefined &&
      used !== undefined
    )
      break
    if (record.type === "model_change") {
      if (
        changedModel === undefined &&
        typeof record.model === "string" &&
        record.model.trim() !== ""
      )
        changedModel = record.model.trim()
      continue
    }
    if (record.type === "thinking_level_change") {
      // `configured` is what was picked (auto stays auto); `thinkingLevel` is
      // what that resolved to for the latest turn.
      const configured = typeof record.configured === "string" ? record.configured.trim() : ""
      const resolved = typeof record.thinkingLevel === "string" ? record.thinkingLevel.trim() : ""
      if (changedEffort === undefined) changedEffort = configured !== "" ? configured : resolved
      continue
    }
    const message = isObject(record.message) ? record.message : undefined
    if (!message) continue
    if (record.type === "assistant") {
      const model = message.model
      if (typeof model !== "string" || model === "" || model === "<synthetic>") continue
      if (replyModel === undefined) {
        replyModel = model
        // Claude Code records the effort each reply ran on beside its message.
        if (typeof record.effort === "string" && record.effort !== "") replyEffort = record.effort
      }
      // A reply that recorded no tokens (an aborted turn) leaves the last
      // one's fill standing.
      if (used === undefined && isObject(message.usage)) {
        const filled = tokens(message.usage)
        if (filled > 0) used = filled
      }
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
  const model = pickedModel ?? changedModel ?? meta?.model ?? replyModel ?? labels["throne.model"]
  const configured = (efforts?.models[replyModel ?? model ?? ""] ?? efforts?.default) || undefined
  const effort =
    pickedEffort ??
    changedEffort ??
    meta?.effort ??
    replyEffort ??
    earlierEffort ??
    (labels["throne.effort"] || configured)
  const tapWindow = typeof meta?.window === "number" && meta.window > 0 ? meta.window : undefined
  const window =
    omp !== undefined
      ? ((meta?.model === model ? tapWindow : undefined) ?? omp?.windows?.[model ?? ""] ?? 0)
      : (findModel(providers, model ?? "")?.model.contextWindow ??
        tapWindow ??
        ((used ?? 0) > standardWindow ? millionWindow : windowOf(model ?? "")))
  return {
    model: model === undefined || model === "" ? undefined : model,
    effort: effort === undefined || effort === "" ? undefined : effort,
    used,
    window,
  }
}

/**
 * The slash command that switches one of a session's settings, or none when
 * the value is not one this app may type. Claude Code keeps its `/model` and
 * `/effort`; omp switches its model for this session only (`/switch`, never
 * `/model`, which writes the person's config) and its effort with `/effort`.
 * A value is one visible token: no whitespace or control character can end
 * the line or drive the terminal.
 */
export function sessionSettingCommand(
  omp: boolean,
  setting: "model" | "effort",
  value: string,
): string | undefined {
  if (omp) {
    if (setting === "effort")
      return ompEffortLevels.includes(value) ? `/effort ${value}` : undefined
    // Accept provider/id, @role and fuzzy patterns, never terminal control sequences.
    return /^[A-Za-z0-9@*][A-Za-z0-9@._:/~+*?[\]-]{0,159}$/.test(value)
      ? `/switch ${value}`
      : undefined
  }
  return /^[\w.[\]-]{1,80}$/.test(value) ? `/${setting} ${value}` : undefined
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
