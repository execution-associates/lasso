import { FORMER_NAME } from "@throne/protocol"
/** A frame can name an event, but only the shell knows which page sent it. */
export interface FramePage {
  readonly page: string
  readonly id: string
  readonly title: string
  readonly url: string
  readonly secret?: string
}

/** Where a page's frame loads it from: under its token, so relative paths resolve. */
export const pageDocument = (url: string, headers: Headers): string => {
  const token = headers.get("throne-page-token")
  const site = token ? `~${token}/index.html` : headers.get("throne-page-site")
  return site ? `${url}/${site}` : url
}

export const pageUrl = (page: string, id: string): string =>
  `/api/pages/${encodeURIComponent(page)}/${encodeURIComponent(id)}`

// Also available on an HTTP development origin.
const frameToken = () => crypto.getRandomValues(new Uint32Array(4)).join("-")
const encoder = new TextEncoder()
const frameIds = new WeakMap<HTMLIFrameElement, string>()
const stateQueues = new Map<string, { tail: Promise<void>; depth: number }>()
// The frame's document can unload immediately after posting a batch of
// writes. Keep its ordered queue here until the last reply arrives.
export async function queuePageState(frame: string, run: () => Promise<void>, busy?: () => void) {
  const queue = stateQueues.get(frame) ?? { tail: Promise.resolve(), depth: 0 }
  if (queue.depth >= 32) return busy?.()
  const deadline = Date.now() + 15000
  const start = () => (Date.now() < deadline ? run() : undefined)
  queue.depth++
  const next = (queue.tail = queue.tail.then(start, start))
  stateQueues.set(frame, queue)
  try {
    await next
  } finally {
    if (--queue.depth === 0) stateQueues.delete(frame)
  }
}
const ports = new WeakMap<HTMLIFrameElement, MessagePort>()
export function postToPage(frame: HTMLIFrameElement | undefined, message: object) {
  if (!frame) return false
  const args = frames.get(frame)
  if (!args) return false
  if (target(args) === "*") {
    const port = ports.get(frame)
    if (!port || !args.secret) return false
    port.postMessage({ ...message, secret: args.secret })
  } else frame.contentWindow?.postMessage({ ...message, [FORMER_NAME]: 1 }, target(args))
  return true
}
const frames = new Map<HTMLIFrameElement, FramePage & { token: string }>()
export interface StateRequest {
  page: string
  id: string
  frame: string
  requestId: string | number
  body: string
}
export interface StateChange {
  page: string
  id: string
  origin?: string
  load?: boolean
  scope: string
  key: string
  value?: unknown
  rev: number
  by: string
}
export function pageStateResult(request: StateRequest, result: object) {
  for (const [frame, args] of frames) {
    if (args.token === request.frame && args.page === request.page && args.id === request.id)
      postToPage(frame, { ...result, throne: 1, type: "state.result", id: request.requestId })
  }
}
export async function pageStateChange(
  change: StateChange,
  load?: () => Promise<{ rev: number; value?: unknown } | undefined>,
) {
  const { page, id, scope, key, rev, by, origin } = change
  const interested = () =>
    Array.from(frames).filter(
      ([frame, args]) =>
        args.page === page && args.id === id && args.token !== origin && !frame.hidden,
    )
  let value = change.value
  if (change.load) {
    if (!interested().length) return
    const result = await load?.()
    // A newer set or delete has its own notification.
    if (!result || result.rev !== rev) return
    value = result.value
  }
  for (const [frame] of interested()) {
    postToPage(frame, { throne: 1, type: "state.change", scope, key, value, rev, by })
  }
}

// An address keeps its own origin. A file's sandbox has an opaque origin,
// so the browser only accepts "*" as a target for that particular window.
const target = (args: FramePage) => (args.url.startsWith("/") ? "*" : new URL(args.url).origin)

type Viewer = { role: string; name?: string }
export async function ownerViewer(): Promise<Viewer> {
  try {
    const response = await fetch("/api/pages/viewer", { signal: AbortSignal.timeout(5000) })
    if (response.ok) {
      const { name } = await response.json()
      if (typeof name === "string" && name) return { role: "owner", name }
    }
  } catch {
    // A missing display name must not prevent the handshake.
  }
  return { role: "owner" }
}

// The shell assigns an opaque transport id. A Page's own id never selects a
// frame, and the receiver is retired when its document or mount changes.
const eventReplies = new Map<string, (result: object) => void>()
export function pageEventResult(id: string | undefined, result: unknown) {
  if (!id) return
  const answer = result as { accepted?: unknown; reason?: unknown } | null
  const reason = answer?.reason
  eventReplies.get(id)?.(
    answer?.accepted === true
      ? { accepted: true }
      : {
          accepted: false,
          reason:
            typeof reason === "string" &&
            ["no-page", "undeclared", "too-large", "rate-limited"].includes(reason)
              ? reason
              : "offline",
        },
  )
}

