// A page's card in the Library shows the page itself: the page loaded in a
// frame at desktop width and scaled down to the card, inert, so it reads as a
// thumbnail and takes no clicks or keys.
//
// A preview only shows: its frame runs the page's script and nothing more (no
// dialogs, downloads or popups, which would fire as the Library opens). A file
// is served from lasso's origin, so its frame keeps no origin of its own; a
// folder's page is reached through the token its HEAD answer names. An address
// loads from where it is, in its own origin. It is let reach a private network
// only where this browser already allows it, so the Library never brings up
// Chrome's local network prompt. Nothing loads until the card is on screen.
// While nothing has loaded, the card's mark shows. A shield over the frame
// (the card's own) takes every touch, so a swipe scrolls the Library.

import { Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"
import { addressFrame } from "../agent/PageView.ts"

const own = (url: string): boolean => {
  try {
    return new URL(url, window.location.href).origin === window.location.origin
  } catch {
    return true
  }
}

/** Whether this browser already lets lasso's page reach the local network (Local Network Access). */
const localNetworkGranted = async (): Promise<boolean> => {
  for (const name of ["local-network", "local-network-access"]) {
    try {
      return (
        (await navigator.permissions.query({ name: name as PermissionName })).state === "granted"
      )
    } catch {
      // Not a permission this browser knows: try the next name.
    }
  }
  return false
}

/** Where a file page loads: a folder's through the token its HEAD answer names. Null: it can't be shown. */
const pageEntry = async (src: string): Promise<string | null> => {
  const answer = await fetch(src, { method: "HEAD", cache: "no-store" }).catch(() => undefined)
  if (!answer?.ok) return null
  const token = answer.headers.get("lasso-page-token")
  return token ? `${src}/~${token}/index.html` : src
}

export const PagePreview = Mount.makeStream(
  "PagePreview",
  { args: { src: Schema.String, address: Schema.Boolean } },
  (node: HTMLElement, { src, address }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let frame: HTMLIFrameElement | undefined
          const show = (made: HTMLIFrameElement, url: string) => {
            frame = made
            made.className = "library-preview-frame"
            made.setAttribute(
              "sandbox",
              address ? "allow-scripts allow-same-origin" : "allow-scripts",
            )
            made.setAttribute("referrerpolicy", "no-referrer")
            made.setAttribute("tabindex", "-1")
            // iOS scrolls a frame under a finger even with pointer-events off,
            // so a swipe down the Library would scroll a card's page instead.
            made.setAttribute("scrolling", "no")
            made.setAttribute("aria-hidden", "true")
            made.hidden = true
            made.addEventListener("load", () => {
              made.hidden = false
              node.classList.add("library-preview-on")
            })
            node.append(made)
            made.src = url
          }
          const load = () => {
            if (address) {
              // Lasso's own origin is never framed with its own origin kept.
              if (own(src)) return
              void localNetworkGranted().then((granted) => {
                if (!node.isConnected) return
                show(granted ? addressFrame() : document.createElement("iframe"), src)
              })
            } else {
              void pageEntry(src).then((url) => {
                if (url !== null && node.isConnected) show(document.createElement("iframe"), url)
              })
            }
          }
          const seen = new IntersectionObserver((entries) => {
            if (!entries.some((one) => one.isIntersecting)) return
            seen.disconnect()
            load()
          })
          seen.observe(node)
          return () => {
            seen.disconnect()
            frame?.remove()
          }
        }),
        (stop) => Effect.sync(stop),
      ),
    ),
)
