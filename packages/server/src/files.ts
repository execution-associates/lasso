// A page's Files tab: a folder's entries, a file's text or picture, a
// save that never clobbers a newer copy, and `open_file`, by which an agent
// shows the person a file. Everything goes through herdr-core (`machine.exec`,
// `file.read`, `file.write`) with `on`, so an agent on another machine is read
// on that machine, exactly as one here. Like today's throne, it reads and
// writes as the person throne runs as, behind the same door as the rest of
// `/api` and `/mcp`; a save never goes through a symlink.
import { stat } from "node:fs/promises"
import { createHash } from "node:crypto"
import { dirname, isAbsolute, normalize, posix } from "node:path"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { mediaOf, type MediaKind, openBytes } from "./file-media.ts"

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

export interface FileEntry {
  readonly name: string
  readonly dir: boolean
  readonly link: boolean
  /** Hidden by the folder's git ignore rules. */
  readonly ignored: boolean
}

export type FileContent =
  | {
      readonly kind: "text"
      readonly path: string
      readonly text: string
      readonly version: string
    }
  | {
      /** A picture, video, sound or PDF: the viewer reads its bytes from /api/file/raw. */
      readonly kind: "media"
      readonly path: string
      readonly media: MediaKind
      readonly mediaType: string
      readonly size: number
      readonly version: string
    }
  | { readonly kind: "binary"; readonly path: string; readonly size: number | null }
  | { readonly kind: "missing"; readonly path: string }

/** What a viewer is asked to open (open_file). */
export interface OpenRequest {
  readonly seq: number
  readonly path: string
  readonly host: string | null
  readonly line: number | null
  /** The terminal it came from, when throne knows it: its page's pane shows it. */
  readonly terminal: string | null
  /** An opened page (open_page), shown in its own tab, in place of the Files: a file, or an address (url). */
  readonly page?: {
    readonly id: string
    readonly title: string
    readonly openedAt: number
    readonly url?: string
  }
}

/** A file's version: the hash of its bytes, so a save can tell it changed. */
export const versionOf = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 32)

const on = (host: string | null) => (host === null ? {} : { on: host })

const decode = (base64: string): string => Buffer.from(base64, "base64").toString("utf8")

const absolute = (path: string): string => {
  if (!isAbsolute(path)) throw new ActionError("a path is absolute")
  return normalize(path)
}

// One folder's entries and, inside a git work tree, which its ignore rules hide.
// Names holding a tab or a newline are left out rather than misread.
const listScript = [
  'cd -- "$1" 2>/dev/null || { echo NODIR; exit 0; }',
  'for f in .* *; do case "$f" in .|..) continue;; esac; [ -e "$f" ] || [ -L "$f" ] || continue',
  '  if [ -d "$f" ]; then t=d; else t=f; fi; if [ -L "$f" ]; then l=1; else l=0; fi',
  '  printf \'%s\\t%s\\t%s\\n\' "$t" "$l" "$f"; done',
  "echo IGNORED",
  "if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then ls -1A | git check-ignore --stdin 2>/dev/null; fi",
].join("\n")

// Whether a save would go through a link: the file itself, or a folder on the way.
const linkScript = [
  '[ -L "$1" ] && echo LINK',
  'd=$(dirname -- "$1"); mkdir -p -- "$d" 2>/dev/null; (cd -- "$d" 2>/dev/null && pwd -P)',
].join("\n")

// A typed path: ~ is the home folder of the person throne runs as on that
// machine; the answer says whether it names a folder, a file or nothing.
const findScript = [
  'p="$1"',
  'case "$p" in "~") p="$HOME";; "~/"*) p="$HOME/${p#"~/"}";; esac',
  'if [ -d "$p" ]; then t=dir; elif [ -e "$p" ] || [ -L "$p" ]; then t=file; else t=none; fi',
  'printf \'%s\\t%s\' "$t" "$p"',
].join("\n")

export class Files {
  private seq = 0
  private readonly listeners = new Set<(request: OpenRequest) => void>()

  constructor(private readonly call: Call) {}

  private async exec(host: string | null, argv: ReadonlyArray<string>) {
    const ran = await this.call<{ code: number | null; stdout: string; timed_out?: boolean }>(
      "machine.exec",
      { argv, timeout: 15, ...on(host) },
    )
    if (ran.timed_out) throw new ActionError("the machine took too long to answer", 504)
    return { code: ran.code, stdout: decode(ran.stdout) }
  }

  async hasEntry(host: string | null, path: string) {
    return !!(await openBytes(this.call, host, posix.join(path, "index.html"), path).catch(
      () => undefined,
    ))
  }

