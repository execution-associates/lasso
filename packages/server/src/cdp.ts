// A browser's DevTools, through lasso: /cdp/b/<id>/<token>/ answers what
// Chromium's own port does (/json/version, /json/list, /json/new, …, and the
// /devtools/… websockets), so any CDP client takes the address as it would
// Chromium's: a raw script, chrome-devtools-mcp --browserUrl, Playwright's
// connectOverCDP. Lasso never parses CDP; it checks the token, starts a
// launched browser on first use, rewrites the websocket addresses in the JSON
// to its own, and pipes the sockets. The address is a credential: it is never
// logged, and a wrong or revoked token reads as no such page.
import type { ServerWebSocket } from "bun"
import { admits, type BrowserManager, type BrowserStore, type BrowserTokens } from "./browsers.ts"
import { refuse } from "./guard.ts"

export interface CdpDeps {
  readonly store: BrowserStore
  readonly manager: BrowserManager
  readonly tokens: BrowserTokens
}

/** What a proxied CDP websocket carries in Bun's `ws.data`. */
export interface CdpSocket {
  readonly cdp: {
    readonly upstream: string
    readonly release: () => void
  }
  remote?: WebSocket | undefined
  early: Array<string | Buffer<ArrayBuffer>>
}

export const cdpPrefix = "/cdp/b/"

const notFound = () => new Response("not found", { status: 404 })

/** The address a holder gives a CDP client: lasso's base for that browser. */
export const cdpAddress = (base: string, id: string, token: string): string =>
  `${base.replace(/\/+$/, "")}${cdpPrefix}${id}/${token}`

const pathOf = (value: string): string | undefined => {
  try {
    const path = new URL(value).pathname
    return path.startsWith("/devtools/") ? path : undefined
  } catch {
    return undefined
  }
}

/**
 * Rewrites every websocket address in a DevTools JSON answer to lasso's own,
 * keeping only the /devtools/… path Chromium gave.
 */
export function rewriteDevtools(body: unknown, publicBase: string): unknown {
  const wsBase = publicBase.replace(/^http/, "ws")
  const one = (entry: unknown): unknown => {
    if (typeof entry !== "object" || entry === null) return entry
    const record = { ...(entry as Record<string, unknown>) }
    if (typeof record.webSocketDebuggerUrl === "string") {
      const path = pathOf(record.webSocketDebuggerUrl)
      record.webSocketDebuggerUrl = path ? `${wsBase}${path}` : undefined
    }
    if (typeof record.devtoolsFrontendUrl === "string") {
      // Its ws= parameter names Chromium's port, which no client can reach.
      record.devtoolsFrontendUrl = record.devtoolsFrontendUrl.replace(
        /([?&]ws=)[^&/]+/,
        `$1${wsBase.replace(/^wss?:\/\//, "")}`,
      )
    }
    return record
  }
  return Array.isArray(body) ? body.map(one) : one(body)
}

/**
 * Serves a /cdp/b/… request, or answers undefined when the path is not one.
 * `upgrade` takes the request over as a websocket with the given data.
 */
export async function serveCdp(
  request: Request,
  url: URL,
  deps: CdpDeps,
  upgrade: (data: CdpSocket) => boolean,
): Promise<Response | undefined> {
  if (!url.pathname.startsWith(cdpPrefix)) return undefined
  // A web page may never drive a browser: no Origin but lasso's own.
  const refusal = refuse(request, false)
  if (refusal) return refusal
  const [id, token, ...rest] = url.pathname.slice(cdpPrefix.length).split("/")
  if (!id || !token) return notFound()
  const spec = await deps.store.get(id)
  const holder = spec ? deps.tokens.holderOf(id, token) : undefined
  if (!spec || !holder || !admits(spec, holder)) return notFound()

  let upstream: string
  try {
    upstream = await deps.manager.upstream(spec)
  } catch (error) {
    return new Response(error instanceof Error ? error.message : "the browser did not start", {
      status: 503,
    })
  }
  const path = rest.join("/")
  const host = request.headers.get("host") ?? url.host
  const publicBase = `http://${host}${cdpPrefix}${id}/${token}`

  if (path.startsWith("devtools/")) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a websocket", { status: 400 })
    }
    // The browser's own socket without its run's id, `devtools/browser`: a
    // stable address for a client that takes a websocket (chrome-devtools-mcp
    // --wsEndpoint, which resolves --browserUrl's /json/version from the root
    // and so cannot use lasso's path). Asked of the browser now, so a restart
    // is followed; a browser that takes the id-less path itself gets it as is.
    let socketPath = path
    if (path === "devtools/browser") {
      try {
        const version = await fetch(`${upstream}/json/version`, {
          signal: AbortSignal.timeout(10_000),
        })
        const named = version.ok
          ? (((await version.json()) as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl ??
            undefined)
          : undefined
        const resolved = typeof named === "string" ? pathOf(named) : undefined
        if (resolved) socketPath = resolved.slice(1)
      } catch {
        // Unanswered: the id-less path goes up as it is.
      }
    }
    const release = deps.manager.open(id)
    const data: CdpSocket = {
      cdp: {
        upstream: `${upstream.replace(/^http/, "ws")}/${socketPath}${url.search}`,
        release,
      },
      early: [],
    }
    if (upgrade(data)) return undefined as unknown as Response
    release()
    return new Response("expected a websocket", { status: 400 })
  }

  if (path === "json" || path.startsWith("json/")) {
    let answer: Response
    try {
      answer = await fetch(`${upstream}/${path}${url.search}`, {
        method: request.method === "PUT" ? "PUT" : "GET",
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      return new Response("the browser did not answer", { status: 502 })
    }
    const text = await answer.text()
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      // /json/activate and /json/close answer plain text.
      return new Response(text, { status: answer.status })
    }
    return new Response(JSON.stringify(rewriteDevtools(body, publicBase)), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    })
  }
  return notFound()
}

// ---- the websocket's two ends ----------------------------------------------------------

export function cdpOpen(ws: ServerWebSocket<CdpSocket>): void {
  const data = ws.data
  // Bun's client sends no Origin, which is what Chromium admits without
  // --remote-allow-origins.
  const remote = new WebSocket(data.cdp.upstream)
  remote.binaryType = "arraybuffer"
  data.remote = remote
  remote.addEventListener("open", () => {
    for (const message of data.early.splice(0)) remote.send(message)
  })
  remote.addEventListener("message", (event) => {
    if (ws.readyState === 1) ws.send(event.data as string | ArrayBuffer)
  })
  const end = () => {
    data.cdp.release()
    if (ws.readyState === 1) ws.close()
  }
  remote.addEventListener("close", end)
  remote.addEventListener("error", end)
}

export function cdpMessage(ws: ServerWebSocket<CdpSocket>, message: string | Buffer): void {
  const remote = ws.data.remote
  // A frame Bun hands over is never backed by shared memory, which is all that
  // WebSocket.send's type refuses in a Buffer.
  const frame = message as string | Buffer<ArrayBuffer>
  if (remote?.readyState === WebSocket.OPEN) remote.send(frame)
  else ws.data.early.push(frame)
}

export function cdpClose(ws: ServerWebSocket<CdpSocket>): void {
  ws.data.cdp.release()
  const remote = ws.data.remote
  if (remote && remote.readyState <= WebSocket.OPEN) remote.close()
}
