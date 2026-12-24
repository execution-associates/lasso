// The local guard, run before anything else: a request must name this
// machine, and a browser request must come from throne's own page. Without it
// any web page could open a websocket to a loopback throne and type into a
// terminal.
import type { PageTokens } from "./page-assets.ts"
import { hostname } from "node:os"

// Read at each request: Settings › Server can change the host names while throne runs.
const names = () =>
  new Set(
    ["localhost", "127.0.0.1", "[::1]", hostname().toLowerCase()].concat(
      (process.env.THRONE_HOSTNAMES ?? "")
        .split(",")
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name !== ""),
    ),
  )

const bare = (host: string) => host.toLowerCase().replace(/:\d+$/, "")

/**
 * A refusal, or undefined when the request may go on. `knownHost` is false on
 * the Access listener, where the verified assertion already proves the path.
 */
export function refuse(
  request: Request,
  knownHost = true,
  tokens?: PageTokens,
): Response | undefined {
  const host = request.headers.get("host")
  if (!host || (knownHost && !names().has(bare(host)))) {
    return new Response("unknown host", { status: 421 })
  }
  if (request.url.includes("/api/pages/") && tokens?.asset(request)) return undefined
  const origin = request.headers.get("origin")
  if (origin !== null) {
    let originHost: string
    try {
      originHost = new URL(origin).host
    } catch {
      return new Response("cross-site request", { status: 403 })
    }
    if (originHost.toLowerCase() !== host.toLowerCase()) {
      return new Response("cross-site request", { status: 403 })
    }
  } else if (request.headers.get("sec-fetch-site") === "cross-site") {
    // Following a link to the app from another site is fine: it loads the
    // page and nothing else. Every other cross-site request is refused.
    const path = new URL(request.url).pathname
    const opensThePage =
      request.method === "GET" &&
      request.headers.get("sec-fetch-mode") === "navigate" &&
      !request.headers.has("upgrade") &&
      !path.startsWith("/api/") &&
      !path.startsWith("/ws/")
    if (!opensThePage) return new Response("cross-site request", { status: 403 })
  }
  return undefined
}
