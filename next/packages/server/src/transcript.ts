// A terminal's Claude Code session as its transcript: the JSONL file
// Claude Code writes at ~/.claude/projects/<folder>/<session>.jsonl on the
// terminal's own machine. Which session a terminal runs is read from
// ~/.claude/sessions/<pid>.json, which Claude Code keeps for each process
// it runs (its session id and the folder it started in); herdr-core names
// the terminal's foreground process. Everything is read through
// herdr-core (`terminal.get`, `file.read`, `machine.exec`), so a terminal on
// another machine is read there.
//
// A log is read line by line, a page at a time, never as a byte window: a
// record can carry a pasted image as base64 many megabytes long. Each string
// past `stringCap` is cut to a prefix, a data URL to its scheme, so a page
// stays small whatever the session pasted.
import { homedir } from "node:os"
import { join } from "node:path"
import type { DialogQuestion } from "@lasso/protocol"
import { ompSessionId, ompSessionPath, ompSessionScript, ompToClaude } from "./omp-transcript.ts"

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

/** The longest string a record keeps; a longer one is cut to this much. */
export const stringCap = 32 * 1024
/** At most this many lines, and about this many bytes of records, per page. */
export const pageLines = 200
export const pageBytes = 2 * 1024 * 1024

export interface Session {
  readonly id: string
  /** The transcript, absolute on this machine, or from the home on another. */
  readonly path: string
  /** The machine it is on, for herdr-core's `on`; null for this one. */
  readonly machine: string | null
  /**
   * Where claude.ai opens it while remote control is on
   * (`https://claude.ai/code/<bridgeSessionId>`); absent while it is off.
   */
  readonly remote?: string
  /** An omp (Oh My Pi) session, whose records are read as Claude Code's. */
  readonly kind?: "omp"
}

export interface TranscriptPage {
  readonly records: ReadonlyArray<unknown>
  /** Where the next read starts: `<session>:<line>`. */
  readonly cursor: string
  /** The session the records are of. */
  readonly session: string
  /** Lines are left after this page. */
  readonly more: boolean
}

/** The machine a terminal's address names, or null for this one. */
export const machineOf = (address: string): string | null => {
  const slash = address.indexOf("/")
  return slash < 0 ? null : address.slice(0, slash)
}

/** Claude Code's project folder name: every character not a letter or digit becomes `-`. */
export const projectSlug = (folder: string): string => folder.replace(/[^A-Za-z0-9]/g, "-")

/** Only the shape of a Claude Code session id, so it can never leave its folder. */
export const safeSessionId = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined

/**
 * Copies a parsed record, cutting every string longer than `cap` to a prefix
 * and a data URL to its bare scheme, since a prefix of base64 is worth
 * nothing to a reader.
 */
export function elide(value: unknown, cap = stringCap): unknown {
  if (typeof value === "string") {
    if (value.length <= cap) return value
    if (value.startsWith("data:")) return `${value.slice(0, value.indexOf(",") + 1)}…`
    return `${value.slice(0, cap)}… [${value.length - cap} more characters]`
  }
  if (Array.isArray(value)) return value.map((one) => elide(one, cap))
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, one] of Object.entries(value)) {
      // An image's base64 is never shown.
      out[key] =
        key === "data" && typeof one === "string" && one.length > 256 ? "…" : elide(one, cap)
    }
    return out
  }
  return value
}

interface FileRead {
  readonly text: string
  readonly first: number
  readonly last: number
  readonly lines: number
}

const decode = (base64: string): string => Buffer.from(base64, "base64").toString("utf8")

export class Transcripts {
  private readonly sessions = new Map<string, { at: number; session: Session | undefined }>()

  constructor(
    private readonly call: Call,
    private readonly home: () => string = homedir,
    private readonly now: () => number = Date.now,
  ) {}

  /** A path under the Claude Code folder, as `file.read` takes it on that machine. */
  private claudePath(machine: string | null, ...parts: ReadonlyArray<string>): string {
    // With `on`, a relative path starts at that machine's home.
    return machine === null ? join(this.home(), ".claude", ...parts) : join(".claude", ...parts)
  }

  private read(session: Pick<Session, "path" | "machine">, offset: number, limit: number) {
    return this.call<FileRead>("file.read", {
      path: session.path,
      offset,
      limit,
      ...(session.machine === null ? {} : { on: session.machine }),
    })
  }

