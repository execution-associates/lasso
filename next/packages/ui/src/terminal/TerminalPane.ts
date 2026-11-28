import { Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import type { TerminalControl, TerminalNotice } from "@lasso/protocol"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal as Xterm } from "@xterm/xterm"
import { Effect, Queue, Schema, Stream } from "effect"

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback

/** What an attach stream reports: it is flowing, it dropped and is being rejoined, or it is over. */
export type StreamReport =
  | { readonly state: "live" }
  | { readonly state: "reconnecting" }
  | { readonly state: "ended"; readonly reason: string }

/** Close reasons that say the stream dropped while the terminal lives on. */
const dropped = new Set(["disconnected", "restarted", "herdr-core is not connected"])

const firstRetryMs = 500
const lastRetryMs = 5000
/** How long a stream must stay open before it counts as joined. */
const settledMs = 1000
/** The most of a watched terminal's height a miniature shows, in pixels. */
const peekHeight = 200

/** Keys lasso keeps for itself, so the terminal never sees them. */
export const isLassoKey = (event: {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly code: string
}): boolean =>
  event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  (event.code === "KeyN" || event.code === "KeyJ" || event.code === "KeyC")

// Puts an xterm.js terminal in the element and joins it to the terminal's
// attach stream. A stream that drops while the terminal lives is rejoined,
// waiting 0.5s at first and up to 5s between tries; the screen stays as it
// was until the new stream opens and replays it.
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
    Stream.callback<StreamReport>(
      Effect.fnUntraced(function* (queue) {
        const view = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const term = new Xterm({
              fontFamily: css("--font-mono", "ui-monospace, monospace"),
              fontSize: 14,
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
            term.attachCustomKeyEventHandler((event) => !isLassoKey(event))

            type Args = { address: string; watching: boolean; cols: number; rows: number }
            let current: Args | undefined
            let socket: WebSocket | undefined
            let watching = true
            let tries = 0
            let retry: ReturnType<typeof setTimeout> | undefined
            let settle: ReturnType<typeof setTimeout> | undefined
            const encoder = new TextEncoder()
            const report = (value: StreamReport) => Queue.offerUnsafe(queue, value)
            const control = (message: TerminalControl) => {
              if (!watching && socket?.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify(message))
              }
            }
            const layout = () => {
              const screen = node.querySelector<HTMLElement>(".xterm")
              if (!watching) {
                if (screen) screen.style.transform = ""
                node.style.height = ""
                fit.fit()
                return
              }
              if (!screen) return
              // Fit the width, show at most `peekHeight` of it, and keep the
              // cursor's row in view: that is where a program is writing.
              screen.style.transform = ""
              const scale = Math.min(1, node.clientWidth / Math.max(screen.scrollWidth, 1))
              const full = screen.scrollHeight * scale
              const height = Math.min(full, peekHeight)
              const cursor = ((term.buffer.active.cursorY + 0.5) * full) / Math.max(term.rows, 1)
              const offset = Math.max(0, Math.min(full - height, cursor - height / 2))
              node.style.height = `${height}px`
              screen.style.transformOrigin = "top left"
              screen.style.transform = `translateY(${-offset}px) scale(${scale})`
            }
            let frame: number | undefined
            const follow = term.onCursorMove(() => {
              if (!watching || frame !== undefined) return
              frame = requestAnimationFrame(() => {
                frame = undefined
                layout()
              })
            })

            const join = () => {
              const args = current
              if (!args) return
              clearTimeout(retry)
              clearTimeout(settle)
              const previous = socket
              socket = undefined
              previous?.close()
              const scheme = location.protocol === "https:" ? "wss" : "ws"
              const query = new URLSearchParams({
                t: args.address,
                cols: String(term.cols),
                rows: String(term.rows),
              })
              if (watching) query.set("observe", "1")
              const next = new WebSocket(`${scheme}://${location.host}/ws/term?${query}`)
              next.binaryType = "arraybuffer"
              let reason: string | undefined
              let joined = false
              const settled = () => {
                if (joined || next !== socket) return
                joined = true
                tries = 0
                clearTimeout(settle)
                report({ state: "live" })
              }
              next.onopen = () => {
                if (next !== socket) return
                // The stream replays the screen, so what the last one drew goes.
                term.reset()
                settle = setTimeout(settled, settledMs)
                if (watching) return
                control({ type: "resize", cols: term.cols, rows: term.rows })
                term.focus()
              }
              next.onmessage = (event) => {
                if (next !== socket) return
                if (typeof event.data === "string") {
                  const notice = JSON.parse(event.data) as TerminalNotice
                  if (notice.type === "closed") reason = notice.reason
                  return
                }
                settled()
                term.write(new Uint8Array(event.data as ArrayBuffer))
              }
              next.onclose = () => {
                if (next !== socket) return
                socket = undefined
                clearTimeout(settle)
                if (reason !== undefined && !dropped.has(reason)) {
                  report({ state: "ended", reason })
                  return
                }
                report({ state: "reconnecting" })
                retry = setTimeout(join, Math.min(lastRetryMs, firstRetryMs * 2 ** tries))
                tries += 1
              }
              socket = next
            }

            const connect = (args: Args) => {
              current = args
              watching = args.watching
              tries = 0
              term.options.disableStdin = watching
              term.options.cursorBlink = !watching
              if (watching && args.cols > 0 && args.rows > 0) term.resize(args.cols, args.rows)
              layout()
              join()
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
                if (frame !== undefined) cancelAnimationFrame(frame)
                follow.dispose()
                typed.dispose()
                binary.dispose()
                resized.dispose()
                clearTimeout(retry)
                clearTimeout(settle)
                current = undefined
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

export const TerminalPaneMessage = UiSchema.TaggedEnum({
  JoinedStream: {},
  LostStream: {},
  EndedStream: { reason: Schema.String },
})

const TerminalPaneProps = Schema.Struct({
  address: Schema.String,
  /** Watch at the program's own size, scaled to fit, and send it nothing. */
  watching: Schema.Boolean,
  cols: Schema.Number,
  rows: Schema.Number,
})

const TerminalPaneModel = Schema.Struct({
  stream: Schema.Literals(["joining", "live", "reconnecting", "ended"]),
  reason: Schema.String,
})

/**
 * One terminal. Key it by address: a new address is a new pane. On stage it
 * takes the terminal over at a readable size, as herdr-core's last active
 * viewer does; a peek only watches.
 */
export const TerminalPane = Html.component({
  name: "TerminalPane",
  props: TerminalPaneProps,
  model: TerminalPaneModel,
  message: TerminalPaneMessage,
}).make({
  init: ($) => $.set({ stream: "joining", reason: "" }),
  update: {
    JoinedStream: ($) => $.evolve({ stream: "live" }),
    LostStream: ($) => $.evolve({ stream: "reconnecting" }),
    EndedStream: ($, { reason }) => $.evolve({ stream: "ended", reason }),
  },
  view: (h, model) =>
    h.div.class(h.props.watching ? "pane pane-watching" : "pane").children(
      h.div.class("pane-term").onMount(
        AttachTerminal({
          address: h.props.address,
          watching: h.props.watching,
          cols: h.props.cols,
          rows: h.props.rows,
        }).pipe(
          Mount.map((report) =>
            report.state === "live"
              ? TerminalPaneMessage.JoinedStream()
              : report.state === "reconnecting"
                ? TerminalPaneMessage.LostStream()
                : TerminalPaneMessage.EndedStream({ reason: report.reason }),
          ),
        ),
      ),
      model.stream === "reconnecting" &&
        h.div.class("pane-note").attr("role", "status").children("Reconnecting…"),
      model.stream === "ended" &&
        h.div.class("pane-note").attr("role", "status").children(`Ended: ${model.reason}`),
    ),
})
