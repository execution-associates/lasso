// A file's bytes for the Files viewer's <img>, <video>, <audio> and PDF frame,
// as today's throne serves them (http.ServeContent): its type from what the
// bytes are (the name only names what to look for), Range requests answered so
// a video seeks, and never a document throne's page could be attacked through:
// every answer is sandboxed with no sources, `nosniff`, and HTML is never
// served as itself. Anything else, and any file asked for with `download`, is
// an attachment. A file on another machine is read there through herdr-core,
// at most 4 MB a request (a browser asks again for the rest).
import { open, realpath, readlink } from "node:fs/promises"
import { isAbsolute, normalize } from "node:path"
import type { Call } from "./files.ts"

export type MediaKind = "image" | "video" | "audio" | "pdf"

const byName: ReadonlyArray<readonly [RegExp, MediaKind, string]> = [
  [/\.png$/i, "image", "image/png"],
  [/\.jpe?g$/i, "image", "image/jpeg"],
  [/\.gif$/i, "image", "image/gif"],
  [/\.webp$/i, "image", "image/webp"],
  [/\.avif$/i, "image", "image/avif"],
  [/\.bmp$/i, "image", "image/bmp"],
  [/\.ico$/i, "image", "image/x-icon"],
  [/\.svg$/i, "image", "image/svg+xml"],
  [/\.pdf$/i, "pdf", "application/pdf"],
  [/\.(mp4|m4v)$/i, "video", "video/mp4"],
  [/\.mov$/i, "video", "video/quicktime"],
  [/\.webm$/i, "video", "video/webm"],
  [/\.mkv$/i, "video", "video/x-matroska"],
  [/\.ogv$/i, "video", "video/ogg"],
  [/\.mp3$/i, "audio", "audio/mpeg"],
  [/\.wav$/i, "audio", "audio/wav"],
  [/\.(ogg|oga|opus)$/i, "audio", "audio/ogg"],
  [/\.(m4a|aac)$/i, "audio", "audio/mp4"],
  [/\.flac$/i, "audio", "audio/flac"],
  [/\.weba$/i, "audio", "audio/webm"],
]

/** What a path names, by its extension, or undefined for anything not media. */
export const mediaOf = (path: string): { kind: MediaKind; type: string } | undefined => {
  const found = byName.find(([re]) => re.test(path))
  return found ? { kind: found[1], type: found[2] } : undefined
}

const starts = (head: Uint8Array, bytes: ReadonlyArray<number>, at = 0) =>
  bytes.every((byte, i) => head[at + i] === byte)
const ascii = (head: Uint8Array, text: string, at = 0) =>
  starts(
    head,
    [...text].map((c) => c.charCodeAt(0)),
    at,
  )

/**
 * Whether the first bytes are what the name says, so a page called .png that
 * is really HTML is never served as a picture.
 */
export const bytesAre = (type: string, head: Uint8Array): boolean => {
  switch (type) {
    case "image/png":
      return starts(head, [0x89, 0x50, 0x4e, 0x47])
    case "image/jpeg":
      return starts(head, [0xff, 0xd8, 0xff])
    case "image/gif":
      return ascii(head, "GIF8")
    case "image/webp":
      return ascii(head, "RIFF") && ascii(head, "WEBP", 8)
    case "image/avif":
    case "video/mp4":
    case "video/quicktime":
    case "audio/mp4":
      return ascii(head, "ftyp", 4)
    case "image/bmp":
      return ascii(head, "BM")
    case "image/x-icon":
      return starts(head, [0, 0, 1, 0])
    case "image/svg+xml": {
      const text = new TextDecoder().decode(head).trimStart().toLowerCase()
      return (text.startsWith("<svg") || text.startsWith("<?xml")) && text.includes("<svg")
    }
    case "application/pdf":
      return ascii(head, "%PDF")
    case "video/webm":
    case "video/x-matroska":
    case "audio/webm":
      return starts(head, [0x1a, 0x45, 0xdf, 0xa3])
    case "video/ogg":
    case "audio/ogg":
      return ascii(head, "OggS")
    case "audio/mpeg":
      return ascii(head, "ID3") || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)
    case "audio/wav":
      return ascii(head, "RIFF") && ascii(head, "WAVE", 8)
    case "audio/flac":
      return ascii(head, "fLaC")
    default:
      return false
  }
}

