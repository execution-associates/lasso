// A session's chat given its shape, as orca's native chat gives it: the TURN
// is the unit. What the person asked heads it; then the turn's WORK (the
// narration between tool calls, thinking, the tool calls themselves, grouped
// into runs); then its ANSWER, the reply's last words. A turn's work reads as
// one line ("Worked for 3m 12s · ran 12 commands, read 5 files"), opened on
// demand; its answer reads in full. Pure: the view draws what this returns.
import type { ChatEvent } from "./transcript.ts"

export interface Turn {
  /** The index of its first event in the session, a stable key. */
  readonly index: number
  /** What the person asked (or the slash command run), when the turn has one. */
  readonly prompt: ChatEvent | undefined
  /**
   * The reply's first words to a message sent while the agent worked, read
   * in full above the work: the turn goes on working, and its answer comes
   * later, so these are the only direct reply to what the person said.
   */
  readonly lead: ReadonlyArray<{ readonly event: ChatEvent; readonly index: number }>
  /** Everything between the prompt (or its lead) and the answer, oldest first. */
  readonly work: ReadonlyArray<{ readonly event: ChatEvent; readonly index: number }>
  /** The reply's closing text: what the turn ends on. */
  readonly answer: ReadonlyArray<{ readonly event: ChatEvent; readonly index: number }>
  /** What follows the answer: its files rollup, an interruption, a note. */
  readonly after: ReadonlyArray<{ readonly event: ChatEvent; readonly index: number }>
}

/** Events that are work, never an answer. */
const workKinds = new Set<ChatEvent["kind"]>(["tool", "thinking", "task", "spawn", "todos"])
/** Events that end a turn after its answer. */
const afterKinds = new Set<ChatEvent["kind"]>(["turnEnd", "interrupted"])

/**
 * The session as turns, oldest first: each starts at what the person said.
 * A session that opens on a note (a summary, a command) starts its first turn
 * there. Not so when the events are `cut`, with earlier ones still to read:
 * a note that only happens to come first on a page is part of its turn's
 * work, as it will be once the page before arrives, so the turn keeps one
 * shape however the pages fall.
 */
export const turnsOf = (events: ReadonlyArray<ChatEvent>, cut = false): ReadonlyArray<Turn> => {
  const segments: Array<Array<{ event: ChatEvent; index: number }>> = []
  events.forEach((event, index) => {
    if (event.kind === "user" || segments.length === 0) segments.push([])
    segments.at(-1)!.push({ event, index })
  })
  return segments.map((segment) => {
    const head = segment[0]!
    const prompt =
      head.event.kind === "user" || (head.event.kind === "note" && !cut) ? head.event : undefined
    // A command the person ran, and its answer, fold with no work: they stand after the reply.
    const ran = (prompt ? segment.slice(1) : segment).filter(({ event }) => event.command)
    const opened = (prompt ? segment.slice(1) : segment).filter(({ event }) => !event.command)
    // A mid-turn message's reply: the text before the turn's first piece of work.
    let leading = 0
    if (prompt?.midTurn === true)
      while (leading < opened.length && opened[leading]!.event.kind === "text") leading += 1
    // A reply that is all text, with no work after it, is the answer itself.
    if (leading === opened.length) leading = 0
    const lead = opened.slice(0, leading)
    const rest = opened.slice(leading)
    // What ends the turn after its answer: trailing rollups and interruptions.
    let end = rest.length
    while (end > 0 && afterKinds.has(rest[end - 1]!.event.kind)) end -= 1
    const body = rest.slice(0, end)
    const after = [...rest.slice(end), ...ran]
    // The answer: the text after the last piece of work, and any text before
    // it that is output rather than narration. A reply often writes what was
    // asked for, then calls a tool (an ask, a publish) and closes on one line:
    // folding the work must not fold that output away with it.
    let lastWork = -1
    body.forEach(({ event }, at) => {
      if (workKinds.has(event.kind) || event.kind === "note") lastWork = at
    })
    const kept = new Set(
      body.filter(
        ({ event }, at) => event.kind === "text" && (at > lastWork || isOutput(event.text ?? "")),
      ),
    )
    const answer = body.filter((item) => kept.has(item))
    const work = body.filter(
      (item, at) => !kept.has(item) && (at <= lastWork || item.event.kind !== "text"),
    )
    return { index: head.index, prompt, lead, work, answer, after }
  })
}