  private async exec(machine: string | null, argv: ReadonlyArray<string>): Promise<string> {
    const ran = await this.call<{ code: number | null; stdout: string }>("machine.exec", {
      argv,
      timeout: 15,
      ...(machine === null ? {} : { on: machine }),
    })
    return ran.code === 0 ? decode(ran.stdout) : ""
  }

  /**
   * The Claude Code session a terminal runs now, or undefined when it runs
   * none. Known for two seconds, so a chat that follows it costs one read.
   */
  async session(address: string): Promise<Session | undefined> {
    const known = this.sessions.get(address)
    if (known && this.now() - known.at < 2000) return known.session
    const session = await this.find(address).catch(() => undefined)
    this.sessions.set(address, { at: this.now(), session })
    return session
  }

  private async find(address: string): Promise<Session | undefined> {
    const got = await this.call<Record<string, unknown>>("terminal.get", { terminal: address })
    const record = (got.terminal ?? got) as {
      cwd?: string
      foreground?: { pid?: number; name?: string; cwd?: string } | null
    }
    const machine = machineOf(address)
    const foreground = record.foreground?.pid
    // A bot runs claude under a wrapper (fnox, mise): its session is its claude child's.
    const wrapped =
      typeof foreground === "number" &&
      Number.isInteger(foreground) &&
      record.foreground?.name !== "claude"
        ? Number(
            (
              await this.exec(machine, ["pgrep", "-P", String(foreground), "-x", "claude"]).catch(
                () => "",
              )
            )
              .trim()
              .split("\n")[0],
          )
        : Number.NaN
    // No claude there: an omp agent, omp itself in the foreground or under the shell lasso starts it in.
    if (
      !(Number.isInteger(wrapped) && wrapped > 0) &&
      typeof foreground === "number" &&
      Number.isInteger(foreground) &&
      record.foreground?.name !== "claude"
    ) {
      const omp =
        record.foreground?.name === "omp"
          ? foreground
          : Number(
              (
                await this.exec(machine, ["pgrep", "-P", String(foreground), "-x", "omp"]).catch(
                  () => "",
                )
              )
                .trim()
                .split("\n")[0],
            )
      if (Number.isInteger(omp) && omp > 0) {
        const path = ompSessionPath(
          (await this.exec(machine, ["sh", "-c", ompSessionScript, "sh", String(omp)])).trim(),
        )
        return path ? { id: ompSessionId(path), path, machine, kind: "omp" } : undefined
      }
    }
    const pid = Number.isInteger(wrapped) && wrapped > 0 ? wrapped : foreground
    if (typeof pid === "number" && Number.isInteger(pid)) {
      // Claude Code's own record of the process: its session and where it began.
      const file = await this.read(
        { path: this.claudePath(machine, "sessions", `${pid}.json`), machine },
        1,
        200,
      ).catch(() => undefined)
      if (file) {
        let parsed: { sessionId?: unknown; cwd?: unknown; bridgeSessionId?: unknown } = {}
        try {
          parsed = JSON.parse(file.text)
        } catch {
          // Being written; the fallback below still finds the session.
        }
        const id = safeSessionId(parsed.sessionId)
        if (id && typeof parsed.cwd === "string") {
          const path = this.claudePath(machine, "projects", projectSlug(parsed.cwd), `${id}.jsonl`)
          const bridge = parsed.bridgeSessionId
          const remote =
            typeof bridge === "string" && /^session_[A-Za-z0-9]{1,128}$/.test(bridge)
              ? `https://claude.ai/code/${bridge}`
              : undefined
          return { id, path, machine, ...(remote ? { remote } : {}) }
        }
      }
    }
    // An older Claude Code keeps no such record: the newest transcript of its
    // folder, if this process wrote it. A new Claude Code writes its record a
    // moment after it starts, and the folder's newest transcript is then
    // another session's (a one-shot `claude -p` run there, say), so one older
    // than the process is not its.
    if (record.foreground?.name !== "claude") return undefined
    const folder = record.foreground.cwd ?? record.cwd
    if (!folder) return undefined
    const dir = this.claudePath(machine, "projects", projectSlug(folder))
    const listed = await this.exec(machine, [
      "sh",
      "-c",
      'cd "$1" 2>/dev/null && f=$(ls -t -- *.jsonl 2>/dev/null | head -n 1) && { [ -z "$2" ] || [ "$f" -nt "/proc/$2" ]; } && printf %s "$f"',
      "sh",
      dir,
      typeof pid === "number" && Number.isInteger(pid) ? String(pid) : "",
    ])
    const name = listed.trim()
    const id = safeSessionId(name.replace(/\.jsonl$/, ""))
    return id ? { id, path: join(dir, `${id}.jsonl`), machine } : undefined
  }

