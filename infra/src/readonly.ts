// THRONE_INFRA_READONLY=1: every request to the Cloudflare API other than a
// read fails before it leaves the process, and is named on stderr. A deploy
// under it can adopt existing resources (adoption only reads when the
// declared values match what is there) and proves it wrote nothing.
const READS = new Set(["GET", "HEAD", "OPTIONS"])

export const guardReadOnly = (): void => {
  const fetch = globalThis.fetch
  const guarded = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined
    const url = new URL(request?.url ?? String(input))
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase()
    if (url.hostname === "api.cloudflare.com" && !READS.has(method)) {
      console.error(`[read-only] refused ${method} ${url.pathname}`)
      return Promise.reject(new Error(`read-only: refused ${method} ${url.pathname}`))
    }
    return fetch(input, init)
  }
  globalThis.fetch = Object.assign(guarded, fetch) as typeof globalThis.fetch
}
