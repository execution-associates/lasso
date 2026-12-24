// One image of a chat, as bytes: a paste in the person's turn or a tool's
// screenshot, which a transcript page carries only as a ref (`throne_image`,
// transcript.ts). Served from throne's own origin, so only a raster image told
// by its bytes goes out (never an SVG or anything a browser would run, and
// never on the type the record claims), under a size cap.
import { sniffImage } from "./avatar.ts"
import type { Session, Transcripts } from "./transcript.ts"

/** The largest image served: well past a screenshot, short of a page of memory to spare. */
export const transcriptImageMax = 20 << 20

export async function serveTranscriptImage(
  url: URL,
  session: () => Promise<Session | undefined>,
  transcripts: Pick<Transcripts, "image">,
): Promise<Response> {
  const ref = url.searchParams.get("ref") ?? ""
  const found = await session()
  if (!found) return new Response("no session", { status: 404 })
  const image = await transcripts.image(found, ref).catch(() => undefined)
  if (!image) return new Response("no such image", { status: 404 })
  // base64 is 4 characters for every 3 bytes.
  if ((image.data.length / 4) * 3 > transcriptImageMax) {
    return new Response("too large", { status: 413 })
  }
  const bytes = new Uint8Array(Buffer.from(image.data, "base64"))
  const kind = sniffImage(bytes)
  if (!kind) return new Response("not an image", { status: 415 })
  return new Response(bytes, {
    headers: {
      "content-type": kind.mime,
      "x-content-type-options": "nosniff",
      // A ref names one line of one session, which is never rewritten.
      "cache-control": "private, max-age=31536000, immutable",
    },
  })
}
