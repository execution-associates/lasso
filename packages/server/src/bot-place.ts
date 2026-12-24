// Where a bot runs, as Chat reaches it (chat's bot-door.ts): its own
// terminal, typed into through herdr-core's `terminal.send` (the path the
// `[throne inbox]` lines take), and its folder, on whichever machine it runs,
// through herdr-core's `machine.exec` there. Three things are done in the
// folder and nothing else, each confined however the bot or anyone else
// arranged it:
//
// - an incoming file is saved, never over another, under
//   .throne-chat/inbox/<id>/, and only once the folder is where it should be
//   with every link resolved;
// - an outgoing file is read only when, every link resolved, it is a regular
//   file inside .throne-chat/outbox/;
// - a watch's command runs with only PATH, HOME, LANG and TZ as that machine
//   has them and the names of the job and the bot (THRONE_JOB, THRONE_BOT),
//   stdin closed; herdr-core ends it and everything it started at its
//   timeout (TERM, then KILL), and its output is kept to 64 KiB.
//
// Every refusal is a PlaceError in words the bot may read, and names no more
// of a path than its last segment.
import type { BotPlace, WatchResult } from "@throne/chat-server"
import { INBOX_DIR, PlaceError } from "@throne/chat-server"
import type { Terminal } from "@throne/protocol"
import { FORMER_NAME, formerName } from "@throne/protocol"

export const OUTPUT_CAP = 64 * 1024
export const TRUNCATED_TAG = "\n[output cut off at 64 KiB]"
/** What a command inherits when its machine's shell has no PATH. */
export const DEFAULT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
/**
 * The label on a bot's terminal whose session was started with throne-chat's
 * HTTP entry, so it can answer a line typed to it. One without it (started
 * before, or never connected) is typed nothing: its events wait.
 */
export const chatLabel = "throne.chat"
export const chatByLines = "lines"
export const hearsLines = (terminal: Terminal): boolean =>
  terminal.labels[chatLabel] === chatByLines
/** The most of a file one `machine.exec` carries: herdr-core takes and gives 8 MiB. */
export const CHUNK_BYTES = 6 * 1024 * 1024
/** herdr-core's longest `machine.exec`: a watch's timeout is held to it. */
export const EXEC_MAX_SECONDS = 600
/** How long after a terminal appears before anything is typed into it. */
export const SETTLE_MS = 3000

type WatchRun = Parameters<BotPlace["runWatch"]>[0]

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

interface ExecResult {
  readonly code: number | null
  readonly signal?: number | null
  readonly stdout?: string
  readonly stderr?: string
  readonly timed_out?: boolean
  readonly truncated?: boolean
  readonly ms?: number
}

/** A file name with nothing in it that could name another folder. */
export function localName(raw: string): string {
  const cut = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"))
  const last = cut >= 0 ? raw.slice(cut + 1) : raw
  const name = last.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "")
  const kept = name.slice(0, 100)
  return kept === "" ? "file" : kept
}

/** The outbox, and the one of a session from before throne had its name. */
const FORMER_OUTBOX = `.${FORMER_NAME}-chat/outbox`
const OUTBOXES = [".throne-chat/outbox", FORMER_OUTBOX]

/**
 * The outbox path a bot named, as one inside `.throne-chat/outbox/`, relative
 * to its folder: "report.pdf", ".throne-chat/outbox/report.pdf" and its
 * absolute path name the same file. Whether it really is in there, every link
 * resolved, is checked where the file is.
 */
