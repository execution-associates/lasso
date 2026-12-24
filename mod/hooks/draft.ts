// throne: the person's unsent prompt follows them between an agent's Chat and
// its own terminal. One long poll at a time: a read answers the draft, and a
// write replaces it only while it still holds what throne saw. Nothing is
// submitted, and nothing here is logged.
import type { EngineInterface, HttpResponse } from "claude-code"

/** One request from throne, as `POST /api/draft/mine` answers it. */
export interface DraftRequest {
  readonly id: string
  /** The draft throne last saw. Absent asks for a read; present asks for `text`. */
  readonly expected?: string
  readonly text?: string
  /** Where the caret goes after the write, an offset into `text`. */
  readonly cursor?: number
}

/** What `POST /api/draft/mine/result` takes. */
export interface DraftReply {
  readonly id: string
  readonly status: "ok" | "conflict" | "unavailable"
  readonly text: string
  readonly cursor: number
}

/** `[Image #1]`, `[Pasted text #1 +12 lines]`: a chip `.text` cannot carry back. */
const CHIP = /\[(?:Image|Pasted text) #\d+[^\]]*\]/

const offset = (cursor: unknown, text: string): number | undefined =>
  typeof cursor === "number" && Number.isFinite(cursor)
    ? Math.max(0, Math.min(Math.trunc(cursor), text.length))
    : undefined

/** The request throne sent, or null when it carries no id. */
export function draftRequest(value: unknown): DraftRequest | null {
  if (!value || typeof value !== "object" || !("id" in value)) return null
  if (typeof value.id !== "string" || value.id === "") return null
  const text = "text" in value && typeof value.text === "string" ? value.text : undefined
  const expected =
    "expected" in value && typeof value.expected === "string" ? value.expected : undefined
  const cursor = "cursor" in value ? offset(value.cursor, text ?? "") : undefined
  return {
    id: value.id,
    ...(expected === undefined ? {} : { expected }),
    ...(text === undefined ? {} : { text }),
    ...(cursor === undefined ? {} : { cursor }),
  }
}

/**
 * One request's answer from the box `read` gives. A draft with a chip is
 * `unavailable`: `.text` would show the placeholder and lose the attachment.
 */
export async function answerDraft(
  request: DraftRequest,
  read: () => Promise<{ text: string; cursor: number }>,
  fill: (input: {
    text: string
    mode: "replace"
    cursor?: number
  }) => Promise<{ isFilled: boolean; text?: string; cursor?: number }>,
): Promise<DraftReply> {
  let box: { text?: unknown; cursor?: unknown }
  try {
    box = await read()
  } catch {
    return { id: request.id, status: "unavailable", text: "", cursor: 0 }
  }
  const text = typeof box.text === "string" ? box.text : ""
  const current = { text, cursor: offset(box.cursor, text) ?? 0 }
  if (CHIP.test(text)) return { id: request.id, status: "unavailable", ...current }
  if (request.expected === undefined || typeof request.text !== "string") {
    return { id: request.id, status: "ok", ...current }
  }
  if (text !== request.expected) return { id: request.id, status: "conflict", ...current }
  if (request.text === text) return { id: request.id, status: "ok", ...current }
  const cursor = offset(request.cursor, request.text)
  try {
    const filled = await fill({
      text: request.text,
      mode: "replace",
      ...(cursor === undefined ? {} : { cursor }),
    })
    // A dialog holds the keys, no box is drawn, or an app did not answer.
    if (!filled?.isFilled) return { id: request.id, status: "unavailable", ...current }
    const after = typeof filled.text === "string" ? filled.text : request.text
    return {
      id: request.id,
      status: "ok",
      text: after,
      cursor: offset(filled.cursor, after) ?? cursor ?? after.length,
    }
  } catch {
    return { id: request.id, status: "unavailable", ...current }
  }
}

// Rejoin within the server's five-second window after a restart.
const FIRST_BACKOFF = 250
const MAX_BACKOFF = 2000
/** A throne that answers at once still gets at most four polls a second. */
const IDLE_FLOOR = 250

/**
 * Polls throne for one draft request at a time and posts each answer. A 404 or
 * 405 is a throne without the route: it is not asked again.
 */
export function draftBridge($: EngineInterface, base: string, headers: Record<string, string>) {
  let stopped = false
  let halted = false
  let backoff = 0
  const post = (path: string, body: string) =>
    $.http.fetch(`${base}${path}`, { method: "POST", headers, body })
  // A reload drops this module's `$` while the loop is in a call: the next
  // timer rejects. End it there instead of spinning a dead handle.
  const rest = async (ms: number) => {
    try {
      await $.clock.sleep(ms)
    } catch {
      halted = true
    }
  }
  const failed = async () => {
    backoff = backoff === 0 ? FIRST_BACKOFF : Math.min(backoff * 2, MAX_BACKOFF)
    await rest(backoff)
  }
  const loop = async () => {
    while (!stopped && !halted) {
      let polled: HttpResponse
      try {
        polled = await post("/api/draft/mine", "{}")
      } catch {
        await failed()
        continue
      }
      // A session can end while its last poll is still on the server.
      if (stopped) return
      if (polled.status === 404 || polled.status === 405) {
        halted = true
        return
      }
      if (polled.status < 200 || polled.status > 299) {
        await failed()
        continue
      }
      backoff = 0
      let json: unknown = null
      try {
        json = JSON.parse(polled.text)
      } catch {}
      const request = draftRequest(json)
      if (!request) {
        // `{}` is the wait timing out; an unreadable request backs off.
        if (json && typeof json === "object" && "id" in json) await failed()
        else await rest(IDLE_FLOOR)
        continue
      }
      const reply = await answerDraft(
        request,
        () => $.prompt.read(),
        (input) => (stopped ? Promise.resolve({ isFilled: false }) : $.prompt.fill(input)),
      )
      if (stopped) return
      try {
        const sent = await post("/api/draft/mine/result", JSON.stringify(reply))
        if (sent.status === 404 || sent.status === 405) {
          halted = true
          return
        }
        if (sent.status < 200 || sent.status > 299) await failed()
      } catch {
        await failed()
      }
    }
  }
  void loop()
  return {
    stop() {
      stopped = true
    },
  }
}
