// A webhook's address for outside services, `POST /hooks/in/<source>`: checked as its auth kind
// says (jobs/hook.ts), taken with its log entry and deliveries in one
// transaction, and answered `202 {entry}`. A sender's retry under the same
// delivery id is answered the same and taken once.
import {
  hookBodyCap,
  type HookLimiter,
  readCapped,
  verifyGithub,
  verifyStandard,
} from "../jobs/hook.ts"
import { nestsTooDeep, readable } from "./match.ts"
import type { PushItem } from "./model.ts"
import type { PushStore } from "./store.ts"

export const pushHookPath = /^\/hooks\/in\/(src_[A-Za-z0-9]+)$/

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers })

/** The event's name, where senders put it: a header, else the body's `type` or `event`. */
function titleOf(headers: Headers, data: unknown): string | undefined {
  for (const [name, value] of headers)
    if (/^x-[a-z0-9-]*(?:event|topic)(?:-type)?$/.test(name)) {
      const action = (data as { action?: unknown } | null)?.action
      return typeof action === "string" ? `${value}.${action}` : value
    }
  const body = data as { type?: unknown; event?: unknown } | null
  if (typeof body !== "object" || body === null) return undefined
  return typeof body.type === "string"
    ? body.type
    : typeof body.event === "string"
      ? body.event
      : undefined
}

export function itemOf(bytes: Uint8Array, headers: Headers, id: string | undefined): PushItem {
  const raw = new TextDecoder().decode(bytes)
  let data: unknown
  if ((headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) {
    data = Object.fromEntries(new URLSearchParams(raw))
  } else {
    try {
      // Too deep to be meant is only text.
      data = nestsTooDeep(raw) ? undefined : JSON.parse(raw)
    } catch {
      data = undefined
    }
  }
  const structured = typeof data === "object" && data !== null
  const title = titleOf(headers, data)
  return {
    ...(id === undefined ? {} : { id }),
    ...(title === undefined ? {} : { title: title.slice(0, 200) }),
    text: structured ? readable(data) : raw,
    ...(structured ? { data } : {}),
    headers,
  }
}

export async function servePushHook(
  request: Request,
  id: string,
  deps: {
    store: PushStore
    limiter: HookLimiter
    /**
     * Counts a signed webhook's requests before their bodies are read, by who
     * calls: a stranger who has the address uses up only their own.
     */
    door?: HookLimiter
    taken?: () => void
  },
): Promise<Response> {
  if (request.method !== "POST") return refuse(405, "POST only")
  const source = await deps.store.source(id)
  if (source?.kind !== "webhook" || source.id !== id || !source.enabled || source.auth === null)
    return refuse(404, "no such webhook")
  const limited = (key: string) => {
    const wait = deps.limiter.take(key)
    return wait > 0
      ? refuse(429, "too many requests to this webhook", { "retry-after": String(wait) })
      : undefined
  }
  // Counted apart: whoever only has the address cannot use up what the sender may send.
  const unproven = (why: string) => limited(`unproven:${id}`) ?? refuse(401, why)
  const { auth } = source
  if (auth === "bearer") {
    const given = request.headers.get("authorization") ?? ""
    const key = /^bearer\s+(\S+)$/i.exec(given)?.[1] ?? ""
    if (!(await deps.store.opens(id, key)))
      return unproven("authorization: Bearer <key> is needed, with this webhook's key")
  }
  if (auth !== "bearer") {
    const wait = deps.door?.take(`${id}:${request.headers.get("cf-connecting-ip") ?? ""}`) ?? 0
    if (wait > 0) return refuse(429, "too many requests", { "retry-after": String(wait) })
  }
  const bytes = await readCapped(request)
  if (bytes === "too big") return refuse(413, `a body is at most ${hookBodyCap} bytes`)
  let delivery = request.headers.get("webhook-id") ?? request.headers.get("idempotency-key") ?? ""
  if (auth !== "bearer") {
    const secret = await deps.store.signingSecret(id)
    if (secret === undefined) return refuse(503, "this webhook's secret cannot be read")
    const verdict = (auth === "standard" ? verifyStandard : verifyGithub)(
      secret,
      request.headers,
      bytes,
    )
    if (!verdict.ok) return unproven(verdict.why)
    delivery = verdict.delivery
  }
  const over = limited(id)
  if (over) return over
  const { entry, duplicate } = await deps.store.acceptInTurn(
    source,
    itemOf(bytes, request.headers, delivery === "" ? undefined : delivery.slice(0, 256)),
  )
  deps.taken?.()
  return Response.json({ entry, ...(duplicate ? { duplicate } : {}) }, { status: 202 })
}
