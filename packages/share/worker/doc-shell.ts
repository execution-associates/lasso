declare const DOC_HTML: string
declare const DOC_CSS: string
declare const DOC_JS: string

/** Only static, bundled editor code runs here. All Doc data arrives over the
 * authenticated socket and is rendered by the editor or as textContent. */
export function docShell(): Response {
  const nonce = crypto.randomUUID()
  const html = DOC_HTML.replace(
    "</head>",
    () => `<style nonce="${nonce}">${DOC_CSS}</style></head>`,
  ).replace("</body>", () => `<script nonce="${nonce}">${DOC_JS}</script></body>`)
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "cross-origin-opener-policy": "same-origin",
    },
  })
}
