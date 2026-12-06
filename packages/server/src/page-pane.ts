// A page pane: a child terminal whose tab shows an HTML file instead of its
// screen. start_terminal's `page` puts the file's path on the terminal's
// `lasso.page` label; this route serves that one file, from the terminal's own
// machine, and nothing else. The path comes from the terminal, never from the
// request.
//
// A page only shows: anything an agent needs from the person goes through
// ask_user, never through the page.
//
// The page is someone's HTML (an agent's, a Claude artifact's) served from
// lasso's own origin, so it is always a sandbox without allow-same-origin: an
// opaque origin that reads no cookie of lasso's and whose requests to /api
// are cross-site, which guard.ts refuses. The header holds even when the page
// is opened on its own, outside the iframe.
import type { Terminal } from "@lasso/protocol"
import { machineOfAddress } from "./agents-find.ts"
import { openBytes } from "./file-media.ts"
import type { Call } from "./files.ts"

/** The label that makes a terminal a page pane: an absolute path to an HTML file. */
export const pageLabel = "lasso.page"

/** The largest page served: an artifact or a report, not a site. */
const pageLimit = 8 * 1024 * 1024

const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-cache",
}

/** GET (or HEAD) /api/terminals/:address/page: the page pane's HTML, with an ETag to poll. */
export async function servePage(
  request: Request,
  terminal: Terminal | undefined,
  call: Call,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("not allowed", { status: 405 })
  }
  const path = terminal?.labels[pageLabel]
  if (!terminal || !path) return new Response("no such page", { status: 404 })
  const file = await openBytes(call, machineOfAddress(terminal.address), path).catch(
    () => undefined,
  )
  if (!file) return new Response("the page's file is missing", { status: 404 })
  if (file.size > pageLimit) return new Response("the page is too large", { status: 413 })
  const headers = { ...pageHeaders, ETag: `"${file.size}-${Math.floor(file.mtime)}"` }
  if (request.headers.get("if-none-match") === headers.ETag) {
    return new Response(null, { status: 304, headers })
  }
  if (request.method === "HEAD") return new Response(null, { headers })
  const body = file.size > 0 ? await file.read(0, file.size - 1) : new Uint8Array()
  return new Response(body as BodyInit, { headers })
}
