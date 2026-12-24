// A file pasted or dropped into a terminal or the new-agent prompt, as today's
// throne takes it (src/main.go servePasteFile): the raw bytes as the request
// body, `?name=` its filename when the browser has one, written under
// ~/.throne/uploads/dropped-files/ on the machine the agent runs on, and the
// absolute path answered. The browser types that path where the paste landed,
// so the agent reads the file from its own machine. Only ever written, never
// run or served back.
import { link, mkdir, open, readdir, rm, stat, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { adoptFolderScript } from "./former-name.ts"

/** The largest file taken here: on this machine, and through herdr-core to another. */
export const pasteMax = 256 << 20
export const remotePasteMax = 32 << 20

const clipboardExt: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
}

const two = (n: number) => String(n).padStart(2, "0")

/** `2026-11-28-221950`, in this machine's time, as today's throne stamps them. */
export const pasteStamp = (at: Date = new Date()): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`

/**
 * The file's name: the stamp, then the browser's own name (only its base, and
 * only characters a path reads plainly), or `clipboard-<stamp>.<ext>` for an
 * image pasted without one.
 */
export const pasteFileName = (raw: string, contentType: string, at: Date = new Date()): string => {
  const stamp = pasteStamp(at)
  const name = basename(raw.trim().replaceAll("\\", "/"))
    .replace(/[^\w.+-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 120)
  if (name === "") {
    const ext = clipboardExt[contentType.split(";")[0]!.trim().toLowerCase()] ?? ""
    return `clipboard-${stamp}${ext}`
  }
  return `${stamp}-${name}`
}

const pasteDir = (home: string) => join(home, ".throne", "uploads", "dropped-files")

export type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/**
 * Serves `POST /api/paste-file?name=&machine=`. `machine` is a machine
 * herdr-core reaches (the terminal's); absent, this one.
 */
export async function servePasteFile(
  request: Request,
  url: URL,
  deps: { readonly call: Call; readonly home?: string },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "POST only" }, 405)
  const machine = url.searchParams.get("machine") ?? ""
  if (machine !== "" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(machine)) {
    return json({ error: "no such machine" }, 400)
  }
  const max = machine === "" ? pasteMax : remotePasteMax
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (declared > max) return json({ error: "file too large" }, 413)
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.byteLength === 0) return json({ error: "empty file" }, 400)
  if (bytes.byteLength > max) return json({ error: "file too large" }, 413)
  const name = pasteFileName(
    url.searchParams.get("name") ?? "",
    request.headers.get("content-type") ?? "",
  )

  if (machine === "") {
    const dir = pasteDir(deps.home ?? homedir())
    await mkdir(dir, { recursive: true })
    const path = join(dir, name)
    await writeFile(path, bytes, { mode: 0o644, flag: "wx" })
    return json({ path })
  }
  // On another machine, under its own home; the path comes back as it resolved there.
  const ran = await deps.call<{ code: number | null; stdout?: string; stderr?: string }>(
    "machine.exec",
    {
      on: machine,
      argv: [
        "sh",
        "-c",
        adoptFolderScript +
          'dir="$HOME/.throne/uploads/dropped-files" && mkdir -p "$dir" && set -C && cat > "$dir/$1" && printf %s "$dir/$1"',
        "sh",
        name,
      ],
      input: Buffer.from(bytes).toString("base64"),
      timeout: 120,
    },
  )
  const out = Buffer.from(ran.stdout ?? "", "base64").toString("utf8")
  if (ran.code !== 0 || !out.startsWith("/")) {
    const why = Buffer.from(ran.stderr ?? "", "base64")
      .toString("utf8")
      .trim()
    return json({ error: `could not write it on ${machine}${why ? `: ${why}` : ""}` }, 502)
  }
  return json({ path: out })
}

// ---- Chunked uploads ---------------------------------------------------------
//
// One request carries at most what every hop in front of throne lets through:
// Bun's own body limit (128 MiB) and Cloudflare's (100 MB on most plans) both
// refuse a phone's video whole. So a big file comes in parts: the browser
// starts an upload, sends each part with the offset it begins at, then
// finishes it, and the server answers the path as a single paste would.
//
//   POST   /api/paste-file/uploads?name=&type=&machine=&size= -> { id, part }
//   PUT    /api/paste-file/uploads/:id?offset=N           -> { received }
//   POST   /api/paste-file/uploads/:id/finish             -> { path }
//   DELETE /api/paste-file/uploads/:id                    -> { cancelled }
//
// A part is written where its offset says, so sending one again after a lost
// answer does no harm. A part at the wrong offset is refused with 409 and the
// count the server has, for the browser to go on from there. The bytes go to
// disk as they arrive, into `.partial/` beside the finished files (never /tmp,
// which is RAM here); finishing renames the file into place.

/** The most one part may carry: far under every proxy's limit. */
export const partMax = 8 << 20
/** The largest file taken in parts: on this machine, and through herdr-core to another. */
export const chunkedMax = 64 * 2 ** 30
export const remoteChunkedMax = 8 * 2 ** 30
/** An upload nobody has touched for this long is dropped, its partial file with it. */
const idleMs = 60 * 60 * 1000

interface Upload {
  readonly id: string
  readonly machine: string
  readonly name: string
  readonly size: number
  /** Where the bytes go: absolute on this machine, or relative to $HOME on another. */
  readonly partial: string
  received: number
  touched: number
  busy: boolean
}

const partialDir = (home: string) => join(pasteDir(home), ".partial")
const remotePartial = (id: string) => `.throne/uploads/dropped-files/.partial/${id}`

export class PasteUploads {
  private readonly uploads = new Map<string, Upload>()
  private readonly home: string
  private readonly now: () => number

  constructor(
    private readonly deps: {
      readonly call: Call
      readonly home?: string
      readonly now?: () => number
    },
  ) {
    this.home = deps.home ?? homedir()
    this.now = deps.now ?? Date.now
  }

  /** Serves everything under `/api/paste-file/uploads`. */
  async serve(request: Request, url: URL): Promise<Response> {
    const rest = url.pathname.slice("/api/paste-file/".length).split("/")
    if (rest[0] !== "uploads") return json({ error: "not found" }, 404)
    try {
      if (rest.length === 1 && request.method === "POST") return await this.start(url)
      const upload = rest[1] ? this.uploads.get(rest[1]) : undefined
      if (!upload)
        return json(
          { error: "no such upload: it expired or throne restarted, so send the file again" },
          404,
        )
      if (rest.length === 2 && request.method === "PUT")
        return await this.part(upload, request, url)
      if (rest.length === 3 && rest[2] === "finish" && request.method === "POST")
        return await this.finish(upload)
      if (rest.length === 2 && request.method === "DELETE") {
        await this.drop(upload)
        return json({ cancelled: true })
      }
      return json({ error: "not found" }, 404)
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 500)
    }
  }

  private async start(url: URL): Promise<Response> {
    await this.sweep()
    const machine = url.searchParams.get("machine") ?? ""
    if (machine !== "" && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(machine)) {
      return json({ error: "no such machine" }, 400)
    }
    const size = Number(url.searchParams.get("size") ?? "")
    if (!Number.isSafeInteger(size) || size <= 0) return json({ error: "empty file" }, 400)
    if (size > (machine === "" ? chunkedMax : remoteChunkedMax)) {
      return json({ error: "file too large" }, 413)
    }
    const id = crypto.randomUUID().replaceAll("-", "")
    let partial: string
    if (machine === "") {
      const dir = partialDir(this.home)
      await mkdir(dir, { recursive: true })
      partial = join(dir, id)
      await writeFile(partial, new Uint8Array(), { mode: 0o644, flag: "wx" })
    } else {
      partial = remotePartial(id)
      await this.exec(machine, adoptFolderScript + 'mkdir -p "$HOME/${1%/*}" && : > "$HOME/$1"', [
        partial,
      ])
    }
    const name = pasteFileName(
      url.searchParams.get("name") ?? "",
      url.searchParams.get("type") ?? "",
    )
    const upload: Upload = {
      id,
      machine,
      name,
      size,
      partial,
      received: 0,
      touched: this.now(),
      busy: false,
    }
    this.uploads.set(id, upload)
    return json({ id, part: partMax }, 201)
  }

  private async part(upload: Upload, request: Request, url: URL): Promise<Response> {
    const offset = Number(url.searchParams.get("offset") ?? "")
    if (!Number.isSafeInteger(offset) || offset < 0) return json({ error: "bad offset" }, 400)
    if (upload.busy)
      return json({ error: "a part is already on its way", received: upload.received }, 409)
    // Every part but the last is a whole partMax, so a part begins on a
    // multiple of it. One at or before `received` is fine: sent again after
    // its answer was lost, it lands on the same bytes.
    if (offset > upload.received || offset % partMax !== 0) {
      return json({ error: "a part is missing", received: upload.received }, 409)
    }
    const declared = Number(request.headers.get("content-length") ?? "0")
    if (declared > partMax || offset + declared > upload.size)
      return json({ error: "part too large" }, 413)
    upload.busy = true
    upload.touched = this.now()
    try {
      const wrote =
        upload.machine === ""
          ? await this.writeLocal(upload, request, offset)
          : await this.writeRemote(upload, request, offset)
      if (wrote === null) return json({ error: "part too large" }, 413)
      if (wrote === 0) return json({ error: "empty part" }, 400)
      if (wrote < partMax && offset + wrote !== upload.size) {
        return json({ error: `only the last part may be under ${partMax} bytes` }, 400)
      }
      upload.received = Math.max(upload.received, offset + wrote)
      upload.touched = this.now()
      return json({ received: upload.received })
    } finally {
      upload.busy = false
    }
  }

  /** Streams the part to its place in the file; null when it ran past what it may carry. */
  private async writeLocal(
    upload: Upload,
    request: Request,
    offset: number,
  ): Promise<number | null> {
    const handle = await open(upload.partial, "r+")
    let at = offset
    try {
      if (request.body) {
        for await (const piece of request.body as unknown as AsyncIterable<Uint8Array>) {
          if (at + piece.byteLength - offset > partMax || at + piece.byteLength > upload.size)
            return null
          let done = 0
          while (done < piece.byteLength) {
            const { bytesWritten } = await handle.write(
              piece,
              done,
              piece.byteLength - done,
              at + done,
            )
            done += bytesWritten
          }
          at += piece.byteLength
        }
      }
      return at - offset
    } finally {
      await handle.close()
    }
  }

  /** A part for another machine goes through herdr-core in one call, written at its offset there. */
  private async writeRemote(
    upload: Upload,
    request: Request,
    offset: number,
  ): Promise<number | null> {
    const bytes = new Uint8Array(await request.arrayBuffer())
    if (bytes.byteLength > partMax || offset + bytes.byteLength > upload.size) return null
    if (bytes.byteLength === 0) return 0
    // Offsets are whole parts, so dd seeks in MiB on Linux and macOS alike.
    await this.exec(
      upload.machine,
      'dd of="$HOME/$1" bs=1048576 seek="$2" conv=notrunc 2>/dev/null',
      [upload.partial, String(offset / 1048576)],
      Buffer.from(bytes).toString("base64"),
    )
    return bytes.byteLength
  }

  private async finish(upload: Upload): Promise<Response> {
    if (upload.busy)
      return json({ error: "a part is still on its way", received: upload.received }, 409)
    if (upload.received !== upload.size) {
      return json({ error: "a part is missing", received: upload.received }, 409)
    }
    upload.busy = true
    try {
      let path: string
      if (upload.machine === "") {
        const size = (await stat(upload.partial)).size
        if (size !== upload.size)
          throw new Error(`the file came out ${size} bytes, not ${upload.size}`)
        path = join(pasteDir(this.home), upload.name)
        // link refuses a name already there, as a single paste's "wx" does.
        await link(upload.partial, path)
        await unlink(upload.partial)
      } else {
        const out = await this.exec(
          upload.machine,
          adoptFolderScript +
            'src="$HOME/$1" dst="$HOME/.throne/uploads/dropped-files/$2" && [ "$(wc -c < "$src" | tr -d " ")" = "$3" ] && [ ! -e "$dst" ] && mv "$src" "$dst" && printf %s "$dst"',
          [upload.partial, upload.name, String(upload.size)],
        )
        if (!out.startsWith("/")) throw new Error(`could not finish it on ${upload.machine}`)
        path = out
      }
      this.uploads.delete(upload.id)
      return json({ path })
    } finally {
      upload.busy = false
    }
  }

  private async drop(upload: Upload): Promise<void> {
    this.uploads.delete(upload.id)
    if (upload.machine === "") await rm(upload.partial, { force: true })
    else await this.exec(upload.machine, 'rm -f "$HOME/$1"', [upload.partial]).catch(() => "")
  }

  /** Drops uploads left idle, and partial files no upload here owns (left by a restart). */
  private async sweep(): Promise<void> {
    const cutoff = this.now() - idleMs
    // Deleting from a Map while iterating it is safe.
    for (const upload of this.uploads.values()) {
      if (!upload.busy && upload.touched < cutoff) await this.drop(upload)
    }
    const dir = partialDir(this.home)
    const names = await readdir(dir).catch(() => [] as string[])
    for (const name of names) {
      if (this.uploads.has(name)) continue
      const found = await stat(join(dir, name)).catch(() => undefined)
      if (found && found.mtimeMs < cutoff) await rm(join(dir, name), { force: true })
    }
  }

  private async exec(
    machine: string,
    script: string,
    args: string[],
    input?: string,
  ): Promise<string> {
    const ran = await this.deps.call<{ code: number | null; stdout?: string; stderr?: string }>(
      "machine.exec",
      {
        on: machine,
        argv: ["sh", "-c", script, "sh", ...args],
        ...(input === undefined ? {} : { input }),
        timeout: 120,
      },
    )
    if (ran.code !== 0) {
      const why = Buffer.from(ran.stderr ?? "", "base64")
        .toString("utf8")
        .trim()
      throw new Error(`could not write it on ${machine}${why ? `: ${why}` : ""}`)
    }
    return Buffer.from(ran.stdout ?? "", "base64").toString("utf8")
  }
}
