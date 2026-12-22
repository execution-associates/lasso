// A page an agent opened (open_page), as a tab of its pane, in a frame.
//
// A file: the HTML its pane keeps (the server's pages.ts), served from lasso's
// origin, so the frame is a sandbox without allow-same-origin, as the page's
// own header is: it runs its script but reaches nothing of lasso's. Its
// version is polled, and the frame loads again when the file changes, so an
// agent redraws a page by rewriting the file. The version is lasso's own
// header, not the ETag, which Cloudflare may drop; and a page whose version
// can't be read still loads once, so a missing header never leaves it blank.
//
// An address (a dev server, say): the person's browser loads it from where it
// is. It is another origin, so it keeps its own (its hot reload needs it); an
// address on lasso's own origin is never framed that way, as it would reach
// lasso. A strip above it names the address and opens it in a new tab, for a
// site that refuses to be framed or a device that can't reach it.
//
// A tailnet or LAN address is a private one, and lasso's page usually is not
// (it comes through Cloudflare): Chrome's Local Network Access lets a public
// page load a private address in a frame only when the frame is allowed to
// ask, so the frame delegates that permission (allow=) and Chrome asks the
// person once. Without it Chrome aborts the load and the frame stays blank.
// Until they answer, Chrome holds the load and the frame shows nothing, and
// once they block it, it never loads: so a frame that hasn't loaded after a
// moment says why under the strip, and loads again when the permission comes.

import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Schema, Stream, Queue } from "effect"
import type { PanePage } from "../domain/pane.ts"
import { Icon } from "../icons.ts"
import { listenToPage, ownerViewer, pageUrl } from "./page-bridge.ts"
export { pageUrl } from "./page-bridge.ts"
import { AppMessage } from "../messages.ts"

const POLL_MS = 1000

// Both frames are `scheme-light`: in a dark lasso, a page that chose dark and
// set no background would otherwise be see-through, white text on the white
// frame. A scheme that differs from the frame's gets its own opaque canvas.
const sandbox =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"

/** A page's version, as its HEAD answer gives it: lasso's header, else its ETag, else "". */
export const pageVersion = (headers: Headers): string =>
  headers.get("lasso-page-version") ?? headers.get("etag") ?? ""

/** The frame's address for a version: the version in the query, so each one is a fresh load. */
export const pageSrc = (url: string, version: string): string =>
  version === "" ? url : `${url}?v=${encodeURIComponent(version)}`

const frameArgs = {
  url: Schema.String,
  page: Schema.String,
  id: Schema.String,
  title: Schema.String,
}

