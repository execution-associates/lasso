import { Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import type { TerminalControl, TerminalNotice } from "@lasso/protocol"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal as Xterm } from "@xterm/xterm"
import { Effect, Queue, Schema, Stream } from "effect"

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback

// Puts an xterm.js terminal in the element and joins it to the terminal's
// attach stream. It reports once, when the stream ends.
export const AttachTerminal = Mount.makeStream(
  "AttachTerminal",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<string>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const term = new Xterm({
              fontFamily: css("--font-mono", "ui-monospace, monospace"),
              fontSize: 13,
              cursorBlink: true,
              scrollback: 5000,
              allowProposedApi: true,
              theme: {
                background: css("--surface", "#0b0d10"),
                foreground: css("--ink", "#e6e8eb"),
                cursor: css("--accent", "#f0b35a"),
              },
            })
            const fit = new FitAddon()
            term.loadAddon(fit)
            term.open(node)
            fit.fit()

            const scheme = location.protocol === "https:" ? "wss" : "ws"
            const socket = new WebSocket(
              `${scheme}://${location.host}/ws/term?t=${encodeURIComponent(address)}&cols=${term.cols}&rows=${term.rows}`,
            )
            socket.binaryType = "arraybuffer"
            const control = (message: TerminalControl) => {
              if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
            }
            const encoder = new TextEncoder()
            socket.onmessage = (event) => {
              if (typeof event.data === "string") {
                const notice = JSON.parse(event.data) as TerminalNotice
                if (notice.type === "closed") Queue.offerUnsafe(queue, notice.reason)
                return
              }
              term.write(new Uint8Array(event.data as ArrayBuffer))
            }
            socket.onopen = () => {
              control({ type: "resize", cols: term.cols, rows: term.rows })
              term.focus()
            }
            const typed = term.onData((data) => {
              if (socket.readyState === WebSocket.OPEN) socket.send(encoder.encode(data))
            })
            const binary = term.onBinary((data) => {
              if (socket.readyState !== WebSocket.OPEN) return
              socket.send(Uint8Array.from(data, (char) => char.charCodeAt(0)))
            })
            const resized = term.onResize(({ cols, rows }) =>
              control({ type: "resize", cols, rows }),
            )
            const onFocus = () => control({ type: "focus", focused: true })
            const onBlur = () => control({ type: "focus", focused: false })
            term.textarea?.addEventListener("focus", onFocus)
            term.textarea?.addEventListener("blur", onBlur)
            const observer = new ResizeObserver(() => fit.fit())
            observer.observe(node)

            return () => {
              observer.disconnect()
              typed.dispose()
              binary.dispose()
              resized.dispose()
              socket.close()
              term.dispose()
            }
          }),
          (dispose) => Effect.sync(dispose),
        )
      }),
    ),
)

const TerminalPaneMessage = UiSchema.TaggedEnum({
  ClosedStream: { reason: Schema.String },
})

/** One terminal, full size. Key it by address: a new address is a new pane. */
export const TerminalPane = Html.component({
  name: "TerminalPane",
  props: Schema.Struct({ address: Schema.String }),
  model: Schema.Struct({ closed: Schema.NullOr(Schema.String) }),
  message: TerminalPaneMessage,
}).make({
  init: () => ({ closed: null }),
  update: {
    ClosedStream: ($, { reason }) => $.evolve({ closed: reason }),
  },
  view: (h, model) =>
    h.div.class("pane").children(
      h.div.class("pane-term").onMount(
        AttachTerminal({ address: h.props.address }).pipe(
          Mount.map((reason) => TerminalPaneMessage.ClosedStream({ reason })),
        ),
      ),
      model.closed !== null && h.div.class("pane-closed").children(`Ended: ${model.closed}`),
    ),
})
