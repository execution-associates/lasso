import bridge from "./page-bridge.js" with { type: "text" }
export { bridge }
import type { PageEventsConfig } from "./page-event-types.ts"
export const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-cache, no-transform",
}
const inline = (data: unknown) => JSON.stringify(data).replaceAll("<", "\\u003c")
export function inject(
  bytes: Uint8Array,
  events: PageEventsConfig | undefined,
  entries: { entries: Array<[string, unknown, number]>; omitted: Array<[string, number, number]> },
  secret?: string,
) {
  const rules = inline(events?.forward ?? [])
  const snapshot = inline(entries)
  const script = `<script>window.__throneStorage=${snapshot};\nwindow.__throneBridge=${inline(secret ?? null)};\n${bridge}\nwindow.throne.forward(${rules})</script>`
  const html = new TextDecoder().decode(bytes)
  // Keep the doctype first so the browser stays in standards mode.
  const start =
    /^(?:\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*(?:<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i.exec(
      html,
    )![0]
  return start + script + html.slice(start.length)
}
export function isDocument(request: Request) {
  const dest = request.headers.get("sec-fetch-dest")
  return dest === null || ["iframe", "document", "frame", "embed", "object"].includes(dest)
}