export async function postPageEvent({
  page,
  id,
  body,
  eventId,
}: {
  page: string
  id: string
  body: string
  eventId?: string
}) {
  try {
    const response = await fetch(`${pageUrl(page, id)}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(15000),
    })
    const result = await response.json()
    pageEventResult(eventId, response.ok || result?.accepted === false ? result : null)
  } catch {
    pageEventResult(eventId, null)
  }
}

export function listenToPage(
  frame: HTMLIFrameElement,
  args: FramePage,
  emit: (body: string, eventId?: string) => void,
  state?: (input: StateRequest) => void,
  viewer: Viewer | Promise<Viewer> = { role: "owner" },
) {
  const mounted = { ...args, token: frameIds.get(frame) ?? frameToken() }
  frameIds.set(frame, mounted.token)
  frames.set(frame, mounted)
  let documentVersion = 0
  const receive = (event: MessageEvent) => {
    const source = frame.contentWindow
    if (
      !source ||
      event.source !== source ||
      (event.data?.throne ?? event.data?.[FORMER_NAME]) !== 1
    )
      return
    const origin = target(args)
    if (
      origin === "*" ? !args.secret || event.data.secret !== args.secret : origin !== event.origin
    )
      return
    const { type, name, data } = event.data
    if (type === "state" && state) {
      const { id: requestId, op, scope, key, value, prefix } = event.data
      if (typeof requestId !== "number" && typeof requestId !== "string") return
      try {
        // The page controls neither its pane address nor the source stamp.
        const body = JSON.stringify({
          op,
          scope: scope ?? "shared",
          key,
          value,
          prefix,
          origin: mounted.token,
        })
        if (body.length > 300 * 1024 || encoder.encode(body).length > 300 * 1024)
          throw new Error("too large")
        state({ page: args.page, id: args.id, frame: mounted.token, requestId, body })
      } catch {
        postToPage(frame, {
          throne: 1,
          type: "state.result",
          id: requestId,
          ok: false,
          error: "State requests must be JSON up to 300 KiB.",
        })
      }
    } else if (type === "ready") {
      if (origin === "*") {
        if (!event.data.port?.postMessage) return
        ports.get(frame)?.close()
        ports.set(frame, event.data.port)
      }
      const version = ++documentVersion
      const hello = (person: Viewer) => {
        if (frames.get(frame) !== mounted || documentVersion !== version) return
        postToPage(frame, {
          throne: 1,
          type: "hello",
          viewer: origin === "*" ? person : { role: person.role },
          page: { id: args.id, title: args.title },
        })
      }
      if (viewer instanceof Promise) void viewer.then(hello)
      else hello(viewer)
    } else if (type === "event") {
      const id = event.data.id
      const version = documentVersion
      const reply = (result: object) => {
        if (
          typeof id === "string" &&
          id.length <= 128 &&
          frames.get(frame) === mounted &&
          documentVersion === version
        )
          postToPage(frame, { throne: 1, type: "event.result", id, ...result })
      }
      if (typeof name !== "string") return reply({ accepted: false, reason: "undeclared" })
      let body: string
      try {
        body = JSON.stringify({ name, data })
        if (
          body.length > 9 * 1024 ||
          encoder.encode(body).length > 9 * 1024 ||
          encoder.encode(JSON.stringify(data ?? null)).length > 8 * 1024
        )
          throw Error("too large")
      } catch {
        return reply({ accepted: false, reason: "too-large" })
      }
      if (typeof id !== "string" || id.length > 128) return emit(body)
      const eventId = frameToken()
      const timer = setTimeout(() => eventReplies.delete(eventId), 15000)
      eventReplies.set(eventId, (result) => {
        clearTimeout(timer)
        eventReplies.delete(eventId)
        reply(result)
      })
      try {
        emit(body, eventId)
      } catch {
        pageEventResult(eventId, null)
      }
    }
  }
  window.addEventListener("message", receive)
  return () => {
    window.removeEventListener("message", receive)
    ports.get(frame)?.close()
    ports.delete(frame)
    frames.delete(frame)
  }
}

export function sendToPage(page: string, id: string, data: unknown) {
  let count = 0
  for (const [frame, args] of frames) {
    if (
      args.page !== page ||
      args.id !== id ||
      !frame.contentWindow ||
      frame.hidden ||
      !frame.hasAttribute("src")
    )
      continue
    if (postToPage(frame, { throne: 1, type: "message", data })) count++
  }
  return count
}
