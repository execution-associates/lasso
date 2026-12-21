// A job's HTML UI (spec.ui.html), served for its UI tab's frame: from lasso's
// own origin but always a sandbox without allow-same-origin (pageHeaders), so
// it reads no cookie of lasso's and its requests to /api are cross-site, which
// guard.ts refuses. What it knows of the job comes through window.lasso.job
// (ui-bridge.js), from the tab that frames it.
import bridge from "./ui-bridge.js" with { type: "text" }
import { pageHeaders } from "../page-document.ts"
import type { JobStore } from "./store.ts"

/** The document with the bridge first in its head, its doctype kept first. */
export function withBridge(html: string): string {
  const script = `<script>${bridge}</script>`
  const start =
    /^(?:\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*(?:<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i.exec(
      html,
    )![0]
  return start + script + html.slice(start.length)
}

export async function serveJobUi(
  request: Request,
  store: JobStore,
  name: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("not allowed", { status: 405 })
  const job = await store.get(name)
  const ui = job?.spec.ui
  if (!job || !ui || !("html" in ui)) return new Response("no such UI", { status: 404 })
  const headers = { ...pageHeaders, "Lasso-Page-Version": String(job.revision) }
  return new Response(request.method === "HEAD" ? null : withBridge(ui.html), { headers })
}