  /**
   * The records after `after` (`<session>:<line>`, from the start when empty
   * or of another session), at most a page. A line still being written is
   * left for the next read; one too long for herdr-core to hand over whole is
   * skipped with a marker in its place.
   */
  async page(session: Session, after: string): Promise<TranscriptPage> {
    const match = /^([A-Za-z0-9_-]{1,128}):(\d{1,9})$/.exec(after)
    const start = match && match[1] === session.id ? Math.max(1, Number(match[2])) : 1
    const at = (line: number) => `${session.id}:${line}`
    let file: FileRead
    try {
      file = await this.read(session, start, pageLines)
    } catch {
      // Not written yet: a new session's file appears with its first message.
      return { records: [], cursor: at(start), session: session.id, more: false }
    }
    const records: Array<unknown> = []
    let next = start
    let bytes = 0
    const text = file.text
    let from = 0
    while (from < text.length) {
      const end = text.indexOf("\n", from)
      if (end < 0) {
        // No line end: still being written, unless herdr-core cut a line too
        // long to hand over and more lines follow it.
        if (next === start && next < file.lines) {
          records.push({ type: "lasso-elided", line: next, reason: "too long to read" })
          next += 1
        }
        break
      }
      const line = text.slice(from, end)
      from = end + 1
      if (bytes > 0 && bytes + line.length > pageBytes) break
      next += 1
      if (line.trim() === "") continue
      try {
        const parsed: unknown = JSON.parse(line)
        // An omp session's records are read as Claude Code's, which the chat renders.
        for (const one of session.kind === "omp" ? ompToClaude(parsed) : [parsed]) {
          const record = elide(one)
          bytes += Math.min(line.length, JSON.stringify(record).length)
          records.push(record)
        }
      } catch {
        // A line that is not JSON carries nothing to show.
      }
    }
    return { records, cursor: at(next), session: session.id, more: next <= file.lines }
  }

  /**
   * The questions of the AskUserQuestion call a session is waiting on: the
   * last one in its transcript with no result yet. Undefined when there is
   * none.
   */
  async pendingQuestions(session: Session): Promise<ReadonlyArray<DialogQuestion> | undefined> {
    if (session.kind === "omp") return undefined
    const head = await this.read(session, 1, 1).catch(() => undefined)
    if (!head) return undefined
    const tail = await this.read(session, Math.max(1, head.lines - 80), 81).catch(() => undefined)
    if (!tail) return undefined
    let pending: { id: string; questions: ReadonlyArray<DialogQuestion> } | undefined
    for (const line of tail.text.split("\n")) {
      let record: { message?: { content?: unknown } }
      try {
        record = JSON.parse(line)
      } catch {
        continue
      }
      const content = Array.isArray(record.message?.content) ? record.message.content : []
      for (const part of content as Array<Record<string, unknown>>) {
        if (part.type === "tool_use" && part.name === "AskUserQuestion") {
          const questions = questionsOf(part.input)
          if (questions && typeof part.id === "string") pending = { id: part.id, questions }
        } else if (part.type === "tool_result" && part.tool_use_id === pending?.id) {
          pending = undefined
        }
      }
    }
    return pending?.questions
  }
}

/** AskUserQuestion's input as questions; undefined when it is not that shape. */
export function questionsOf(input: unknown): ReadonlyArray<DialogQuestion> | undefined {
  const list = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(list) || list.length === 0) return undefined
  const out: Array<DialogQuestion> = []
  for (const one of list as Array<Record<string, unknown>>) {
    if (typeof one?.question !== "string" || !Array.isArray(one.options)) return undefined
    const options = (one.options as Array<{ label?: unknown }>).map((option) =>
      typeof option?.label === "string" ? option.label : "",
    )
    if (options.length === 0 || options.some((label) => label === "")) return undefined
    out.push({
      header: typeof one.header === "string" ? one.header : "",
      text: one.question,
      options,
      multi: one.multiSelect === true,
    })
  }
  return out
}