/**
 * Text written between tool calls that reads in full rather than folding as
 * narration: a code block, several lines, or a long passage. Narration is a
 * line or two ("Looking at the form.").
 */
export const isOutput = (text: string): boolean => {
  if (text.includes("```")) return true
  if (text.trim().length >= 400) return true
  return text.split("\n").filter((line) => line.trim() !== "").length >= 4
}

// ---------------------------------------------------------------- tool rows

export type ToolKind =
  | "command"
  | "read"
  | "edit"
  | "write"
  | "search"
  | "list"
  | "fetch"
  | "web"
  | "subagent"
  | "todos"
  | "mcp"
  | "skill"
  | "other"

export interface ToolLabel {
  readonly kind: ToolKind
  /** The verb as the call stands: "Running" while it runs, "Ran" once done, "Tried to run" when it failed. */
  readonly verb: string
  /** What it acted on, the part to read first (a file's name, a command's start). */
  readonly target: string
  /** Read after the target, quieter: a file's folder, a search's scope, a server's name. */
  readonly context: string
  /** A Bash command's whole text, a Read's range: shown when the row opens. */
  readonly detail: string
  /** Whether it failed. */
  readonly failed: boolean
  /** Whether it still runs (no result yet). */
  readonly running: boolean
}

const verbsOf: Record<ToolKind, readonly [present: string, past: string, tried: string]> = {
  command: ["Running", "Ran", "Tried to run"],
  read: ["Reading", "Read", "Tried to read"],
  edit: ["Editing", "Edited", "Tried to edit"],
  write: ["Writing", "Wrote", "Tried to write"],
  search: ["Searching", "Searched", "Tried to search"],
  list: ["Listing", "Listed", "Tried to list"],
  fetch: ["Fetching", "Fetched", "Tried to fetch"],
  web: ["Searching the web", "Searched the web", "Tried to search the web"],
  subagent: ["Subagent", "Subagent", "Subagent failed"],
  todos: ["Updating todos", "Updated todos", "Tried to update todos"],
  mcp: ["Calling", "Called", "Tried to call"],
  skill: ["Using skill", "Used skill", "Tried to use skill"],
  other: ["Using", "Used", "Tried to use"],
}

const kindOf = (name: string): ToolKind => {
  if (name === "Bash" || name === "BashOutput" || name === "KillShell") return "command"
  if (name === "Read" || name === "NotebookRead") return "read"
  if (name === "Edit" || name === "MultiEdit" || name === "NotebookEdit") return "edit"
  if (name === "Write") return "write"
  if (name === "Grep") return "search"
  if (name === "Glob" || name === "LS") return "list"
  if (name === "WebFetch") return "fetch"
  if (name === "WebSearch") return "web"
  if (name === "Task" || name === "Agent") return "subagent"
  if (name === "TodoWrite") return "todos"
  if (name.startsWith("mcp__")) return "mcp"
  if (name === "Skill") return "skill"
  return "other"
}

