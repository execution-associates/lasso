// A page pane's body: the HTML file its terminal names (the server's
// page-pane.ts), in a frame in place of the terminal's screen. The frame is a
// sandbox without allow-same-origin, as the page's own header is: the page
// runs its script but reaches nothing of lasso's. Its ETag is polled, and the
// frame loads again when the file changes, so an agent redraws a page by
// rewriting the file.
//
// A page answers the agent with `parent.postMessage({lasso: "answer", form,
// values}, "*")`. Only a message from this pane's own frame is taken; it goes
// to the server, which appends it to answers.jsonl beside the page, and the
// page is told `{lasso: "answered", ok}`.
import { Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import type { Terminal } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import type { AppMessage } from "../messages.ts"

const POLL_MS = 1000

const sandbox =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"

const PageFrame = Mount.makeStream(
  "PageFrame",
  { args: { address: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<never>(
      Effect.fnUntraced(function* () {
        const frame = document.createElement("iframe")
        frame.className = "page-frame min-h-0 w-full flex-1 border-0 bg-white"
        frame.setAttribute("sandbox", sandbox)
        frame.setAttribute("referrerpolicy", "no-referrer")
        const missing = document.createElement("p")
        missing.className = "page-missing p-4 text-13 text-muted"
        missing.hidden = true
        node.append(frame, missing)
        let address = ""
        let shown = ""
        const url = () => `/api/terminals/${encodeURIComponent(address)}/page`
        const check = () => {
          if (!address) return
          void fetch(url(), { method: "HEAD", cache: "no-store" })
            .then((answer) => {
              if (!answer.ok) {
                frame.hidden = true
                missing.hidden = false
                missing.textContent =
                  answer.status === 404 ? "The page's file is missing." : "The page can't be shown."
                shown = ""
                return
              }
              const tag = answer.headers.get("etag") ?? ""
              frame.hidden = false
              missing.hidden = true
              if (tag === shown) return
              shown = tag
              frame.src = `${url()}?v=${encodeURIComponent(tag)}`
            })
            .catch(() => undefined)
        }
        const answer = (event: MessageEvent) => {
          if (event.source !== frame.contentWindow || !address) return
          const data = event.data as { lasso?: unknown; form?: unknown; values?: unknown } | null
          if (!data || typeof data !== "object" || data.lasso !== "answer") return
          const reply = (ok: boolean) =>
            // The page's origin is opaque, so "*" is the only target that reaches it.
            frame.contentWindow?.postMessage({ lasso: "answered", ok }, "*")
          void fetch(`${url()}/answers`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ form: data.form, values: data.values }),
          })
            .then((done) => reply(done.ok))
            .catch(() => reply(false))
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => window.addEventListener("message", answer)),
          () => Effect.sync(() => window.removeEventListener("message", answer)),
        )
        yield* Effect.acquireRelease(
          Effect.sync(() => setInterval(check, POLL_MS)),
          (timer) => Effect.sync(() => clearInterval(timer)),
        )
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            address = args.address
            shown = ""
            check()
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

/** The page in place of a terminal, keyed by address like Screen. */
export const PageScreen = (h: Html.H<AppMessage>, terminal: Terminal) =>
  h.div
    .key(`page:${terminal.address}`)
    .class("page flex min-h-0 min-w-0 flex-1 flex-col bg-stage")
    .onMount(PageFrame({ address: terminal.address }))
