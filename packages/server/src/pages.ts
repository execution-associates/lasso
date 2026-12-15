// open_page: an agent shows the person an HTML page of its own (a report, a
// mockup, a chart, a Claude artifact, anything HTML, CSS and script can draw),
// or an https address such as a dev server with its own hot reload, in a tab
// of its pane, beside it on its lasso page. The page is kept in that
// pane's state (api-settings.ts keepOpenedPage), so it is there for whoever
// opens the page later, and each lasso page open now is told at once.
//
// An address is loaded by the person's browser straight from where it is
// (lasso never fetches it), so it shows only where that browser reaches it: a
// tailnet address on a device on the tailnet. It is another origin, so it
// keeps its own in the frame (its hot reload needs it); the UI never frames
// lasso's own origin that way (PageView.ts).
//
// A file is someone's HTML served from lasso's own origin, so it is always
// a sandbox without allow-same-origin: an opaque origin that reads no cookie
// of lasso's and whose requests to /api are cross-site, which guard.ts
// refuses. The header holds even when the page is opened on its own, outside
// the frame. A page only shows: anything an agent needs from the person goes
// through ask_user, never through the page.
//
// The tab polls the file's version to redraw it, and reads it from a header of
// lasso's own, Lasso-Page-Version: behind Cloudflare an ETag can't carry it,
// as the zone's Email Obfuscation turns a strong ETag weak or drops it, and a
// tab that waited for one never loaded the page at all. no-transform asks
// proxies to hand the agent's HTML over as it wrote it.
import { createHash } from "node:crypto"
import { basename, extname, isAbsolute, normalize, posix } from "node:path"
import type { Db } from "@lasso/chat-server/pg"
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import { keepOpenedPage, pageUrlOk, readUiState } from "./api-settings.ts"
import { openBytes } from "./file-media.ts"
import type { Call, Files } from "./files.ts"

/** The largest page served: an artifact or a report, not a site. */
const pageLimit = 8 * 1024 * 1024

const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-cache, no-transform",
}

/** The header the tab polls for a page's version (PageView.ts). */
export const pageVersionHeader = "Lasso-Page-Version"

/** A page's id in its pane: the same file opened again is the same tab. */
export const pageIdOf = (host: string | null, path: string): string =>
  createHash("sha256")
    .update(`${host ?? ""}\n${path}`)
    .digest("hex")
    .slice(0, 12)

/** The agent a terminal belongs to, with its page's key (an agent's id, or `bot:<name>`). */
export interface PageOwner {
  readonly page: string
  readonly address: string
  readonly machine: string | null
  readonly cwd: string | null
}

export interface PageActionDeps {
  readonly store: Db
  readonly files: Files
  /** The agent a terminal belongs to (itself, or the agent it is a tab of). */
  readonly ownerAt: (address: string) => PageOwner | undefined
  /** The terminal running a Claude Code session, by its id (sent by lasso's mod). */
  readonly sessionTerminal: (session: string) => Promise<{ address: string } | undefined>
}

export function pageActions(deps: PageActionDeps): ReadonlyArray<LassoAction> {
  return [
    action({
      name: "open_page",
      description:
        "Show the person a page in a tab beside your agent on its lasso page. Either path: one self-contained .html file (styles, script and pictures inline, or from the web; a relative path is from the agent's folder), drawn again each time the file changes, in a sandbox that can't reach lasso: a report, a mockup, a chart, a Claude artifact. Or url: an https address the person's browser loads as it is, such as a dev server, which its own hot reload keeps current; a tailnet or LAN address shows only on a device that reaches it, after the browser asks the person once to let lasso reach their local network, and a site that refuses to be framed shows blank (the tab opens it in a new tab). The same file or address again is the same tab, shown. The person's clicks don't reach you, so ask with ask_user. Kept in the agent's pane, so it is there when they look.",
      method: "POST",
      path: "open-page",
      input: Schema.Struct({
        /** An HTML file; or give url. */
        path: Schema.optionalKey(Schema.String),
        /** An https address; or give path. */
        url: Schema.optionalKey(Schema.String),
        /** The tab's name; absent: the file's. */
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        /** Sent by lasso's mod: the Claude Code session asking. */
        session: Schema.optionalKey(Schema.String),
        /** The agent's terminal, by address, when the session is not known. */
        terminal: Schema.optionalKey(Schema.String),
      }),
      run: async ({ path, url, title, session, terminal }) => {
        const link = (url ?? "").trim()
        const file = (path ?? "").trim()
        if ((link === "") === (file === ""))
          throw new ActionError("give a page's path, or its url: one of the two")
        if (link !== "" && !pageUrlOk(link))
          throw new ActionError("a page's url must be an https address")
        const address =
          terminal !== undefined
            ? terminal
            : session !== undefined
              ? (await deps.sessionTerminal(session))?.address
              : undefined
        const owner = address === undefined ? undefined : deps.ownerAt(address)
        if (!owner)
          throw new ActionError(
            "a page opens beside an agent: call it from an agent lasso runs, or give its terminal",
          )
        if (link !== "") {
          const id = pageIdOf(null, `url\n${link}`)
          const name = (title ?? "").trim() || new URL(link).host
          await keepOpenedPage(deps.store, owner.page, id, { url: link, title: name })
          const shown = deps.files.open({
            path: link,
            host: null,
            line: null,
            terminal: owner.address,
            page: { id, title: name, url: link },
          })
          return { url: link, page: owner.page, tab: `p:${id}`, shown }
        }
        const full = isAbsolute(file)
          ? normalize(file)
          : owner.cwd !== null
            ? posix.join(owner.cwd, file)
            : (() => {
                throw new ActionError(
                  "a relative path needs the agent's folder; give an absolute path",
                )
              })()
        const id = pageIdOf(owner.machine, full)
        const name = (title ?? "").trim() || basename(full, extname(full)) || "Page"
        await keepOpenedPage(deps.store, owner.page, id, {
          path: full,
          ...(owner.machine === null ? {} : { host: owner.machine }),
          title: name,
        })
        const shown = deps.files.open({
          path: full,
          host: owner.machine,
          line: null,
          terminal: owner.address,
          page: { id, title: name },
        })
        return { path: full, page: owner.page, tab: `p:${id}`, shown }
      },
    }),
  ]
}

/** GET (or HEAD) /api/pages/:page/:id: an opened page's HTML, with an ETag to poll. */
export async function servePage(
  request: Request,
  store: Db,
  call: Call,
  page: string,
  id: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("not allowed", { status: 405 })
  }
  const opened = (await readUiState(store)).panes?.[page]?.pages?.[id]
  // An address is loaded from where it is, never through lasso.
  if (!opened || !("path" in opened)) return new Response("no such page", { status: 404 })
  const file = await openBytes(call, opened.host ?? null, opened.path).catch(() => undefined)
  if (!file) return new Response("the page's file is missing", { status: 404 })
  if (file.size > pageLimit) return new Response("the page is too large", { status: 413 })
  const version = `${file.size}-${Math.floor(file.mtime)}`
  const headers = { ...pageHeaders, ETag: `"${version}"`, [pageVersionHeader]: version }
  if (request.headers.get("if-none-match") === headers.ETag) {
    return new Response(null, { status: 304, headers })
  }
  if (request.method === "HEAD") return new Response(null, { headers })
  const body = file.size > 0 ? await file.read(0, file.size - 1) : new Uint8Array()
  return new Response(body as BodyInit, { headers })
}
