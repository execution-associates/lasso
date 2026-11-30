// What a bot is doing, as a thread shows it. herdr-core's status on the bot's
// terminal says whether it works, waits on a dialog, or is idle (Claude Code
// reports it itself, over OSC 7501); that alone decides whether anything
// shows. The session's transcript says the rest: which delivery the turn is
// handling (a chat message names its thread), what it has done since, and
// when it last wrote anything, which is how a stall is told from a long run.
// Pure: the App feeds it what it holds, the thread draws what it returns.
import type { Terminal } from "@lasso/protocol"
import { parseQuestion } from "@lasso/protocol"
import { type ChatEvent, chatOfRecords } from "./transcript.ts"

/** How long a working bot may write nothing before the thread says it may be stuck. */
export const stallMs = 3 * 60 * 1000

/** herdr-core's word while only a backgrounded shell keeps Claude Code working. */
const backgroundShells = /^\d+ shells? still running$/

/** What started the bot's current turn. */
export interface TurnStart {
  /** Its record's place in the records read. */
  readonly index: number
  /** When it was written. */
  readonly at: number | undefined
  /** A channel's delivery: its source (`lasso-chat`, `triage-channel`) and the tag's attributes. */
  readonly channel?: { readonly source: string; readonly attrs: Readonly<Record<string, string>> }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const unescape = (value: string): string =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")

/** A channel tag's attributes: `<channel source="lasso-chat" thread_id="t_1" …>`. */
export const channelOf = (
  text: string,
): { source: string; attrs: Record<string, string> } | undefined => {
  const tag = /^\s*<channel\s([^>]*)>/.exec(text)
  if (!tag) return undefined
  const attrs: Record<string, string> = {}
  for (const [, key, value] of tag[1]!.matchAll(/([\w-]+)="([^"]*)"/g)) {
    if (key !== undefined && !(key in attrs)) attrs[key] = unescape(value ?? "")
  }
  return { source: attrs.source ?? "", attrs }
}

const stampOf = (record: Record<string, unknown>): number | undefined => {
  const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN
  return Number.isFinite(at) ? at : undefined
}

/** A user record's own words, when it is a prompt and not a tool's result. */
const promptText = (record: Record<string, unknown>): string | undefined => {
  if (record.type !== "user" || record.isSidechain === true) return undefined
  const message = isObject(record.message) ? record.message : undefined
  const content = message?.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return undefined
  const text = content.find((block) => isObject(block) && block.type === "text")
  return isObject(text) && typeof text.text === "string" ? text.text : undefined
}

/**
 * The record the current turn started from, the newest first: a channel's
 * delivery (a meta turn Claude Code marks with `origin.kind: "channel"`), or
 * what was typed into the session. Undefined when the records read hold neither.
 */
export const turnStartOf = (records: ReadonlyArray<unknown>): TurnStart | undefined => {
  for (let at = records.length - 1; at >= 0; at -= 1) {
    const record = records[at]
    if (!isObject(record)) continue
    const text = promptText(record)
    if (text === undefined) continue
    const channel = channelOf(text)
    if (channel) return { index: at, at: stampOf(record), channel }
    // Claude Code's own meta turns (a skill's text, a reminder) start nothing.
    if (record.isMeta === true || record.isCompactSummary === true) continue
    if (text.trim() === "" || /^<(command-|local-command-)/.test(text.trim())) continue
    return { index: at, at: stampOf(record) }
  }
  return undefined
}

/** What the thread shows of the bot, or nothing while it is idle. */
export type ThreadActivity =
  | {
      /** Working on this thread's word. */
      readonly state: "working" | "stalled"
      /** When the turn started. */
      readonly since: number
      /** When the session last wrote anything. */
      readonly quietSince: number
      /** The turn's work so far, as the agent Chat reads it. */
      readonly work: ReadonlyArray<ChatEvent>
      /** What herdr-core's status says it is at, when it says. */
      readonly status: string | null
    }
  | {
      /** A dialog waits on the person. */
      readonly state: "blocked"
      readonly since: number
      readonly waiting: string
    }
  | {
      /** Busy, and known to be with something else: what, in words. */
      readonly state: "elsewhere"
      readonly busyWith: string
    }

/**
 * In words, what a turn known not to be this thread's is busy with; null
 * when the records read do not say (no start found, a delivery naming no
 * thread or source), which is never taken for "elsewhere".
 */
export const busyWithOf = (start: TurnStart | undefined): string | null => {
  if (!start) return null
  if (!start.channel) return "its session"
  const { source, attrs } = start.channel
  if (source === "lasso-chat") {
    if (attrs.event === "job") return attrs.job ? `the job “${attrs.job}”` : "a job"
    if (!attrs.thread_id) return null
    if (attrs.thread_kind === "main") return "its own chat"
    if (attrs.thread_title) return `“${attrs.thread_title}”`
    return "another thread"
  }
  return source ? `a ${source.replace(/-channel$/, "")} message` : null
}

/**
 * The bot's activity as one thread shows it. herdr-core's status decides
 * busy or not; the turn is this thread's when the delivery it started from
 * names this thread, and elsewhere only when it positively names another
 * thread, a job, a channel or a typed prompt. A turn whose start the records
 * read do not show (a turn longer than the page read, a session not read
 * yet) is drawn as working, from herdr-core's status, without its steps.
 */
export const threadActivity = (input: {
  readonly terminal: Terminal | undefined
  readonly records: ReadonlyArray<unknown>
  readonly cwd?: string | null
  readonly thread: string
  readonly now: number
}): ThreadActivity | null => {
  const { terminal, records, thread, now } = input
  const state = terminal?.live ? terminal.status?.state : undefined
  if (state !== "working" && state !== "blocked") return null
  const start = turnStartOf(records)
  const attrs = start?.channel?.source === "lasso-chat" ? start.channel.attrs : undefined
  const here = attrs !== undefined && attrs.thread_id === thread
  const busyWith = here ? null : busyWithOf(start)
  if (busyWith !== null) return { state: "elsewhere", busyWith }
  const since = start?.at ?? terminal?.statusMs ?? now
  if (state === "blocked") {
    const status = terminal!.status!
    const question = status.kind === "question" ? parseQuestion(status.msg) : undefined
    const waiting =
      question?.text ??
      (status.kind === "permission"
        ? `Wants to ${(status.msg ?? "use a tool").replace(/^approve\s+/, "run ")}`
        : (status.msg ?? "A question in its session"))
    return { state: "blocked", since, waiting }
  }
  // With the start unknown, the records still say when the session last
  // wrote; which of them are this turn's they do not, so no steps are shown.
  const after = start === undefined ? records : records.slice(start.index + 1)
  let quietSince = Math.max(since, terminal?.statusMs ?? 0)
  for (const record of after) {
    if (!isObject(record)) continue
    const at = stampOf(record)
    if (at !== undefined && at > quietSince) quietSince = at
  }
  const work = chatOfRecords(start === undefined ? [] : after, input.cwd ?? null).filter(
    (event) => event.kind === "tool" || event.kind === "task" || event.kind === "text",
  )
  const message = terminal?.status?.msg ?? null
  // Claude Code reports working while a shell it backgrounded runs, its turn
  // over and nothing to write meanwhile: quiet then is waiting, not a stall.
  const background = backgroundShells.test(message ?? "")
  return {
    state: !background && now - quietSince > stallMs ? "stalled" : "working",
    since,
    quietSince,
    work,
    status: message !== null && message.trim() !== "" ? message : null,
  }
}