const parse = (input: string | undefined): Record<string, unknown> => {
  if (!input) return {}
  try {
    const value = JSON.parse(input) as unknown
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
const text = (value: unknown): string => (typeof value === "string" ? value : "")

/** A command's first meaningful part: `cd X &&` (and `cd X;`) prefixes left out, first line only. */
export const commandHead = (command: string): string => {
  let rest = command.trim()
  for (;;) {
    const cd = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/.exec(rest)
    if (!cd) break
    rest = rest.slice(cd[0].length)
  }
  return rest.split("\n")[0]!.trim() || command.trim().split("\n")[0]!
}

const splitPath = (path: string): { name: string; folder: string } => {
  const clean = path.replace(/\/+$/, "")
  const at = clean.lastIndexOf("/")
  return at < 0
    ? { name: clean, folder: "" }
    : { name: clean.slice(at + 1), folder: clean.slice(0, at) }
}

/** A tool call as one row: its kind, its verb by state, what it acted on. */
export const toolLabel = (event: ChatEvent): ToolLabel => {
  const name = event.name ?? "Tool"
  const kind = kindOf(name)
  const input = parse(event.input)
  const failed = event.failed === true || (event.summary ?? "").startsWith("failed:")
  const running = !failed && event.done !== true && event.output === undefined
  const [present, past, tried] = verbsOf[kind]
  const verb = failed ? tried : running ? present : past
  const base = { kind, verb, failed, running }
  const target = event.target ?? ""
  switch (kind) {
    case "command": {
      const command = text(input.command) || target
      return {
        ...base,
        target: commandHead(command),
        context: text(input.description),
        detail: command,
      }
    }
    case "read":
    case "edit":
    case "write": {
      const { name: file, folder } = splitPath(target)
      const offset = typeof input.offset === "number" ? input.offset : undefined
      const limit = typeof input.limit === "number" ? input.limit : undefined
      const range =
        offset !== undefined || limit !== undefined
          ? `lines ${offset ?? 1}–${(offset ?? 1) + (limit ?? 0) - (limit ? 1 : 0)}`
          : ""
      return { ...base, target: file || target, context: folder, detail: range }
    }
    case "search":
      return {
        ...base,
        target: text(input.pattern) || target,
        context: [text(input.path), text(input.glob) || text(input.type)]
          .filter(Boolean)
          .join(" · "),
        detail: "",
      }
    case "list":
      return {
        ...base,
        target: text(input.pattern) || target,
        context: text(input.path),
        detail: "",
      }
    case "fetch": {
      const url = text(input.url) || target
      let host = url
      try {
        host = new URL(url).host
      } catch {
        // not a URL: shown as written
      }
      return { ...base, target: host, context: "", detail: url }
    }
    case "web":
      return { ...base, target: text(input.query) || target, context: "", detail: "" }
    case "mcp": {
      const [, server = "", tool = name] = name.split("__")
      return { ...base, target: tool, context: server, detail: "" }
    }
    case "skill":
      return {
        ...base,
        target: text(input.skill) || target || name,
        context: "",
        detail: text(input.args),
      }
    default:
      // The live omp call uses its native name; the transcript uses Claude's.
      if (name === "ExitPlanMode") {
        return {
          ...base,
          verb: failed ? "Tried to present" : running ? "Presenting" : "Presented",
          target: "a plan",
          context: "",
          detail: "",
        }
      }
      if (name === "ask" || name === "AskUserQuestion") {
        return {
          ...base,
          verb: failed ? "Tried to ask" : running ? "Asking" : "Asked",
          target: "a question",
          context: "",
          detail: "",
        }
      }
      return {
        ...base,
        target: target || name,
        context: kind === "other" && target && target !== name ? name : "",
        detail: "",
      }
  }
}

/** The plan an ExitPlanMode call put to the person, as Markdown. */
export const planOf = (event: ChatEvent): string | undefined =>
  event.kind === "tool" && event.name === "ExitPlanMode"
    ? text(parse(event.input).plan) || undefined
    : undefined

/** The plan its newest ExitPlanMode call awaits an answer on: what the dialog asks to approve. */
export const pendingPlan = (events: ReadonlyArray<ChatEvent>): string | undefined => {
  for (let at = events.length - 1; at >= 0; at -= 1) {
    const event = events[at]!
    if (event.kind !== "tool" || event.name !== "ExitPlanMode") continue
    return event.done === true || event.output !== undefined || event.failed === true
      ? undefined
      : planOf(event)
  }
  return undefined
}

/**
 * A tool call's input as it streams in, JSON cut off partway: parsed as far
 * as it has come, so its row reads as the call will ("Running git fetch")
 * and not as the raw text. Undefined while nothing in it can be read yet.
 */
export const partialInput = (raw: string): string | undefined => {
  const text = raw.trim()
  if (!text.startsWith("{")) return undefined
  // Close what is open: a string, then each object or array, innermost first.
  const closers: Array<string> = []
  let inString = false
  let escaped = false
  for (const ch of text) {
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === "{") closers.push("}")
    else if (ch === "[") closers.push("]")
    else if (ch === "}" || ch === "]") closers.pop()
  }
  let body = text
  if (inString) body += escaped ? '\\"' : '"'
  // A key or a value cut at its colon or comma cannot close: drop it back to the last whole pair.
  for (const attempt of [body, body.replace(/,\s*("[^"]*"\s*:?\s*)?$/, "")]) {
    const closed = attempt + [...closers].reverse().join("")
    try {
      const value = JSON.parse(closed) as unknown
      if (typeof value === "object" && value !== null) return closed
    } catch {
      // not yet readable this way
    }
  }
  return undefined
}

// ---------------------------------------------------------------- summaries

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** What a group of tool calls did, by kind, in the order they first appear: "ran 4 commands, read 3 files". */
export const countsOf = (events: ReadonlyArray<ChatEvent>): ReadonlyArray<string> => {
  const counts = new Map<ToolKind, number>()
  // Skills are named, not counted: which one ran is the point.
  const skills = new Set<string>()
  for (const event of events) {
    if (event.kind === "task") counts.set("subagent", (counts.get("subagent") ?? 0) + 1)
    if (event.kind !== "tool") continue
    const kind = kindOf(event.name ?? "")
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
    if (kind === "skill") skills.add(text(parse(event.input).skill) || event.target || "a skill")
  }
  const words: Record<ToolKind, (n: number) => string> = {
    command: (n) => `ran ${plural(n, "command", "commands")}`,
    read: (n) => `read ${plural(n, "file", "files")}`,
    edit: (n) => `edited ${plural(n, "file", "files")}`,
    write: (n) => `wrote ${plural(n, "file", "files")}`,
    search: (n) => `searched ${plural(n, "time", "times")}`,
    list: (n) => `listed ${plural(n, "folder", "folders")}`,
    fetch: (n) => `fetched ${plural(n, "page", "pages")}`,
    web: (n) => `searched the web ${plural(n, "time", "times")}`,
    subagent: (n) => `started ${plural(n, "subagent", "subagents")}`,
    todos: (n) => `updated todos ${plural(n, "time", "times")}`,
    mcp: (n) => `made ${plural(n, "tool call", "tool calls")}`,
    skill: () => `used ${skills.size === 1 ? "skill" : "skills"} ${[...skills].join(", ")}`,
    other: (n) => `used ${plural(n, "tool", "tools")}`,
  }
  return [...counts].map(([kind, n]) => words[kind](n))
}

/** A run's line: "Ran 4 commands · Read 3 files", capitalised. */
export const runLine = (events: ReadonlyArray<ChatEvent>): string =>
  countsOf(events)
    .map((one) => one.charAt(0).toUpperCase() + one.slice(1))
    .join(" · ")

/** A span of time as people say it: "42s", "3m 12s", "1h 4m". */
export const spanOf = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

/** How long a turn's work took: from what was asked to its last event, when both carry a time. */
export const workSpan = (turn: Turn, now?: number): number | undefined => {
  const start = turn.prompt?.at ?? turn.work[0]?.event.at
  const stamps = [...turn.work, ...turn.answer].map(({ event }) => event.at ?? 0)
  const end = now ?? Math.max(0, ...stamps)
  return start !== undefined && end > start ? end - start : undefined
}

/** A turn's work as one line: "Worked for 3m 12s · ran 12 commands, read 5 files". */
export const workLine = (turn: Turn, live: boolean, now?: number): string => {
  const events = turn.work.map(({ event }) => event)
  const span = workSpan(turn, live ? now : undefined)
  const counts = countsOf(events)
  const head = live
    ? `Working${span !== undefined ? ` ${spanOf(span)}` : "…"}`
    : span !== undefined
      ? `Worked for ${spanOf(span)}`
      : "Worked"
  const steps = events.filter((event) => event.kind === "text").length
  const tail =
    counts.length > 0 ? counts.join(", ") : steps > 0 ? plural(steps, "step", "steps") : ""
  return tail ? `${head} · ${tail}` : head
}
