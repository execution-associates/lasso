// The tap: Claude Code's own Anthropic traffic, read on its way through so
// its Chat can show a reply as it is written. Claude Code in a terminal writes
// its transcript a whole message at a time. The tap's proxy (tap-proxy.ts)
// hands it every request a session sends to api.anthropic.com; it forwards
// each to Anthropic as it came, the session's own credentials included, and
// answers with Anthropic's response as it came. On the way through it keeps
// the main conversation's streamed events, per session, for the Chat to read
// (read_sdk_stream), until the next message starts.
//
// Only the main thread is kept: a streamed /v1/messages request naming its
// session (x-claude-code-session-id), from no subagent
// (x-claude-code-agent-id), that Claude Code marks as the conversation's
// (x-claude-code-request-class: main). Its side calls name the session too,
// and some stream (the session's title, as JSON), but are marked otherwise.
// A Claude Code too old to mark them: a request offering the session's
// tools, which every turn does and no side call.
//
// Nothing of a request is logged or kept but those events and the main
// turn's model, effort and context window (for the Chat's session bar). The credentials go
// to Anthropic and nowhere else.
//
// On the way out, every secret's value throne handed it (network-secrets.ts)
// is replaced with ⟨secret NAME⟩, as typed and as JSON writes it in a
// string, but those the session unmasked: the model never reads a key a
// command printed or a file held. A body sent compressed is passed on as it
// came (Claude Code sends JSON as it is).

/** Where the tap sends what it is given; a test points it elsewhere. */
export const anthropicUpstream = "https://api.anthropic.com"

/** A session's buffer is dropped after this long without a request. */
const idleMs = 30 * 60_000

/** Request headers that belong to this hop, not to Anthropic. */
const hopHeaders = ["host", "connection", "content-length", "accept-encoding", "transfer-encoding"]
/** Response headers that no longer hold once the body is passed on as read. */
const spentHeaders = ["content-encoding", "content-length", "transfer-encoding", "connection"]

/** What a session's latest turn asked for: the model, its effort and its context window. */
export interface TapMeta {
  readonly model: string | null
  readonly effort: string | null
  /** In tokens, when the request says (a 1M context beta); else null. */
  readonly window: number | null
}

interface Buffer {
  /** The number of events before `events[0]`. */
  base: number
  meta?: TapMeta
  /** The message under way, from its message_start. */
  events: Array<unknown>
  at: number
}

export interface LiveRead {
  readonly events: ReadonlyArray<unknown>
  /** Where the next read starts. */
  readonly next: number
  readonly meta?: TapMeta
}

/** A turn of the conversation, not a side call: as Claude Code marks it, else one offering tools. */
function mainThread(headers: Headers, body: ArrayBuffer | undefined): boolean {
  const marked = headers.get("x-claude-code-request-class")
  if (marked !== null) return marked === "main"
  if (body === undefined) return false
  try {
    const tools = (JSON.parse(new TextDecoder().decode(body)) as { tools?: unknown }).tools
    return Array.isArray(tools) && tools.length > 0
  } catch {
    return false
  }
}

/** What a value is put in place of, in what a session sends its model. */
export const maskOf = (name: string) => `⟨secret ${name}⟩`

/** `text` with every value of `masks` replaced, but those named in `keep`. */
export function maskText(
  text: string,
  masks: ReadonlyArray<{ readonly name: string; readonly value: string }>,
  keep: ReadonlySet<string> = new Set(),
): string {
  let out = text
  // The longest first, so a value inside another is not cut out of it first.
  for (const mask of [...masks].sort((a, b) => b.value.length - a.value.length)) {
    if (keep.has(mask.name) || mask.value === "") continue
    const escaped = JSON.stringify(mask.value).slice(1, -1)
    for (const form of escaped === mask.value ? [mask.value] : [mask.value, escaped]) {
      if (out.includes(form)) out = out.split(form).join(maskOf(mask.name))
    }
  }
  return out
}

export class Tap {
  private readonly sessions = new Map<string, Buffer>()
  private masks: ReadonlyArray<{ readonly name: string; readonly value: string }> = []
  private unmasked: ReadonlyMap<string, ReadonlySet<string>> = new Map()

  /** throne's masks and which session unmasked which (network-secrets.ts); in memory only. */
  setMasks(
    masks: ReadonlyArray<{ readonly name: string; readonly value: string }>,
    unmasked: Readonly<Record<string, ReadonlyArray<string>>>,
  ): void {
    this.masks = masks
    this.unmasked = new Map(
      Object.entries(unmasked).map(([session, names]) => [session, new Set(names)]),
    )
  }

  constructor(
    private readonly upstream: string = anthropicUpstream,
    private readonly now: () => number = Date.now,
  ) {}

  /** A request's body with the secrets masked, as the session it names may see them. */
  private masked(body: ArrayBuffer | undefined, headers: Headers): ArrayBuffer | undefined {
    if (body === undefined || this.masks.length === 0 || headers.get("content-encoding"))
      return body
    const text = new TextDecoder().decode(body)
    const session = headers.get("x-claude-code-session-id") ?? ""
    const out = maskText(text, this.masks, this.unmasked.get(session))
    return out === text ? body : (new TextEncoder().encode(out).buffer as ArrayBuffer)
  }

