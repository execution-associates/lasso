// GET /healthz: whether throne is up and reaches herdr-core, for an uptime
// monitor outside. This public response says nothing
// but "ok": no version, machines, counts or names.
import { serveClientMetadata } from "./gateway/metadata.ts"
import type { Registry } from "./gateway/registry.ts"
import type { AccessIdentity } from "./access.ts"

export const healthPath = "/healthz"

const cacheMs = 5_000
const timeoutMs = 2_000

/**
 * herdr-core's liveness, asked at most once per `cacheMs` however often the
 * path is hit, so a flood of requests from the internet is one cheap call.
 */
export class Health {
  private checked = 0
  private last = false
  private inflight: Promise<boolean> | undefined

  constructor(
    private readonly probe: () => Promise<unknown>,
    private readonly now: () => number = Date.now,
    private readonly limitMs = timeoutMs,
  ) {}

  check(): Promise<boolean> {
    if (this.inflight) return this.inflight
    if (this.checked !== 0 && this.now() - this.checked < cacheMs) return Promise.resolve(this.last)
    const asked = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          this.probe(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timed out")), this.limitMs)
          }),
        ])
        return true
      } catch {
        return false
      } finally {
        clearTimeout(timer)
      }
    })()
    this.inflight = asked
    return asked.then((ok) => {
      this.last = ok
      this.checked = this.now()
      this.inflight = undefined
      return ok
    })
  }
}

/** The health answer for exactly GET or HEAD /healthz, else undefined. */
export function serveHealth(
  request: Request,
  url: URL,
  health: Health,
): Promise<Response> | undefined {
  if (url.pathname !== healthPath) return undefined
  if (request.method !== "GET" && request.method !== "HEAD") return undefined
  return health.check().then((ok) => {
    const body = ok ? "ok" : "unavailable"
    return new Response(request.method === "HEAD" ? null : body, {
      status: ok ? 200 : 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    })
  })
}

/**
 * The Access listener's door: the health answer, a refusal, or the verified
 * caller. Only health and client metadata accept anonymous GET/HEAD.
 */
export async function gateAccess(
  request: Request,
  url: URL,
  verify: (token: string | null) => Promise<AccessIdentity | undefined>,
  health: Health,
  header: string,
  registry?: Registry,
): Promise<Response | AccessIdentity> {
  const healthy = serveHealth(request, url, health)
  if (healthy) return healthy
  const document = registry && serveClientMetadata(request, url, registry)
  if (document) return document
  const caller = await verify(request.headers.get(header))
  return caller ?? new Response("forbidden", { status: 403 })
}
