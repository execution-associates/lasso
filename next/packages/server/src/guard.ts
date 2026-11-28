// The local guard, run before anything else: a request must name this
// machine, and a browser request must come from lasso's own page. Without it
// any web page could open a websocket to a loopback lasso and type into a
// terminal.
import { hostname } from "node:os"

const names = new Set(
  ["localhost", "127.0.0.1", "[::1]", hostname().toLowerCase()].concat(
    (process.env.LASSO_HOSTNAMES ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
  ),
)

const bare = (host: string) => host.toLowerCase().replace(/:\d+$/, "")

/** A refusal, or undefined when the request may go on. */
export function refuse(request: Request): Response | undefined {
  const host = request.headers.get("host")
  if (!host || !names.has(bare(host))) {
    return new Response("unknown host", { status: 421 })
  }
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
    return new Response("cross-site request", { status: 403 })
  }
  return undefined
}
