// A bot's picture, as today's throne keeps it (src/botavatar.go): one image in
// its folder, .throne/avatar.<ext>, raster only and told by its bytes, never by
// its name or a type the client claims: an SVG is a document that can carry
// script, and throne serves this from its own origin. Read and written through
// the bot's folder, so a bot on another machine has one too.
import { createHash } from "node:crypto"
import type { BotFolder } from "./folder.ts"
import { FORMER_NAME } from "@throne/protocol"

export const avatarMax = 2 << 20

const kinds = [
  {
    ext: "png",
    mime: "image/png",
    is: (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  {
    ext: "jpg",
    mime: "image/jpeg",
    is: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    ext: "gif",
    mime: "image/gif",
    is: (b: Uint8Array) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38,
  },
  {
    ext: "webp",
    mime: "image/webp",
    is: (b: Uint8Array) =>
      String.fromCharCode(...b.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...b.slice(8, 12)) === "WEBP",
  },
] as const

/** What an image is, from its first bytes; undefined for anything else (an SVG, HTML, text). */
export const sniffImage = (bytes: Uint8Array) => kinds.find((one) => one.is(bytes))

export class AvatarError extends Error {}

/** Where a picture is, and where one set before throne had its name still is. */
const files = [".throne", `.${FORMER_NAME}`].flatMap((dir) =>
  kinds.map((one) => `${dir}/avatar.${one.ext}`),
)

/** The picture, its type and a tag for revalidation; undefined when it has none. */
export async function readAvatar(
  folder: BotFolder,
): Promise<{ bytes: Uint8Array; mime: string; etag: string } | undefined> {
  // One program finds it and hands its bytes back as base64, here or over ssh alike.
  const ran = await folder.exec([
    "sh",
    "-c",
    'for f in "$@"; do if [ -f "$f" ]; then base64 < "$f" | tr -d "\\n"; exit 0; fi; done; exit 1',
    "sh",
    ...files,
  ])
  if (ran.code !== 0) return undefined
  const bytes = new Uint8Array(Buffer.from(ran.stdout.trim(), "base64"))
  const kind = sniffImage(bytes)
  if (!kind) return undefined
  const etag = `"${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`
  return { bytes, mime: kind.mime, etag }
}

/** Makes these bytes the bot's picture, removing one of another type. */
export async function writeAvatar(folder: BotFolder, bytes: Uint8Array): Promise<void> {
  if (bytes.length === 0 || bytes.length > avatarMax) {
    throw new AvatarError(`the image must be between 1 byte and ${avatarMax >> 20} MB`)
  }
  const kind = sniffImage(bytes)
  if (!kind) throw new AvatarError("the image must be a PNG, JPEG, WebP or GIF")
  await removeAvatar(folder)
  await folder.write(`.throne/avatar.${kind.ext}`, bytes, 0o644)
}

/** Takes the picture away; the bot shows its initial again. */
export async function removeAvatar(folder: BotFolder): Promise<void> {
  await folder.exec(["rm", "-f", ...files])
}

/** GET, PUT (the image's bytes) and DELETE of `/api/bots/<name>/avatar`. */
export async function serveAvatar(request: Request, folder: BotFolder): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") {
    const found = await readAvatar(folder)
    if (!found) return new Response("no picture", { status: 404 })
    const headers = {
      "Content-Type": found.mime,
      // Revalidated every time: a new picture shows at once, an unchanged one costs a 304.
      "Cache-Control": "no-cache",
      ETag: found.etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    }
    if (request.headers.get("if-none-match") === found.etag) {
      return new Response(null, { status: 304, headers })
    }
    return new Response(
      request.method === "HEAD" ? null : (found.bytes as Uint8Array<ArrayBuffer>),
      { headers },
    )
  }
  if (request.method === "PUT") {
    const length = Number(request.headers.get("content-length") ?? 0)
    if (length > avatarMax) return new Response("the image is over 2 MB", { status: 413 })
    const bytes = new Uint8Array(await request.arrayBuffer())
    try {
      await writeAvatar(folder, bytes)
    } catch (error) {
      if (error instanceof AvatarError) return new Response(error.message, { status: 400 })
      throw error
    }
    return Response.json({ ok: true })
  }
  if (request.method === "DELETE") {
    await removeAvatar(folder)
    return Response.json({ ok: true })
  }
  return new Response("method not allowed", { status: 405 })
}