  /** What is at a path, or undefined when its machine can't be asked. */
  async kind(host: string | null, path: string): Promise<"dir" | "file" | "none" | undefined> {
    if (host !== null) return (await this.find(host, path, null).catch(() => undefined))?.kind
    try {
      return (await stat(path)).isDirectory() ? "dir" : "file"
    } catch (error) {
      const code = (error as { code?: string }).code
      return code === "ENOENT" || code === "ENOTDIR" ? "none" : undefined
    }
  }

  /** A folder's entries, folders first, then by name. */
  async list(host: string | null, path: string): Promise<{ path: string; entries: FileEntry[] }> {
    const dir = absolute(path)
    const ran = await this.exec(host, ["sh", "-c", listScript, "sh", dir])
    if (ran.stdout.startsWith("NODIR")) throw new ActionError(`no folder ${dir}`, 404)
    const [listed = "", ignoredText = ""] = ran.stdout.split("IGNORED\n")
    const ignored = new Set(ignoredText.split("\n").filter((one) => one !== ""))
    const entries = listed
      .split("\n")
      .map((line) => line.split("\t"))
      .filter((parts) => parts.length === 3 && parts[2] !== "")
      .map(([type, link, name]) => ({
        name: name!,
        dir: type === "d",
        link: link === "1",
        ignored: ignored.has(name!) || ignored.has(`${name}/`),
      }))
      .toSorted((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
    return { path: dir, entries }
  }

  /**
   * Where a typed path leads: absolute, or from the home folder (~), or from
   * `from` when it is relative. Says whether it is a folder, a file or nothing.
   */
  async find(
    host: string | null,
    path: string,
    from: string | null,
  ): Promise<{ path: string; kind: "dir" | "file" | "none" }> {
    const typed = path.trim()
    if (typed === "") throw new ActionError("a path to go to")
    const start =
      typed === "~" || typed.startsWith("~/") || isAbsolute(typed)
        ? typed
        : from !== null && isAbsolute(from)
          ? posix.join(from, typed)
          : (() => {
              throw new ActionError("a relative path needs a folder to start from")
            })()
    const ran = await this.exec(host, ["sh", "-c", findScript, "sh", start])
    const [kind = "none", found = ""] = ran.stdout.split("\t")
    if (!isAbsolute(found)) throw new ActionError(`no path ${typed}`, 404)
    const full = normalize(found)
    const clean = full.length > 1 && full.endsWith("/") ? full.slice(0, -1) : full
    return { path: clean, kind: kind === "dir" ? "dir" : kind === "file" ? "file" : "none" }
  }

  /** A file as the viewer shows it: its text, its picture, or that it is neither. */
  async read(host: string | null, path: string): Promise<FileContent> {
    const file = absolute(path)
    const media = mediaOf(file)
    if (media !== undefined) {
      const bytes = await openBytes(this.call, host, file).catch(() => undefined)
      if (!bytes) return { kind: "missing", path: file }
      return {
        kind: "media",
        path: file,
        media: media.kind,
        mediaType: media.type,
        size: bytes.size,
        version: `${bytes.size}-${Math.floor(bytes.mtime)}`,
      }
    }
    try {
      const got = await this.call<{ text: string }>("file.read", { path: file, ...on(host) })
      return { kind: "text", path: file, text: got.text, version: versionOf(got.text) }
    } catch (error) {
      const kind = (error as { kind?: string }).kind
      if (kind === "not_found") return { kind: "missing", path: file }
      if (kind === "not_text") {
        const bytes = await openBytes(this.call, host, file).catch(() => undefined)
        return { kind: "binary", path: file, size: bytes?.size ?? null }
      }
      throw error
    }
  }

  /**
   * Saves text over the version the editor started from. A file that changed
   * meanwhile is not overwritten (409, with its version now); a new file has
   * the base "". Never through a symlink, the file's or a folder's.
   */
  async write(
    host: string | null,
    path: string,
    text: string,
    base: string,
  ): Promise<{ path: string; version: string }> {
    const file = absolute(path)
    const now = await this.read(host, file)
    const current = now.kind === "text" ? now.version : ""
    if (now.kind === "binary" || now.kind === "media")
      throw new ActionError("throne edits text files only")
    if (current !== base) {
      throw new ActionError(
        now.kind === "missing"
          ? "the file was removed since it was opened"
          : "the file changed since it was opened; reload it first",
        409,
      )
    }
    const links = await this.exec(host, ["sh", "-c", linkScript, "sh", file])
    const lines = links.stdout.split("\n").filter((one) => one !== "")
    if (lines.includes("LINK")) throw new ActionError("throne does not save through a link")
    const real = lines.at(-1)
    if (real === undefined || posix.normalize(real) !== posix.normalize(dirname(file))) {
      throw new ActionError(
        "the file's folder is reached through a link; throne does not save there",
      )
    }
    await this.call("file.write", {
      path: file,
      data: Buffer.from(text, "utf8").toString("base64"),
      ...on(host),
    })
    return { path: file, version: versionOf(text) }
  }

  /** Asks every page that is open to show a file; how many took the request. */
  open(request: Omit<OpenRequest, "seq">): number {
    this.seq += 1
    const sent = { ...request, seq: this.seq }
    for (const listener of this.listeners) listener(sent)
    return this.listeners.size
  }

  /** A page's interest in open requests, for as long as it listens. */
  watch(listener: (request: OpenRequest) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

const Host = Schema.optionalKey(Schema.NullOr(Schema.String))

export interface FileActionDeps {
  readonly files: Files
  /**
   * The terminal running a Claude Code session, its machine and folder: how an
   * agent's open_file (sent by throne's mod with its session id) finds where it is.
   */
  readonly sessionTerminal: (
    session: string,
  ) => Promise<{ address: string; machine: string | null; cwd: string | null } | undefined>
  /** A terminal's machine and folder, by its address. */
  readonly terminalAt: (
    address: string,
  ) => { address: string; machine: string | null; cwd: string | null } | undefined
}

export function fileActions(deps: FileActionDeps): ReadonlyArray<ThroneAction> {
  const hostOf = (host: string | null | undefined) =>
    host === undefined || host === null || host === "" || host === "local" ? null : host
  return [
    action({
      name: "list_files",
      description:
        "A folder's entries on a machine (host: a machine name; omitted, this one): name, whether it is a folder or a link, and whether git ignores it.",
      method: "GET",
      path: "files",
      input: Schema.Struct({ path: Schema.String, host: Host }),
      run: ({ path, host }) => deps.files.list(hostOf(host), path),
    }),
    action({
      name: "find_path",
      description:
        "Where a typed path leads on a machine: ~ is the home folder there, a relative path is from `from`. Answers the absolute path and whether it is a folder (dir), a file, or nothing (none).",
      method: "GET",
      path: "files/find",
      input: Schema.Struct({
        path: Schema.String,
        host: Host,
        from: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
      run: ({ path, host, from }) => deps.files.find(hostOf(host), path, from ?? null),
    }),
    action({
      name: "read_file",
      description:
        "A file on a machine as the Files tab shows it: its text (with a version to save against); for a picture, video, sound or PDF its kind, type and size (its bytes are at /api/file/raw?path=…&host=…, with Range); or that it is binary (with its size) or missing.",
      method: "GET",
      path: "file",
      input: Schema.Struct({ path: Schema.String, host: Host }),
      run: ({ path, host }) => deps.files.read(hostOf(host), path),
    }),
    action({
      name: "write_file",
      description:
        'Save a text file on a machine over the version it was read at (base; "" for a new file). Refused with 409 when it changed since, and when the file or its folder is reached through a symlink.',
      method: "PUT",
      path: "file",
      input: Schema.Struct({
        path: Schema.String,
        host: Host,
        text: Schema.String,
        base: Schema.String,
      }),
      run: ({ path, host, text, base }) => deps.files.write(hostOf(host), path, text, base),
    }),
    action({
      name: "open_file",
      description:
        "Show the person a file in throne's Files tab, opened (at a line, when given), beside your agent on its page (call it from an agent throne runs, or give its terminal). Use it when the person should look at something you wrote or found: a report, a diff's file, a screenshot. A relative path is from the agent's folder. It never replaces edits the person has not saved: they are asked first. Answers how many open throne pages took it (0: nobody is looking; tell them the path instead).",
      method: "POST",
      path: "open-file",
      input: Schema.Struct({
        path: Schema.String,
        line: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        host: Host,
        /** Sent by throne's mod: the Claude Code session asking, and its terminal. */
        session: Schema.optionalKey(Schema.String),
        terminal: Schema.optionalKey(Schema.String),
      }),
      run: async ({ path, line, host, session, terminal }) => {
        // The terminal named first: a session id can match another terminal (a
        // fork before its first message shares its parent's). The session when none is.
        const from =
          (terminal !== undefined ? deps.terminalAt(terminal) : undefined) ??
          (session !== undefined ? await deps.sessionTerminal(session) : undefined)
        const machine = from ? from.machine : hostOf(host)
        const base = from?.cwd ?? null
        const full = isAbsolute(path)
          ? normalize(path)
          : base !== null
            ? posix.join(base, path)
            : (() => {
                throw new ActionError(
                  "a relative path needs the agent's folder; give an absolute path",
                )
              })()
        // No agent to show it beside: no page shows it (never the one on screen),
        // and 0 tells the caller to give the person the path.
        const shown =
          from === undefined
            ? 0
            : deps.files.open({
                path: full,
                host: machine,
                line: typeof line === "number" && line > 0 ? Math.floor(line) : null,
                terminal: from.address,
              })
        return { path: full, host: machine, shown }
      },
    }),
  ]
}