const PageFrame = Mount.makeStream(
  "PageFrame",
  { args: frameArgs },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<
      ReturnType<typeof AppMessage.EmittedPageEvent | typeof AppMessage.RequestedPageState>
    >(
      Effect.fnUntraced(function* (queue) {
        const frame = document.createElement("iframe")
        frame.className = "page-frame min-h-0 w-full flex-1 border-0 bg-paper scheme-light"
        frame.setAttribute("sandbox", sandbox)
        frame.setAttribute("referrerpolicy", "no-referrer")
        const missing = document.createElement("p")
        missing.className = "page-missing p-4 text-13 text-muted"
        missing.hidden = true
        node.append(frame, missing)
        let url = "",
          activeSecret = ""
        let attach: (secret: string) => void
        // The version on show; null until the frame has loaded once.
        let shown: string | null = null
        const check = () => {
          if (!url || frame.closest(".pane-page.hidden")) return
          const mount = attach
          void fetch(url, { method: "HEAD", cache: "no-store" })
            .then((answer) => {
              if (mount !== attach || !frame.isConnected) return
              if (!answer.ok) {
                frame.hidden = true
                missing.hidden = false
                missing.textContent =
                  answer.status === 404 ? "The page's file is missing." : "The page can't be shown."
                shown = null
                return
              }
              const version = pageVersion(answer.headers)
              frame.hidden = false
              missing.hidden = true
              const token = answer.headers.get("lasso-page-token")
              const src = pageSrc(token ? `${url}/~${token}/index.html` : url, version)
              const secret = answer.headers.get("lasso-page-bridge")
              if (!secret) {
                frame.hidden = true
                missing.hidden = false
                missing.textContent =
                  "The Page bridge is unavailable. Reload lasso after the server updates."
                return
              }
              if (src === shown && activeSecret === secret) return
              activeSecret = secret
              mount(secret)
              shown = src
              frame.src = src
            })
            .catch(() => undefined)
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => setInterval(check, POLL_MS)),
          (timer) => Effect.sync(() => clearInterval(timer)),
        )
        let stop: (() => void) | undefined
        yield* Effect.addFinalizer(() => Effect.sync(() => stop?.()))
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            attach = (secret: string) => {
              stop?.()
              stop = listenToPage(
                frame,
                { ...args, secret },
                (body, eventId) =>
                  Queue.offerUnsafe(
                    queue,
                    AppMessage.EmittedPageEvent({
                      page: args.page,
                      id: args.id,
                      body,
                      ...(eventId ? { eventId } : {}),
                    }),
                  ),
                (input) => Queue.offerUnsafe(queue, AppMessage.RequestedPageState(input)),
                ownerViewer(),
              )
            }
            if (url !== args.url) shown = null
            url = args.url
            check()
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

const addressSandbox = `${sandbox} allow-same-origin`

// Local Network Access's policy names: "local-network-access" first, then split
// into "local-network" (LAN, tailnet) and "loopback-network" (this device).
// A browser ignores a name it doesn't know.
const addressAllow = "local-network-access; local-network; loopback-network"

/** The frame an address is loaded in: its own origin, allowed to reach a private network. */
export const addressFrame = (): HTMLIFrameElement => {
  const frame = document.createElement("iframe")
  frame.className = "page-frame min-h-0 w-full flex-1 border-0 bg-paper scheme-light"
  frame.setAttribute("sandbox", addressSandbox)
  frame.setAttribute("allow", addressAllow)
  frame.setAttribute("referrerpolicy", "no-referrer")
  return frame
}

/** How long an address may take to load before its tab says what might be holding it. */
const HELD_MS = 3000

/** Local Network Access's permission, as this browser names it, or undefined where it has none. */
const localNetworkPermission = async (): Promise<PermissionStatus | undefined> => {
  // The newer name first: where both exist, the old one may be only an alias.
  for (const name of ["local-network", "local-network-access"]) {
    try {
      return await navigator.permissions.query({ name: name as PermissionName })
    } catch {
      // Not a permission this browser knows: try the next name.
    }
  }
  return undefined
}

/** What a tab whose address hasn't loaded says, by the local network permission's state. */
export const heldNotice = (state: PermissionState | undefined): string =>
  state === "denied"
    ? "This browser blocks lasso from reaching your local network, so a tailnet or LAN address can't load here. Allow Local network access in this site's settings (beside the address bar), or open it in a new tab."
    : state === "prompt"
      ? "Not loaded yet. A tailnet or LAN address needs your browser's OK: if it asks to let this site access other devices on your local network, choose Allow. Or open it in a new tab."
      : "Not loaded yet. If it stays blank, the site may refuse to be framed or this device may not reach it: open it in a new tab."

export const AddressFrame = Mount.makeStream(
  "AddressFrame",
  { args: frameArgs },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<
      ReturnType<typeof AppMessage.EmittedPageEvent | typeof AppMessage.RequestedPageState>
    >(
      Effect.fnUntraced(function* (queue) {
        const frame = addressFrame()
        const refused = document.createElement("p")
        refused.className = "page-missing p-4 text-13 text-muted"
        refused.hidden = true
        refused.textContent = "Lasso doesn't show its own address in a tab; open it in a new tab."
        const held = document.createElement("p")
        held.className = "page-held flex-none border-b border-line px-2 py-1 text-12 text-muted"
        held.hidden = true
        node.append(held, frame, refused)
        let loaded = false
        let timer: ReturnType<typeof setTimeout> | undefined
        let permission: PermissionStatus | undefined
        const load = (url: string) => {
          loaded = false
          held.hidden = true
          clearTimeout(timer)
          frame.src = url
          timer = setTimeout(() => {
            if (loaded) return
            held.textContent = heldNotice(permission?.state)
            held.hidden = false
          }, HELD_MS)
        }
        frame.addEventListener("load", () => {
          if (!frame.getAttribute("src")) return
          clearTimeout(timer)
          // A blocked load still fires load, with Chrome's error page in the
          // frame: while the permission is denied, keep saying why.
          if (permission?.state === "denied") {
            loaded = false
            held.textContent = heldNotice("denied")
            held.hidden = false
            return
          }
          loaded = true
          held.hidden = true
        })
        void localNetworkPermission().then((status) => {
          permission = status
          if (!status) return
          status.addEventListener("change", () => {
            const src = frame.getAttribute("src")
            if (!src || loaded) return
            // Allowed at last: the held or blocked load is gone, so load it again.
            if (status.state === "granted") {
              frame.removeAttribute("src")
              load(src)
            } else if (!held.hidden || status.state === "denied") {
              held.textContent = heldNotice(status.state)
              held.hidden = false
            }
          })
        })
        yield* Effect.addFinalizer(() => Effect.sync(() => clearTimeout(timer)))
        let stop: (() => void) | undefined
        yield* Effect.addFinalizer(() => Effect.sync(() => stop?.()))
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            stop?.()
            stop = listenToPage(
              frame,
              args,
              (body, eventId) =>
                Queue.offerUnsafe(
                  queue,
                  AppMessage.EmittedPageEvent({
                    page: args.page,
                    id: args.id,
                    body,
                    ...(eventId ? { eventId } : {}),
                  }),
                ),
              (input) => Queue.offerUnsafe(queue, AppMessage.RequestedPageState(input)),
            )
            const own = (() => {
              try {
                return new URL(args.url).origin === window.location.origin
              } catch {
                return true
              }
            })()
            frame.hidden = own
            refused.hidden = !own
            if (own) {
              clearTimeout(timer)
              held.hidden = true
              frame.removeAttribute("src")
            } else if (frame.getAttribute("src") !== args.url) load(args.url)
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

/** An opened page's frame, filling its tab: its file's, or its address's under a strip naming it. */
export const PageView = (h: Html.H<AppMessage>, page: string, id: string, opened: PanePage) =>
  opened.url === undefined
    ? h.div
        .class("page flex min-h-0 min-w-0 flex-1 flex-col bg-stage")
        .children(
          h.div
            .class("flex min-h-0 flex-1 flex-col")
            .onMount(PageFrame({ page, id, title: opened.title, url: pageUrl(page, id) })),
        )
    : h.div
        .class("page flex min-h-0 min-w-0 flex-1 flex-col bg-stage")
        .children(
          h.div
            .class(
              "page-address flex h-6 flex-none items-center gap-2 border-b border-line bg-surface-deep px-2 text-12 text-muted",
            )
            .children(
              h.span.class("min-w-0 flex-1 truncate-1 font-mono text-11").children(opened.url),
              h.a
                .class("page-open grid size-5 flex-none place-items-center hover:text-accent")
                .attr("href", opened.url)
                .attr("target", "_blank")
                .attr("rel", "noopener noreferrer")
                .attr("aria-label", "Open in a new tab")
                .attr("title", "Open in a new tab")
                .children(Icon(h, "external")),
            ),
          h.div
            .class("flex min-h-0 min-w-0 flex-1 flex-col")
            .onMount(AddressFrame({ page, id, title: opened.title, url: opened.url })),
        )