export function outboxCandidate(root: string, path: string): string {
  if (path === "") throw new PlaceError("no file was named")
  const base = `${root.replace(/\/+$/, "")}/`
  if (path.startsWith("/")) return path
  if (OUTBOXES.some((dir) => path.replace(/^\.\//, "").startsWith(`${dir}/`))) {
    return base + path.replace(/^\.\//, "")
  }
  return `${base}.throne-chat/outbox/${path}`
}

const decode = (base64: string | undefined): Uint8Array =>
  new Uint8Array(Buffer.from(base64 ?? "", "base64"))
const text = (base64: string | undefined): string =>
  Buffer.from(base64 ?? "", "base64").toString("utf8")

// Each script takes its paths as arguments, never in its text, and says what
// went wrong on stderr in the words a PlaceError carries (exit 3).

/** $1 the bot's folder, $2 the inbox folder's name, $3 the file's name, $4 the size on stdin; the first bytes there. */
export const inboxScript = `set -u
fail() { printf '%s' "$1" >&2; exit 3; }
real_root=$(cd "$1" 2>/dev/null && pwd -P) || fail "the bot's folder could not be read"
umask 077
# One level at a time, and never through a link: nothing is made outside the folder.
dir=$real_root
for part in .throne-chat inbox "$2"; do
  dir="$dir/$part"
  [ -L "$dir" ] && fail ".throne-chat/inbox does not lead where it should"
  [ -d "$dir" ] || mkdir "$dir" 2>/dev/null || [ -d "$dir" ] || fail "the inbox folder could not be made"
  [ -L "$dir" ] && fail ".throne-chat/inbox does not lead where it should"
done
real_dir=$(cd "$dir" 2>/dev/null && pwd -P) || fail "the inbox folder could not be made"
[ "$real_dir" = "$dir" ] || fail ".throne-chat/inbox does not lead where it should"
i=0
while [ "$i" -lt 1000 ]; do
  if [ "$i" -eq 0 ]; then name=$3; else name="$i-$3"; fi
  file="$real_dir/$name"
  if (set -C; cat >"$file") 2>/dev/null; then
    if [ "$(wc -c <"$file" | tr -d ' ')" != "$4" ]; then rm -f "$file"; fail "the file did not arrive whole"; fi
    printf '.throne-chat/inbox/%s/%s' "$2" "$name"
    exit 0
  fi
  [ -e "$file" ] || [ -L "$file" ] || fail "the file could not be made"
  i=$((i + 1))
done
fail "too many files of that name"`

/**
 * $1 the bot's folder, $2 the file's path in it as `inboxScript` printed it,
 * $3 its size so far, $4 the size on stdin; the next bytes of a large file there.
 */
export const appendScript = `set -u
fail() { printf '%s' "$1" >&2; exit 3; }
real_root=$(cd "$1" 2>/dev/null && pwd -P) || fail "the bot's folder could not be read"
file="$real_root/$2"
dir=$(dirname "$file")
[ "$(cd "$dir" 2>/dev/null && pwd -P)" = "$dir" ] || fail ".throne-chat/inbox does not lead where it should"
[ -f "$file" ] && [ ! -L "$file" ] && [ "$(wc -c <"$file" | tr -d ' ')" = "$3" ] || fail "the file changed while it was written"
cat >>"$file" || { rm -f "$file"; fail "the file did not arrive whole"; }
if [ "$(wc -c <"$file" | tr -d ' ')" != "$(($3 + $4))" ]; then rm -f "$file"; fail "the file did not arrive whole"; fi`

/**
 * $1 the bot's folder, $2 the file as it would be in the outbox, $3 the most
 * bytes, $4 the words for a missing one, $5 where to start and $6 how much;
 * prints that of the file, and its whole size on stderr. Every link along the way is followed (at most 40)
 * before the file is judged, and what is read is what was judged.
 */
export const outboxScript = `set -u
fail() { printf '%s' "$1" >&2; exit 3; }
real_root=$(cd "$1" 2>/dev/null && pwd -P) || fail "the bot's folder could not be read"
outbox=.throne-chat/outbox
# A session started before throne had its name keeps its files in the former outbox.
case $2 in
  */${FORMER_OUTBOX}/*) outbox=${FORMER_OUTBOX} ;;
  */.throne-chat/outbox/*)
    was="\${2%%/.throne-chat/outbox/*}/${FORMER_OUTBOX}/\${2#*/.throne-chat/outbox/}"
    if [ ! -e "$2" ] && [ ! -L "$2" ] && [ -e "$was" ]; then
      outbox=${FORMER_OUTBOX}
      set -- "$1" "$was" "$3" "$4" "$5" "$6"
    fi ;;
esac
base="$real_root/$outbox"
real_base=$(cd "$base" 2>/dev/null && pwd -P) || fail "there is no .throne-chat/outbox/ folder: create it and put the file there first"
[ "$real_base" = "$base" ] || fail ".throne-chat/outbox does not lead where it should"
p=$2
n=0
while [ -L "$p" ]; do
  n=$((n + 1))
  [ "$n" -le 40 ] || fail "$4"
  t=$(readlink "$p") || fail "$4"
  case $t in /*) p=$t ;; *) p="$(dirname "$p")/$t" ;; esac
done
d=$(cd "$(dirname "$p")" 2>/dev/null && pwd -P) || fail "$4"
real="$d/$(basename "$p")"
case $real in "$base"/*) ;; *) fail "only files inside .throne-chat/outbox/ can be attached" ;; esac
[ -e "$real" ] || fail "$4"
[ -f "$real" ] || fail "that is not a file"
size=$(wc -c <"$real" | tr -d ' ') || fail "that file could not be read"
[ "$size" -le "$3" ] || fail "that file is over the size limit"
printf '%s' "$size" >&2
tail -c "+$(($5 + 1))" "$real" | head -c "$6"`

/**
 * $1 the command, $2 the job, $3 the bot: runs it with sh -c and nothing of
 * the environment but PATH, HOME, LANG, TZ, THRONE_JOB and THRONE_BOT.
 */
export const watchScript = `cmd=$1 job=$2 bot=$3
set -- "PATH=\${PATH:-${DEFAULT_PATH}}"
[ -n "\${HOME:-}" ] && set -- "$@" "HOME=$HOME"
[ -n "\${LANG:-}" ] && set -- "$@" "LANG=$LANG"
[ -n "\${TZ:-}" ] && set -- "$@" "TZ=$TZ"
exec env -i "$@" "THRONE_JOB=$job" "THRONE_BOT=$bot" "${formerName("THRONE_JOB")}=$job" "${formerName("THRONE_BOT")}=$bot" sh -c "$cmd" </dev/null 2>&1`

/** The output of a watch as it is reported: valid UTF-8, at most the cap, and marked when it was cut. */
export function cappedOutput(bytes: Uint8Array, truncated: boolean): string {
  const cut = bytes.byteLength > OUTPUT_CAP
  const kept = cut ? bytes.subarray(0, OUTPUT_CAP) : bytes
  const out = new TextDecoder("utf-8", { fatal: false }).decode(kept)
  return cut || truncated ? out + TRUNCATED_TAG : out
}

export interface BotPlaceDeps {
  readonly call: Call
  /** The bot's own live terminal, its folder and its machine (null for this one). */
  readonly terminal: Terminal
  readonly folder: string
  readonly machine: string | null
  /** For a bot that runs omp on this machine: hands the line to its session through throne's extension. */
  readonly inject?: (line: string, id: number) => Promise<boolean>
  /** Presses a permission verdict in the bot's terminal (bot-permissions.ts). */
  readonly answerPermission?: (requestId: string, behavior: "allow" | "deny") => Promise<void>
  readonly now?: () => number
}

/** Whether a bot's terminal can be typed into now: up long enough, reporting a status, no dialog up. */
export function canType(terminal: Terminal, now: number): boolean {
  if (!terminal.live) return false
  if (now - terminal.createdMs < SETTLE_MS) return false
  const state = terminal.status?.state
  return state !== undefined && state !== "blocked"
}

export function botPlace(deps: BotPlaceDeps): BotPlace {
  const { call, terminal, folder, machine } = deps
  const on = machine === null ? {} : { on: machine }
  const exec = (argv: ReadonlyArray<string>, timeout: number, input?: Uint8Array) =>
    call<ExecResult>("machine.exec", {
      argv,
      cwd: folder,
      timeout,
      ...on,
      ...(input === undefined ? {} : { input: Buffer.from(input).toString("base64") }),
    })
  const refusal = (ran: ExecResult, fallback: string): PlaceError =>
    new PlaceError(ran.code === 3 ? text(ran.stderr).trim().slice(0, 300) || fallback : fallback)

  return {
    hears: hearsLines(terminal),

    async send(line, event) {
      if (!hearsLines(terminal)) return false
      if (!canType(terminal, (deps.now ?? Date.now)())) return false
      if (deps.inject) return deps.inject(line, event.id)
      try {
        await call("terminal.send", { terminal: terminal.address, text: line })
        return true
      } catch {
        // Blocked on a dialog, a person's draft held too long, or gone: tried again.
        return false
      }
    },

    async saveInbox(dir, name, bytes) {
      if (!INBOX_DIR.test(dir)) throw new PlaceError("that id is not one a folder is made for")
      const file = localName(name)
      const first = bytes.subarray(0, CHUNK_BYTES)
      const ran = await exec(
        ["sh", "-c", inboxScript, "sh", folder, dir, file, String(first.byteLength)],
        60,
        first,
      )
      if (ran.code !== 0) throw refusal(ran, "the file could not be made")
      const path = text(ran.stdout)
      // Where it says it is must be where it was told to put it.
      const expected = `.throne-chat/inbox/${dir}/`
      const rest = path.slice(expected.length)
      if (!path.startsWith(expected) || rest.includes("/") || localName(rest) !== rest) {
        throw new PlaceError("the file landed outside the inbox")
      }
      for (let at = first.byteLength; at < bytes.byteLength; at += CHUNK_BYTES) {
        const chunk = bytes.subarray(at, at + CHUNK_BYTES)
        const more = await exec(
          ["sh", "-c", appendScript, "sh", folder, path, String(at), String(chunk.byteLength)],
          60,
          chunk,
        )
        if (more.code !== 0) throw refusal(more, "the file did not arrive whole")
      }
      return path
    },

    async readOutbox(path, maxBytes) {
      const candidate = outboxCandidate(folder, path)
      const missing = `no such file in .throne-chat/outbox/: ${localName(path)}`
      const chunks: Uint8Array[] = []
      let at = 0
      let size = 0
      do {
        const ran = await exec(
          ["sh", "-c", outboxScript, "sh"].concat(
            folder,
            candidate,
            String(maxBytes),
            missing,
            String(at),
            String(CHUNK_BYTES),
          ),
          60,
        )
        if (ran.code !== 0) throw refusal(ran, "that file could not be read")
        const now = Number(text(ran.stderr))
        const chunk = decode(ran.stdout)
        if (ran.truncated || (at > 0 && now !== size) || (chunk.byteLength === 0 && now > at)) {
          throw new PlaceError("that file changed while it was read")
        }
        size = now
        chunks.push(chunk)
        at += chunk.byteLength
      } while (at < size)
      return { bytes: new Uint8Array(Buffer.concat(chunks)), name: localName(path) }
    },

    async runWatch(run: WatchRun): Promise<WatchResult> {
      const seconds = Math.min(
        run.timeout_seconds > 0 && run.timeout_seconds <= 15 * 60 ? run.timeout_seconds : 120,
        EXEC_MAX_SECONDS,
      )
      const started = (deps.now ?? Date.now)()
      let ran: ExecResult
      try {
        ran = await exec(["sh", "-c", watchScript, "sh", run.command, run.job, run.bot], seconds)
      } catch {
        return {
          exit_code: 127,
          timed_out: false,
          output: "the command could not be started\n",
          ms: (deps.now ?? Date.now)() - started,
        }
      }
      const timedOut = ran.timed_out === true
      const code = timedOut ? 124 : (ran.code ?? (ran.signal ? 128 + ran.signal : 1))
      return {
        exit_code: code,
        timed_out: timedOut,
        output: cappedOutput(decode(ran.stdout), ran.truncated === true),
        ms: ran.ms ?? (deps.now ?? Date.now)() - started,
      }
    },

    ...(deps.answerPermission ? { answerPermission: deps.answerPermission } : {}),
  }
}