/** One window of a file: its whole size, and the bytes from `start` to `end` inclusive. */
export interface FileBytes {
  /** The physical site folder when the caller requested containment. */
  readonly root?: string
  /** With `root`, the physical file, every link followed. */
  readonly resolved?: string
  readonly size: number
  readonly mtime: number
  read(start: number, end: number): Promise<Uint8Array>
}

const inside = (root: string, file: string) => file.startsWith(root === "/" ? root : `${root}/`)

const remoteLimit = 4 * 1024 * 1024

/** A file's bytes: here straight from disk, on another machine through herdr-core. */
export const openBytes = async (
  call: Call,
  host: string | null,
  path: string,
  folder?: string,
): Promise<FileBytes | undefined> => {
  if (host === null) {
    const root = folder ? await realpath(folder) : undefined
    const resolved = root ? await realpath(path) : path
    if (root && !inside(root, resolved)) return undefined
    const file = Bun.file(resolved)
    const stat = await file.stat().catch(() => undefined)
    if (!stat || !stat.isFile()) return undefined
    return {
      ...(root ? { root, resolved } : {}),
      size: stat.size,
      mtime: stat.mtimeMs,
      read: async (start, end) => {
        if (!root) return new Uint8Array(await file.slice(start, end + 1).arrayBuffer())
        // Pin the file and check the descriptor before reading, even if a
        // folder was replaced between the version check and the read.
        const handle = await open(resolved, "r")
        try {
          const pinned = await handle.stat()
          const actual =
            process.platform === "linux"
              ? await readlink(`/proc/self/fd/${handle.fd}`)
              : await realpath(resolved)
          if (
            !pinned.isFile() ||
            actual !== resolved ||
            pinned.dev !== stat.dev ||
            pinned.ino !== stat.ino
          )
            throw new Error("site file changed during read")
          return new Uint8Array(
            await Bun.file(handle.fd)
              .slice(start, end + 1)
              .arrayBuffer(),
          )
        } finally {
          await handle.close()
        }
      },
    }
  }
  const exec = (argv: ReadonlyArray<string>) =>
    call<{ code: number | null; stdout: string }>("machine.exec", { argv, timeout: 30, on: host })
  // Resolve both names on the agent's machine in the stat round trip.
  // NUL separators preserve spaces and newlines in either physical path.
  const stat = await exec(
    folder
      ? [
          "sh",
          "-c",
          'realpath -ze -- "$2" "$1" && stat -L -c "%s %Y %F" -- "$1"',
          "sh",
          path,
          folder,
        ]
      : ["stat", "-L", "-c", "%s %Y %F", "--", path],
  ).catch(() => undefined)
  if (!stat || stat.code !== 0) return undefined
  const reply = Buffer.from(stat.stdout, "base64").toString().split("\0")
  const root = folder ? reply.shift() : undefined
  const resolved = folder ? reply.shift() : path
  if (!resolved || (folder && (!root || !inside(root, resolved)))) return undefined
  const [size = "", mtime = "", ...kind] = (reply[0] ?? "").trim().split(" ")
  if (kind.join(" ") !== "regular file" && kind.join(" ") !== "regular empty file") return undefined
  return {
    ...(root ? { root, resolved } : {}),
    size: Number(size),
    mtime: Number(mtime) * 1000,
    read: async (start, end) => {
      // A site may need the whole file, beyond one machine.exec reply.
      const body = new Uint8Array(end - start + 1)
      for (let offset = start; offset <= end; offset += remoteLimit) {
        const length = Math.min(remoteLimit, end - offset + 1)
        const ran = await exec([
          "sh",
          "-c",
          root
            ? 'exec 3<"$1"; [ -f /proc/$$/fd/3 ] && [ "$(readlink -n /proc/$$/fd/3; printf .)" = "$1." ] || exit 1; tail -c +"$2" <&3 | head -c "$3"'
            : 'tail -c +"$2" -- "$1" | head -c "$3"',
          "sh",
          resolved,
          String(offset + 1),
          String(length),
        ])
        if (root && ran.code !== 0) throw new Error("could not read file")
        const bytes = Buffer.from(ran.stdout, "base64")
        if (bytes.length !== length) {
          if (root) throw new Error("short read")
          return Buffer.concat([body.subarray(0, offset - start), bytes])
        }
        body.set(bytes, offset - start)
      }
      return body
    },
  }
}

