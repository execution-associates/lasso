// A page's card in the Library shows the page itself: the page loaded in a
// frame at desktop width and scaled down to the card, inert, so it reads as a
// thumbnail and takes no clicks or keys.
//
// A file is served from lasso's origin, so its frame is a sandbox without
// allow-same-origin, as its tab's is (PageView.ts); a folder's page is reached
// through the token its HEAD answer names. An address loads from where it is,
// in its own origin, as its tab does. No bridge is attached: a preview sends
// no events and reads no state. While nothing has loaded, the card's mark shows.

import { Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"
import { addressFrame } from "../agent/PageView.ts"

const sandbox =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"

const own = (url: string): boolean => {
  try {
    return new URL(url, window.location.href).origin === window.location.origin
  } catch {
    return true
  }
}

export const PagePreview = Mount.makeStream(
  "PagePreview",
  { args: { src: Schema.String, address: Schema.Boolean } },
  (node: HTMLElement, { src, address }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const frame = address ? addressFrame() : document.createElement("iframe")
          frame.className = "library-preview-frame"
          if (!address) {
            frame.setAttribute("sandbox", sandbox)
            frame.setAttribute("referrerpolicy", "no-referrer")
          }
          frame.setAttribute("loading", "lazy")
          frame.setAttribute("tabindex", "-1")
          frame.setAttribute("aria-hidden", "true")
          frame.hidden = true
          frame.addEventListener("load", () => {
            if (!frame.getAttribute("src")) return
            frame.hidden = false
            node.classList.add("library-preview-on")
          })
          node.append(frame)
          if (address) {
            // Lasso's own origin is never framed with its own origin kept.
            if (!own(src)) frame.src = src
          } else {
            void fetch(src, { method: "HEAD", cache: "no-store" })
              .then((answer) => {
                if (!answer.ok || !frame.isConnected) return
                const token = answer.headers.get("lasso-page-token")
                frame.src = token ? `${src}/~${token}/index.html` : src
              })
              .catch(() => undefined)
          }
          return frame
        }),
        (frame) => Effect.sync(() => frame.remove()),
      ),
    ),
)