  /** A session's events after `after`: from its current message's start when `after` is gone or ahead. */
  read(session: string, after: number): LiveRead {
    const held = this.sessions.get(session)
    if (!held) return { events: [], next: 0 }
    const end = held.base + held.events.length
    const from = after >= held.base && after <= end ? after : held.base
    return {
      events: held.events.slice(from - held.base),
      next: end,
      ...(held.meta ? { meta: held.meta } : {}),
    }
  }

  /** Forward one request for `path` on Anthropic and keep the main thread's events. */
  async serve(request: Request, path: string): Promise<Response> {
    const url = new URL(request.url)
    const headers = new Headers(request.headers)
    for (const name of hopHeaders) headers.delete(name)
    const sent =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.arrayBuffer()
    const body = this.masked(sent, request.headers)
    let upstream: Response
    try {
      upstream = await fetch(this.upstream + path + url.search, {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: "manual",
      })
    } catch {
      // Claude Code retries an overloaded API; the next try may get through.
      return Response.json(
        {
          type: "error",
          error: { type: "overloaded_error", message: "throne's tap could not reach Anthropic" },
        },
        { status: 529 },
      )
    }
    const answer = new Headers(upstream.headers)
    for (const name of spentHeaders) answer.delete(name)
    const session = request.headers.get("x-claude-code-session-id")
    const main =
      session !== null &&
      /^[A-Za-z0-9-]{1,64}$/.test(session) &&
      request.headers.get("x-claude-code-agent-id") === null &&
      path.startsWith("/v1/messages") &&
      !path.startsWith("/v1/messages/") &&
      upstream.ok &&
      upstream.body !== null &&
      (upstream.headers.get("content-type") ?? "").includes("text/event-stream") &&
      mainThread(request.headers, body)
    if (!main) return new Response(upstream.body, { status: upstream.status, headers: answer })
    this.sweep()
    this.noteMeta(session, request.headers, body)
    const kept = this.keeper(session)
    const cut = () => this.sessions.get(session)?.events.push({ type: "result" })
    let stopped = false
    const keep = (event: unknown) => {
      if ((event as { type?: unknown }).type === "message_stop") stopped = true
      kept(event)
    }
    const decoder = new TextDecoder()
    let pending = ""
    const take = (text: string) => {
      pending += text
      // An SSE event ends at a blank line; only its data line matters here.
      let cut = pending.indexOf("\n\n")
      while (cut >= 0) {
        const frame = pending.slice(0, cut)
        pending = pending.slice(cut + 2)
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
        if (data !== "") {
          try {
            keep(JSON.parse(data))
          } catch {
            // Not an event the Chat can draw: the client still gets it.
          }
        }
        cut = pending.indexOf("\n\n")
      }
    }
    const tee = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        out.enqueue(chunk)
        take(decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n"))
      },
      flush() {
        take(decoder.decode() + "\n\n")
        // Cut short: what it wrote is dropped, not left standing as if still being written.
        if (!stopped) cut()
      },
    })
    return new Response(upstream.body!.pipeThrough(tee), {
      status: upstream.status,
      headers: answer,
    })
  }

  /** Keeps one stream's events in its session's buffer, as Agent SDK stream messages. */
  private keeper(session: string): (event: unknown) => void {
    return (event) => {
      const type = (event as { type?: unknown }).type
      if (typeof type !== "string") return
      let held = this.sessions.get(session)
      if (!held) {
        held = { base: 0, events: [], at: this.now() }
        this.sessions.set(session, held)
      }
      held.at = this.now()
      // A new message: the one before is the transcript's now.
      if (type === "message_start") {
        held.base += held.events.length
        held.events = []
      }
      held.events.push({ type: "stream_event", parent_tool_use_id: null, event })
      // Whole: the transcript takes it from here.
      if (type === "message_stop") held.events.push({ type: "assistant", parent_tool_use_id: null })
    }
  }

  /** The turn's model, effort and window, from its body and beta header; nothing else of it is kept. */
  private noteMeta(session: string, headers: Headers, body: ArrayBuffer | undefined) {
    let model: string | null = null
    let effort: string | null = null
    try {
      const parsed = JSON.parse(new TextDecoder().decode(body)) as {
        model?: unknown
        output_config?: { effort?: unknown }
      }
      if (typeof parsed.model === "string") model = parsed.model.slice(0, 120)
      const asked = parsed.output_config?.effort
      if (typeof asked === "string") effort = asked.slice(0, 40)
    } catch {
      return
    }
    const window = /\bcontext-1m\b/.test(headers.get("anthropic-beta") ?? "") ? 1_000_000 : null
    let held = this.sessions.get(session)
    if (!held) {
      held = { base: 0, events: [], at: this.now() }
      this.sessions.set(session, held)
    }
    held.meta = { model, effort, window }
  }

  private sweep() {
    const now = this.now()
    for (const [session, held] of this.sessions) {
      if (now - held.at > idleMs) this.sessions.delete(session)
    }
  }
}