const baseHeaders = {
  "X-Content-Type-Options": "nosniff",
  // Never a document of throne's: an SVG or PDF opened on its own runs nothing of the page's.
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox",
  "Cache-Control": "no-cache",
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` against a size, or undefined when it does not fit. */
export const rangeOf = (header: string | null, size: number) => {
  if (header === null) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === "" && m[2] === "")) return undefined
  let start: number
  let end: number
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]))
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  return start <= end && start < size ? { start, end } : undefined
}

/**
 * GET /api/file/raw?path=…&host=…[&download=1]: the file's bytes as the
 * viewer shows them, or as a download.
 */
export async function serveFileRaw(request: Request, url: URL, call: Call): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("not allowed", { status: 405 })
  }
  const raw = url.searchParams.get("path") ?? ""
  if (!isAbsolute(raw)) return new Response("a path is absolute", { status: 400 })
  const path = normalize(raw)
  const hostParam = url.searchParams.get("host")
  const host = hostParam === null || hostParam === "" || hostParam === "local" ? null : hostParam
  const file = await openBytes(call, host, path).catch(() => undefined)
  if (!file) return new Response("no such file", { status: 404 })
  const named = mediaOf(path)
  const head = file.size > 0 ? await file.read(0, Math.min(file.size, 512) - 1) : new Uint8Array()
  // Shown only when the bytes are what the name says; otherwise, and on asking, a download.
  const shown =
    url.searchParams.get("download") === null && named !== undefined && bytesAre(named.type, head)
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/["\\\r\n]/g, "_")
  const headers: Record<string, string> = {
    ...baseHeaders,
    "Content-Type": shown ? named.type : "application/octet-stream",
    // Chrome draws a PDF only outside a sandbox; its viewer runs none of the file's script.
    ...(shown && named.kind === "pdf"
      ? {
          "Content-Security-Policy":
            "default-src 'none'; object-src 'self'; plugin-types application/pdf",
        }
      : {}),
    "Content-Disposition": `${shown ? "inline" : "attachment"}; filename="${name}"`,
    "Accept-Ranges": "bytes",
    ETag: `"${file.size}-${Math.floor(file.mtime)}"`,
  }
  if (request.headers.get("if-none-match") === headers.ETag) {
    return new Response(null, { status: 304, headers })
  }
  const range = rangeOf(request.headers.get("range"), file.size)
  if (range === undefined) {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": `bytes */${file.size}` },
    })
  }
  // Another machine's file comes in windows; a browser asks again for the rest.
  const cap = host === null ? Number.POSITIVE_INFINITY : remoteLimit
  if (range === null && file.size <= cap) {
    headers["Content-Length"] = String(file.size)
    if (request.method === "HEAD") return new Response(null, { headers })
    const body = host === null ? Bun.file(path) : await file.read(0, file.size - 1)
    return new Response(body as BodyInit, { headers })
  }
  const start = range?.start ?? 0
  const end = Math.min(range?.end ?? file.size - 1, start + cap - 1)
  headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`
  headers["Content-Length"] = String(end - start + 1)
  if (request.method === "HEAD") return new Response(null, { status: 206, headers })
  const body = host === null ? Bun.file(path).slice(start, end + 1) : await file.read(start, end)
  return new Response(body as BodyInit, { status: 206, headers })
}
