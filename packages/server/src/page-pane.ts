// A page pane: a child terminal whose tab shows an HTML file instead of its
// screen. start_terminal's `page` puts the file's path on the terminal's
// `lasso.page` label; this route serves that one file, from the terminal's own
// machine, and nothing else. The path comes from the terminal, never from the
// request.
//
// A page answers the agent the way a pane's form does: it posts
// `{lasso: "answer", form, values}` to its parent, lasso's UI, which sends it
// here, and one line `{form, values, at}` is appended to answers.jsonl beside
// the page's file. The page itself never reaches this route (see below).
//
// The page is someone's HTML (an agent's, a Claude artifact's) served from
// lasso's own origin, so it is always a sandbox without allow-same-origin: an
// opaque origin that reads no cookie of lasso's and whose requests to /api
// are cross-site, which guard.ts refuses. The header holds even when the page
// is opened on its own, outside the iframe.
import { appendFile } from "node:fs/promises"
import { dirname, join } from "node:path"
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

/** The largest answer kept: a form's values, not a file. */
const answerLimit = 64 * 1024

const word = /^[\w.-]{1,64}$/

/**
 * POST /api/terminals/:address/page/answers, from lasso's UI: one answer the
 * page posted, as `{form, values}`, appended to answers.jsonl beside the page.
 */
export async function servePageAnswer(
  request: Request,
  terminal: Terminal | undefined,
  call: Call,
  now: () => Date = () => new Date(),
): Promise<Response> {
  if (request.method !== "POST") return new Response("not allowed", { status: 405 })
  const path = terminal?.labels[pageLabel]
  if (!terminal || !path) return new Response("no such page", { status: 404 })
  const text = await request.text()
  if (text.length > answerLimit) return new Response("the answer is too large", { status: 413 })
  let body: { form?: unknown; values?: unknown }
  try {
    body = JSON.parse(text) as typeof body
  } catch {
    return new Response("an answer is JSON", { status: 400 })
  }
  const form = typeof body.form === "string" && word.test(body.form) ? body.form : "page"
  const values =
    body.values && typeof body.values === "object" && !Array.isArray(body.values)
      ? body.values
      : null
  if (values === null) return new Response("an answer has values: an object", { status: 400 })
  const line = `${JSON.stringify({ form, values, at: now().toISOString() })}\n`
  const answers = join(dirname(path), "answers.jsonl")
  const machine = machineOfAddress(terminal.address)
  try {
    if (machine === null) await appendFile(answers, line)
    else {
      const ran = await call<{ code: number | null }>("machine.exec", {
        argv: ["sh", "-c", 'printf %s "$2" >> "$1"', "sh", answers, line],
        timeout: 30,
        on: machine,
      })
      if (ran.code !== 0) throw new Error("append failed")
    }
  } catch {
    return new Response("the answer could not be kept", { status: 500 })
  }
  return Response.json({ ok: true })
}
