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
// stays small whatever the session pasted. An image block loses its bytes
// but keeps `throne_image` (`<session>:<line>:<n>`, its line and its place
// among that line's images), by which `image` hands its bytes over alone.
import { constants } from "node:fs"
import { open, readlink } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { type DialogQuestion, mainTurnEnded } from "@throne/protocol"
import {
  importedAsks,
  ompBlobPath,
  ompImportScript,
  ompPlanningId,
  ompPlanningScript,
  ompSessionId,
  ompSessionPath,
  ompSessionScript,
  ompToClaude,
} from "./omp-transcript.ts"
import { readOmp } from "./omp-live.ts"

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
  /** The local omp process serving this session's in-flight reply. */
  readonly ompPid?: number
}

export interface TranscriptPage {
  readonly records: ReadonlyArray<unknown>
  /** Where the next read starts: `<session>:<line>`. */
  readonly cursor: string
  /** The session the records are of. */
  readonly session: string
  /** Lines are left after this page. */
  readonly more: boolean
  /**
   * Where the page before this one ends (`<session>:<line>`, exclusive), for a
   * tail or a backward read; null when this page starts at the first record.
   */
  readonly older?: string | null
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

type Json = Record<string, unknown>
const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A base64 image block, as Claude Code records one (a paste, or a tool's screenshot). */
const isImageBlock = (value: Json): value is Json & { source: Json & { data: string } } =>
  value.type === "image" &&
  isJson(value.source) &&
  value.source.type === "base64" &&
  typeof value.source.data === "string"

/**
 * Every image block a line's records hold, in one fixed order (depth first),
 * so the n-th is the same whether marked for a page or looked up for its bytes.
 */
function walkImages(value: unknown, visit: (block: Json) => unknown): unknown {
  if (Array.isArray(value)) return value.map((one) => walkImages(one, visit))
  if (!isJson(value)) return value
  if (isImageBlock(value)) return visit(value)
  const out: Json = {}
  for (const [key, one] of Object.entries(value)) out[key] = walkImages(one, visit)
  return out
}

/** A line's records with each image block's bytes cut and the block marked `throne_image: <at>:<n>`. */
export function markImages(records: ReadonlyArray<unknown>, at: string): ReadonlyArray<unknown> {
  let n = 0
  return records.map((record) =>
    walkImages(record, (block) => ({
      ...block,
      source: { ...(block.source as Json), data: "…" },
      throne_image: `${at}:${n++}`,
    })),
  )
}

/** The n-th image of a line's records: its claimed type and base64, or undefined. */
export function imageOf(
  records: ReadonlyArray<unknown>,
  n: number,
): { mediaType: string; data: string } | undefined {
  let seen = 0
  let found: { mediaType: string; data: string } | undefined
  for (const record of records)
    walkImages(record, (block) => {
      if (seen++ === n && isImageBlock(block)) {
        const mediaType = block.source.media_type
        found = {
          mediaType: typeof mediaType === "string" ? mediaType : "",
          data: block.source.data,
        }
      }
      return block
    })
  return found
}

interface FileRead {
  readonly text: string
  readonly first: number
  readonly last: number
  readonly lines: number
}

const decode = (base64: string): string => Buffer.from(base64, "base64").toString("utf8")

const fileKey = (file: Pick<Session, "path" | "machine">) => `${file.machine ?? ""}\0${file.path}`

/**
 * `sh -c` with the file, the first line, how many, and a line whose place in
 * the file is known (its number, the byte it starts at; `1 0` when none is).
 * It prints those lines, cut to fit machine.exec's 8 MB of output, then a
 * line of its own: the file's line count (a last line without its end
 * counted, as file.read does), its size, how it ends (1 on a line's end, 0 in
 * a line still being written, 2 when it grew during the read) and the first
 * line given.
 *
 * Only the bytes after the known line are counted, and a read at or past it
 * starts there, so following a 600 MB log reads what was added and no more.
 * A first line of 0 asks for the last lines instead, found from the file's
 * end: a chat's newest page in one run. Nothing is piped that need not be:
 * a whole log through a pipe takes seconds.
 */
export const largeReadScript = [
  // The size by the file's name: read from stdin, some `wc` count every byte.
  'z() { set -- $(wc -c -- "$1"); echo "$1"; }',
  's=$(z "$1"); [ -n "$s" ] || exit 1; L=$4; B=$5',
  '[ "$s" -lt "$B" ] && { L=1; B=0; }',
  'if [ "$B" -gt 0 ]; then m=$(tail -c "+$((B+1))" -- "$1" | wc -l); else m=$(wc -l < "$1"); fi',
  "n=$((L-1+m)); e=1",
  'if [ "$s" -gt 0 ] && [ -n "$(tail -c "+$s" -- "$1" | head -c 1)" ]; then n=$((n+1)); e=0; fi',
  'f=$2; if [ "$f" -le 0 ]; then f=$((n-$3+1)); [ "$f" -lt 1 ] && f=1; fi',
  'if [ "$2" -le 0 ]; then tail -n "$3" -- "$1"; elif [ "$f" -ge "$L" ]; then tail -c "+$((B+1))" -- "$1" | tail -n "+$((f-L+1))" | head -n "$3"; else tail -n "+$f" -- "$1" | head -n "$3"; fi | head -c 8388000',
  '[ "$(z "$1")" = "$s" ] || e=2',
  'printf "\\n%s %s %s %s\\n" "$n" "$s" "$e" "$f"',
].join("; ")

/** The largest omp blob read: what machine.exec's 8 MB of output holds. */
const blobMax = 8_388_000

export class Transcripts {
  private readonly sessions = new Map<string, { at: number; session: Session | undefined }>()
  /**
   * The files too large for `file.read`, each with a line whose place is
   * known (the line after its last whole one, as last read): what a read
   * counts and starts from.
   */
  private readonly large = new Map<string, { line: number; byte: number }>()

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

  private async read(
    session: Pick<Session, "path" | "machine">,
    offset: number,
    limit: number,
  ): Promise<FileRead> {
    if (this.large.has(fileKey(session))) return this.readLarge(session, offset, limit)
    const on = session.machine === null ? {} : { on: session.machine }
    try {
      return await this.call<FileRead>("file.read", { path: session.path, offset, limit, ...on })
    } catch (error) {
      // herdr-core's file.read refuses a file over 64 MB whatever lines are
      // asked for, and a bot's long session outgrows that (jessica's is 600
      // MB). Such a file is read by its lines with the machine's own tools,
      // from then on without asking file.read first.
      if ((error as { kind?: unknown } | null)?.kind !== "invalid_params") throw error
      return this.readLarge(session, offset, limit)
    }
  }

  /** The last `count` lines, and the file's line count: one read of a large file. */
  private async readLast(
    session: Pick<Session, "path" | "machine">,
    count: number,
  ): Promise<FileRead> {
    if (this.large.has(fileKey(session))) return this.readLarge(session, 0, count)
    const head = await this.read(session, 1, 1)
    if (this.large.has(fileKey(session))) return this.readLarge(session, 0, count)
    if (head.lines <= 1) return head
    return this.read(session, Math.max(1, head.lines - count + 1), count)
  }

  /** `file.read`'s answer for a file too large for it: its line count and the lines asked for, at most 8 MB. */
  private async readLarge(
    session: Pick<Session, "path" | "machine">,
    offset: number,
    limit: number,
  ): Promise<FileRead> {
    const key = fileKey(session)
    const known = this.large.get(key) ?? { line: 1, byte: 0 }
    this.large.set(key, known)
    const ran = await this.call<{ code: number | null; stdout: string }>("machine.exec", {
      argv: [
        "sh",
        "-c",
        largeReadScript,
        "sh",
        session.path,
        String(offset),
        String(limit),
        String(known.line),
        String(known.byte),
      ],
      timeout: 30,
      ...(session.machine === null ? {} : { on: session.machine }),
    })
    if (ran.code !== 0) {
      this.large.delete(key)
      throw new Error(`cannot read ${session.path}`)
    }
    // The lines, a line end, then the script's own line.
    const out = decode(ran.stdout)
    const cut = out.lastIndexOf("\n", out.length - 2)
    const [lines, size, ends, first] = out
      .slice(cut + 1)
      .trim()
      .split(" ")
      .map(Number)
    if (
      cut < 0 ||
      lines === undefined ||
      size === undefined ||
      first === undefined ||
      ![lines, size, ends, first].every(Number.isInteger)
    ) {
      throw new Error(`cannot read ${session.path}`)
    }
    // Ending on a line's end, the next line starts where the file ends: the
    // next read counts from there. A file that shrank is counted from its start.
    if (ends === 1) this.large.set(key, { line: lines + 1, byte: size })
    else if (size < known.byte) this.large.set(key, { line: 1, byte: 0 })
    // The last lines were found from the end of a file that grew meanwhile:
    // which lines they are is not known. Read by their numbers instead.
    if (offset <= 0 && ends === 2) {
      return this.readLarge(session, Math.max(1, lines - limit + 1), limit)
    }
    const text = out.slice(0, cut)
    const given = (text.match(/\n/g)?.length ?? 0) + (text !== "" && !text.endsWith("\n") ? 1 : 0)
    return { text, first, last: first + given - 1, lines }
  }

  /**
   * The session a process was resumed from (`--resume <id>` or `-r <id>` in its
   * argv), while the session it now names has no file yet; else undefined.
   */
  private async resumedFrom(
    machine: string | null,
    pid: number,
    path: string,
  ): Promise<string | undefined> {
    // A file too large for file.read is there all the same.
    const exists =
      this.large.has(fileKey({ path, machine })) ||
      (await this.call<FileRead>("file.read", {
        path,
        offset: 1,
        limit: 1,
        ...(machine === null ? {} : { on: machine }),
      }).then(
        () => true,
        (error) => (error as { kind?: unknown } | null)?.kind === "invalid_params",
      ))
    if (exists) return undefined
    try {
      const argv = (
        await this.exec(machine, [
          "sh",
          "-c",
          'tr "\\000" "\\n" < "/proc/$1/cmdline"',
          "sh",
          String(pid),
        ])
      ).split("\n")
      const at = argv.findIndex((arg) => arg === "--resume" || arg === "-r")
      return at >= 0 ? safeSessionId(argv[at + 1]) : undefined
    } catch {
      // No argv to read (another machine without /proc, a gone process): not resumed.
      return undefined
    }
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

  /** Never send on a cached, inferred or borrowed (pre-fork) transcript. */
  async askSession(address: string) {
    const session = await this.find(address, true)
    if (!session || session.kind !== "omp") return session
    const prefix = await this.exec(session.machine, ["awk", ompImportScript, session.path]).catch(
      () => "",
    )
    return { ...session, imported: importedAsks(prefix) }
  }

  /** Older omp extensions have no review hook. Only display the foreground
   * session's own local plan, never a path supplied by the model elsewhere. */
  async ompPlan(address: string): Promise<string | undefined> {
    const session = await this.find(address, true)
    if (session?.kind !== "omp" || session.machine !== null) return
    if (!session.path.startsWith(join(this.home(), ".omp/agent/sessions/"))) return
    // The last mode change can precede many tool calls. Keep the rest of
    // the transcript out of the response, including large image records.
    const mode = await this.exec(null, [
      "awk",
      '/^\\{"type":"mode_change"/ { last=$0 } END { print last }',
      session.path,
    ])
    if (!mode.trim()) return
    const record = JSON.parse(mode)
    if (record.mode !== "plan") return
    const name = /^local:\/\/([\w.-]+\.md)$/.exec(record.data?.planFilePath)?.[1]
    if (!name) return
    const path = join(session.path.slice(0, -6), "local", name)
    // Pin the file before checking it; Darwin's O_NOFOLLOW_ANY checks parents too.
    const file = await open(
      path,
      constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (process.platform === "darwin" ? 0x20000000 : 0),
    )
    try {
      if (!(await file.stat()).isFile()) return
      if (process.platform === "linux" && (await readlink(`/proc/self/fd/${file.fd}`)) !== path)
        return
      const text = await Bun.file(file.fd).slice(0, 128_000).text()
      return text.trim()
    } finally {
      await file.close()
    }
  }

  private async find(address: string, bound = false): Promise<Session | undefined> {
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
      record.foreground?.name !== "claude" &&
      record.foreground?.name !== "omp"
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
    // No claude there: an omp agent, omp itself in the foreground or under the shell throne starts it in.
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
        if (machine === null) {
          const live = await readOmp(this.home(), address, omp)
          const path = live?.file && ompSessionPath(live.file)
          if (path) return { id: ompSessionId(path), path, machine, kind: "omp", ompPid: omp }
        }
        const path = ompSessionPath(
          (
            await this.exec(machine, [
              "sh",
              "-c",
              ompSessionScript,
              "sh",
              String(omp),
              bound ? "bound" : "",
            ])
          ).trim(),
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
          // `--resume <old> --fork-session` names a new session whose file is
          // written only with its first new message. Until then the history it
          // carries is the session it resumed, so that one is read.
          if (bound) return { id, path, machine }
          const resumed = await this.resumedFrom(machine, pid, path)
          if (resumed) {
            const old = this.claudePath(
              machine,
              "projects",
              projectSlug(parsed.cwd),
              `${resumed}.jsonl`,
            )
            return { id: resumed, path: old, machine }
          }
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
    if (bound || record.foreground?.name !== "claude") return undefined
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

  /** Don't attach an in-flight reply to the previous conversation during a session switch. */
  async ompStream(address: string, after: number) {
    const session = await this.session(address)
    const live = session?.ompPid && (await readOmp(this.home(), address, session.ompPid, after))
    if (!session || !live || live.file !== session.path) {
      if (live) this.sessions.delete(address)
      return { events: [], next: 0, session: null }
    }
    const { file: _, ...read } = live
    return { ...read, session: session.id }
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
          records.push({ type: "throne-elided", line: next, reason: "too long to read" })
          next += 1
        }
        break
      }
      const line = text.slice(from, end)
      from = end + 1
      if (bytes > 0 && bytes + line.length > pageBytes) break
      const number = next
      next += 1
      if (line.trim() === "") continue
      try {
        const parsed: unknown = JSON.parse(line)
        // An omp session's records are read as Claude Code's, which the chat renders.
        for (const one of markImages(
          session.kind === "omp" ? ompToClaude(parsed) : [parsed],
          at(number),
        )) {
          const record = elide(one)
          bytes += Math.min(line.length, JSON.stringify(record).length)
          records.push(record)
        }
      } catch {
        // A line that is not JSON carries nothing to show.
      }
    }
    const older =
      start === 1 && session.kind === "omp" && text.includes('"approvedPlanFilePath"')
        ? await this.planningCursor(session)
        : null
    return {
      records,
      cursor: at(next),
      session: session.id,
      more: next <= file.lines,
      ...(older ? { older } : {}),
    }
  }

  private async planningSession(session: Session): Promise<Session | undefined> {
    if (session.kind !== "omp" || !ompSessionPath(session.path)) return
    const output = await this.exec(session.machine, [
      "sh",
      "-c",
      ompPlanningScript,
      "sh",
      session.path,
    ]).catch(() => "")
    const id = ompPlanningId(output)
    if (!id) return
    const path = join(dirname(session.path), `${id}.jsonl`)
    return { id, path, machine: session.machine, kind: "omp" }
  }

  // A cursor or image ref is untrusted. Walk only verified handoffs, never
  // turn a client-supplied session id into a sibling file path.
  private async ancestor(session: Session, id: string) {
    let prior = await this.planningSession(session)
    while (prior && prior.id !== id) prior = await this.planningSession(prior)
    return prior
  }

  private async planningCursor(session: Session) {
    const prior = await this.planningSession(session)
    if (!prior) return null
    const head = await this.read(prior, 1, 1).catch(() => undefined)
    return head ? `${prior.id}:${head.lines + 1}` : null
  }

  /** A run of whole lines as records, in order; the line numbers they came from. */
  private parseLines(session: Session, text: string, first: number) {
    const parsed: Array<{ line: number; records: ReadonlyArray<unknown>; size: number }> = []
    let line = first
    for (const raw of text.split("\n")) {
      if (raw.trim() !== "") {
        try {
          const value: unknown = JSON.parse(raw)
          const records = markImages(
            session.kind === "omp" ? ompToClaude(value) : [value],
            `${session.id}:${line}`,
          ).map((one) => elide(one))
          parsed.push({
            line,
            records,
            size: Math.min(raw.length, JSON.stringify(records).length),
          })
        } catch {
          // A line that is not JSON carries nothing to show.
        }
      }
      line += 1
    }
    return parsed
  }

  /**
   * The newest records, read from the file's end at once rather than paged up
   * from its first line: what a chat opens on. `cursor` follows on from the
   * last whole line; `older` reads further back. A page holds at most
   * `pageLines` lines and `pageBytes` of records, the newest kept.
   */
  /** False only when its transcript file is surely not there: nothing was said yet. */
  async written(session: Session): Promise<boolean> {
    const found = await this.exec(session.machine, [
      "sh",
      "-c",
      'case $1 in "~"/*) f=$HOME/${1#??} ;; *) f=$1 ;; esac; test -f "$f" && echo y || echo n',
      "sh",
      session.path,
    ]).catch(() => "")
    return found.trim() !== "n"
  }

  async tail(session: Session): Promise<TranscriptPage> {
    const at = (line: number) => `${session.id}:${line}`
    const last = await this.readLast(session, pageLines).catch(() => undefined)
    if (!last || last.lines === 0) {
      return { records: [], cursor: at(1), session: session.id, more: false, older: null }
    }
    return this.before(session, at(last.lines + 1), true, last)
  }

  /**
   * The page that ends just before `before` (`<session>:<line>`, exclusive):
   * scrolling a chat back. Its `older` reads on further back; its `cursor`,
   * for a tail, is where following the file forward goes on.
   */
  async before(
    session: Session,
    before: string,
    following = false,
    /** The range's first read, when a tail already made it. */
    read?: FileRead,
  ): Promise<TranscriptPage> {
    const match = /^([A-Za-z0-9_-]{1,128}):(\d{1,9})$/.exec(before)
    const at = (line: number) => `${session.id}:${line}`
    if (match && match[1] !== session.id && session.kind === "omp") {
      const prior = await this.ancestor(session, match[1]!)
      if (prior) return this.before(prior, before)
    }
    if (!match || match[1] !== session.id) {
      return { records: [], cursor: at(1), session: session.id, more: false, older: null }
    }
    let end = Number(match[2])
    const start = Math.max(1, end - pageLines)
    if (end <= start) {
      return { records: [], cursor: at(end), session: session.id, more: false, older: null }
    }
    // Read the range forward. A line too long for herdr-core to hand over ends
    // its read early: it is marked elided and the read goes on after it.
    const lines: Array<{ line: number; records: ReadonlyArray<unknown>; size: number }> = []
    let pos = start
    let checkHandoff = false
    while (pos < end) {
      const file =
        read !== undefined && read.first === pos
          ? read
          : await this.read(session, pos, end - pos).catch(() => undefined)
      read = undefined
      if (!file) break
      const text = file.text
      // The oldest page can be just the title, with the approval on the
      // next page. Only rule it out from a complete file.
      if (
        start === 1 &&
        session.kind === "omp" &&
        (end <= file.lines || text.includes('"approvedPlanFilePath"'))
      )
        checkHandoff = true
      const whole = text.lastIndexOf("\n") + 1
      const count = text.slice(0, whole).match(/\n/g)?.length ?? 0
      lines.push(...this.parseLines(session, text.slice(0, Math.max(0, whole - 1)), pos))
      pos += count
      if (pos >= end) break
      // Whole lines, but fewer than asked: herdr-core's own limit. Read on.
      if (whole === text.length) {
        if (count === 0) break
        continue
      }
      if (following && pos === end - 1) {
        // The last line, still being written: following picks it up next.
        end = pos
        break
      }
      if (count === 0) {
        lines.push({
          line: pos,
          records: [{ type: "throne-elided", line: pos, reason: "too long to read" }],
          size: 0,
        })
        pos += 1
      }
    }
    // Newest first until the page is full; then in order.
    const kept: typeof lines = []
    let bytes = 0
    for (let at_ = lines.length - 1; at_ >= 0; at_ -= 1) {
      const one = lines[at_]!
      if (kept.length > 0 && bytes + one.size > pageBytes) break
      kept.unshift(one)
      bytes += one.size
    }
    const first = kept[0]?.line ?? start
    const from = kept.length === lines.length ? start : first
    return {
      records: kept.flatMap((one) => one.records),
      cursor: at(end),
      session: session.id,
      more: false,
      older: from > 1 ? at(from) : checkHandoff ? await this.planningCursor(session) : null,
    }
  }

  /**
   * The bytes of one image a page marked (`<session>:<line>:<n>`), read from
   * its line alone; undefined when the ref is of another session, the line is
   * not whole JSON (or past herdr-core's 8 MB read), or holds no such image.
   */
  async image(
    session: Session,
    ref: string,
  ): Promise<{ mediaType: string; data: string } | undefined> {
    const match = /^([A-Za-z0-9_-]{1,128}):(\d{1,9}):(\d{1,4})$/.exec(ref)
    if (!match) return undefined
    if (match[1] !== session.id) {
      const prior = await this.ancestor(session, match[1]!)
      return prior ? this.image(prior, ref) : undefined
    }
    const file = await this.read(session, Number(match[2]), 1).catch(() => undefined)
    if (!file) return undefined
    const end = file.text.indexOf("\n")
    let value: unknown
    try {
      value = JSON.parse(end < 0 ? file.text : file.text.slice(0, end))
    } catch {
      return undefined
    }
    const found = imageOf(session.kind === "omp" ? ompToClaude(value) : [value], Number(match[3]))
    if (!found || session.kind !== "omp") return found
    // omp keeps an image's bytes beside its sessions and names them in the record.
    const blob = ompBlobPath(session.path, found.data)
    return blob ? this.blob(session, blob, found.mediaType) : found
  }

  /** One of omp's blobs as base64, or undefined when it is missing or past machine.exec's 8 MB of output. */
  private async blob(
    session: Pick<Session, "machine">,
    path: string,
    mediaType: string,
  ): Promise<{ mediaType: string; data: string } | undefined> {
    const ran = await this.call<{ code: number | null; stdout: string }>("machine.exec", {
      argv: ["head", "-c", String(blobMax + 1), "--", path],
      timeout: 30,
      ...(session.machine === null ? {} : { on: session.machine }),
    })
    // machine.exec hands its output over as base64: the blob's own.
    if (ran.code !== 0 || ran.stdout === "" || (ran.stdout.length / 4) * 3 > blobMax)
      return undefined
    return { mediaType, data: ran.stdout }
  }

  /**
   * Background agents can append whole pages of bookkeeping after turn_duration.
   * Walk back only to the newest main-turn record. Never use an older marker
   * across a gap in the read or if the transcript grew while looking back.
   */
  async turnEnded(session: Session): Promise<boolean> {
    if (session.kind === "omp") return false
    let file = await this.readLast(session, 32)
    const lines = file.lines
    let end = lines
    while (end > 0) {
      if (file.lines !== lines) return false
      if (file.last !== end || !file.text.endsWith("\n")) {
        // A large record can exhaust the byte limit before the requested end.
        const count = Math.floor((end - file.first + 1) / 2)
        if (count < 1) return false
        file = await this.read(session, end - count + 1, count)
        continue
      }
      let pos = file.text.length - 1
      while (pos > 0) {
        const start = file.text.lastIndexOf("\n", pos - 1) + 1
        const line = file.text.slice(start, pos)
        pos = start - 1
        if (!line.trim()) continue
        let record: unknown
        try {
          record = JSON.parse(line)
        } catch {
          // As in page(), skip a malformed line, not the rest of the log.
          continue
        }
        const ended = mainTurnEnded(record)
        if (ended !== undefined) return ended
      }
      end = file.first - 1
      if (end === 0) break
      const count = Math.min(end, pageLines)
      file = await this.read(session, end - count + 1, count)
    }
    return false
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
