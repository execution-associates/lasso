import { Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import type { TerminalControl, TerminalNotice } from "@lasso/protocol"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal as Xterm } from "@xterm/xterm"
import { Effect, Queue, Schema, Stream } from "effect"

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback

// Puts an xterm.js terminal in the element and joins it to the terminal's
// attach stream. It reports once per stream, when the stream ends.
//
// Watching draws the terminal at the size its program already has, scaled to
// fit, and sends nothing: no keys and no size. Taking it over sizes the
// terminal to this element, as herdr-core's last active viewer does.
export const AttachTerminal = Mount.makeStream(
  "AttachTerminal",
  {
    args: {
      address: Schema.String,
      watching: Schema.Boolean,
      cols: Schema.Number,
      rows: Schema.Number,
    },
  },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<string>(
      Effect.fnUntraced(function* (queue) {
        const view = yield* Effect.acquireRelease(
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

            let socket: WebSocket | undefined
            let watching = true
            const encoder = new TextEncoder()
            const control = (message: TerminalControl) => {
              if (!watching && socket?.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify(message))
              }
            }
            const layout = () => {
              const screen = node.querySelector<HTMLElement>(".xterm")
              if (!watching) {
                if (screen) screen.style.transform = ""
                fit.fit()
                return
              }
              if (!screen) return
              screen.style.transform = ""
              const scale = Math.min(
                1,
                node.clientWidth / Math.max(screen.scrollWidth, 1),
                node.clientHeight / Math.max(screen.scrollHeight, 1),
              )
              screen.style.transformOrigin = "top left"
              screen.style.transform = scale < 1 ? `scale(${scale})` : ""
            }

            const connect = (args: {
              address: string
              watching: boolean
              cols: number
              rows: number
            }) => {
              socket?.close()
              watching = args.watching
              term.reset()
              term.options.disableStdin = watching
              term.options.cursorBlink = !watching
              if (watching && args.cols > 0 && args.rows > 0) term.resize(args.cols, args.rows)
              layout()
              const scheme = location.protocol === "https:" ? "wss" : "ws"
              const query = new URLSearchParams({
                t: args.address,
                cols: String(term.cols),
                rows: String(term.rows),
              })
              if (watching) query.set("observe", "1")
              const next = new WebSocket(`${scheme}://${location.host}/ws/term?${query}`)
              next.binaryType = "arraybuffer"
              next.onmessage = (event) => {
                if (next !== socket) return
                if (typeof event.data === "string") {
                  const notice = JSON.parse(event.data) as TerminalNotice
                  if (notice.type === "closed") Queue.offerUnsafe(queue, notice.reason)
                  return
                }
                term.write(new Uint8Array(event.data as ArrayBuffer))
              }
              next.onopen = () => {
                if (next !== socket || watching) return
                control({ type: "resize", cols: term.cols, rows: term.rows })
                term.focus()
              }
              socket = next
            }

            const typed = term.onData((data) => {
              if (!watching && socket?.readyState === WebSocket.OPEN) {
                socket.send(encoder.encode(data))
              }
            })
            const binary = term.onBinary((data) => {
              if (watching || socket?.readyState !== WebSocket.OPEN) return
              socket.send(Uint8Array.from(data, (char) => char.charCodeAt(0)))
            })
            const resized = term.onResize(({ cols, rows }) =>
              control({ type: "resize", cols, rows }),
            )
            const onFocus = () => control({ type: "focus", focused: true })
            const onBlur = () => control({ type: "focus", focused: false })
            term.textarea?.addEventListener("focus", onFocus)
            term.textarea?.addEventListener("blur", onBlur)
            const observer = new ResizeObserver(layout)
            observer.observe(node)

            return {
              connect,
              dispose: () => {
                observer.disconnect()
                typed.dispose()
                binary.dispose()
                resized.dispose()
                const open = socket
                socket = undefined
                open?.close()
                term.dispose()
              },
            }
          }),
          (made) => Effect.sync(made.dispose),
        )
        // `changes` starts with the current args, so this is also the first connect.
        yield* Stream.runForEach(changes, (args) => Effect.sync(() => view.connect(args))).pipe(
          Effect.forkScoped,
        )
      }),
    ),
)

const TerminalPaneMessage = UiSchema.TaggedEnum({
  ClosedStream: { reason: Schema.String },
  ClickedTakeOver: {},
})

/**
 * One terminal, full size. Key it by address: a new address is a new pane.
 * A terminal lasso did not start is only watched until the person takes it
 * over, so looking at it never resizes it under whoever else has it open.
 */
export const TerminalPane = Html.component({
  name: "TerminalPane",
  props: Schema.Struct({
    address: Schema.String,
    own: Schema.Boolean,
    cols: Schema.Number,
    rows: Schema.Number,
  }),
  model: Schema.Struct({
    closed: Schema.NullOr(Schema.String),
    takenOver: Schema.Boolean,
  }),
  message: TerminalPaneMessage,
}).make({
  init: () => ({ closed: null, takenOver: false }),
  update: {
    ClosedStream: ($, { reason }) => $.evolve({ closed: reason }),
    ClickedTakeOver: ($) => $.evolve({ takenOver: true, closed: null }),
  },
  view: (h, model) => {
    const watching = !h.props.own && !model.takenOver
    return h.div.class("pane").children(
      h.div.class(watching ? "pane-term pane-watching" : "pane-term").onMount(
        AttachTerminal({
          address: h.props.address,
          watching,
          // Only a watcher follows the terminal's size; a new size must not
          // reconnect the stream of the viewer that set it.
          cols: watching ? h.props.cols : 0,
          rows: watching ? h.props.rows : 0,
        }).pipe(Mount.map((reason) => TerminalPaneMessage.ClosedStream({ reason }))),
      ),
      watching &&
        h.button
          .class("pane-take")
          .on("click", TerminalPaneMessage.ClickedTakeOver())
          .children("Watching. Click to type here"),
      model.closed !== null && h.div.class("pane-closed").children(`Ended: ${model.closed}`),
    )
  },
})
