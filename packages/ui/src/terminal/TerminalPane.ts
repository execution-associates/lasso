import { Mount, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import type { TerminalControl, TerminalNotice } from "@throne/protocol"
import { FitAddon } from "@xterm/addon-fit"
import { ImageAddon } from "@xterm/addon-image"
import { Effect, Queue, Schema, Stream } from "effect"
import { arrowsToColumn, arrowsToRow } from "./clickArrows.ts"
import {
  holdClipboard,
  machineOfAddress,
  osc52Text,
  pastedFile,
  uploadPaste,
  writeClipboard,
} from "./clipboard.ts"
import { createTerminal } from "./createTerminal.ts"
import { installKittyPlaceholders } from "./kittyPlaceholders.ts"
import { installKittyPlacementTracking } from "./kittyPlacements.ts"
import { pixelsAfter, toToldPixels } from "./mousePixels.ts"
import { openLink } from "./links.ts"

/**
 * How a terminal is painted: the theme's colours and type, as JSON so a
 * change is one comparison. `xtermTheme` in domain/themes.ts makes it.
 */
export interface Painting {
  readonly font: string
  /** The person's terminal text (domain/text.ts), resolved; absent in an old painting. */
  readonly size?: number
  readonly weight?: number
  readonly boldWeight?: number
  readonly lineHeight?: number
  readonly letterSpacing?: number
  readonly background: string
  readonly foreground: string
  readonly cursor: string
  readonly selection: string
  /** The theme's cursor shape, bold-as-bright and contrast floor; absent, xterm's and throne's. */
  readonly cursorStyle?: "block" | "bar" | "underline"
  readonly boldIsBright?: boolean
  readonly minimumContrast?: number
  readonly ansi: Readonly<Record<string, string>>
}

const fallbackPainting: Painting = {
  font: '"JetBrainsMono Nerd Font", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  background: "#15101d",
  foreground: "#ede4eb",
  cursor: "#febe75",
  selection: "#febe7555",
  ansi: {},
}

const paintingOf = (json: string | undefined): Painting => {
  try {
    return json ? (JSON.parse(json) as Painting) : fallbackPainting
  } catch {
    return fallbackPainting
  }
}

/**
 * The least contrast the terminal lets text have with the cell behind it: a
 * colour a program pairs badly (a theme's white as text on a light ground,
 * default text on a dark band) is moved until it reads.
 */
const minimumContrast = 4.5

// The background is see-through, so the page's own ground (and its backdrop)
// shows behind the text. It keeps the theme's colour under the zero alpha:
// the contrast rule above measures text against these channels.
export const xtermColours = (painting: Painting) => ({
  background: /^#[0-9a-f]{6}$/i.test(painting.background)
    ? `${painting.background}00`
    : "#00000000",
  foreground: painting.foreground,
  cursor: painting.cursor,
  cursorAccent: painting.background,
  selectionBackground: painting.selection,
  ...painting.ansi,
})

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

/**
 * Keys the terminal never sees: throne's own (⌥C), and every ⌘ key,
 * which is the browser's (⌘V pastes, ⌘C copies) or throne's (⌘O, ⌘I, ⌘D).
 * With the kitty keyboard on, xterm would otherwise send a ⌘ key to the
 * program and cancel it, so neither the paste nor the shortcut happened.
 */
export const isThroneKey = (event: {
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly code: string
}): boolean => event.metaKey || (event.altKey && !event.ctrlKey && event.code === "KeyC")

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
      painting: Schema.optional(Schema.String),
      program: Schema.optional(Schema.NullOr(Schema.String)),
    },
  },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<StreamReport>(
      Effect.fnUntraced(function* (queue) {
        const view = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const first = paintingOf(undefined)
            const term = createTerminal({
              fontFamily: first.font,
              // Terminals keep 14px text, whatever the chrome's scale, until the
              // person sets theirs (Settings › Appearance › Terminal text, applied in paint).
              fontSize: 14,
              fontWeight: 400,
              fontWeightBold: 700,
              lineHeight: 1,
              cursorBlink: true,
              scrollback: 5000,
              // A program that asks for the kitty keyboard (Claude Code does;
              // herdr-core hands its request to every viewer) gets keys it can
              // tell apart: Ctrl+Enter ("send now" for a queued message) and
              // Shift+Enter arrive as themselves, not as a plain Enter.
              vtExtensions: { kittyKeyboard: true },
              allowTransparency: true,
              // A clicked hyperlink opens straight away: xterm's own handler
              // asks with confirm() first, which a browser can be told to
              // stop showing, and then no link opens at all.
              linkHandler: { activate: (_event, uri) => openLink(uri) },
              minimumContrastRatio: first.minimumContrast ?? minimumContrast,
              cursorStyle: first.cursorStyle ?? "block",
              drawBoldTextInBrightColors: first.boldIsBright ?? false,
              theme: xtermColours(first),
            })
            const fit = new FitAddon()
            term.loadAddon(fit)
            term.open(node)
            // Pictures a program draws with the kitty graphics protocol (omp's
            // images), as today's throne has them. The addon reads the renderer's
            // cell size, so it goes in after open(), and before the first byte
            // so it answers a program's kitty support query. It paints on its
            // own canvas over the DOM renderer's rows, so the see-through
            // background stays. herdr-core passes a program's graphics through
            // live but leaves them out of an attach's first paint.
            const images = new ImageAddon({ kittySupport: true })
            term.loadAddon(images)
            // One image drawn as many placements (a row each) needs an identity
            // per placement that the addon does not keep (kittyPlacements.ts).
            if (!installKittyPlacementTracking(images, term)) {
              console.warn("kitty placement tracking is off: the image addon has changed shape")
            }
            // Pictures drawn with kitty's Unicode placeholders (Claude Code's
            // inline images), which the addon does not draw (kittyPlaceholders.ts).
            if (!installKittyPlaceholders(images, term)) {
              console.warn("kitty placeholders are off: the image addon has changed shape")
            }
            term.attachCustomKeyEventHandler((event) => !isThroneKey(event))
            // Selecting copies, as today's throne has it. A program that takes
            // the mouse (Claude Code fullscreen) selects for itself and sends
            // the text as OSC 52; otherwise the selection is xterm's own.
            // Safari takes a clipboard write only inside the mouse's own
            // event, so xterm's selection is copied as the button comes up,
            // and a drag over a program that takes the mouse opens a write
            // there for the OSC 52 that follows (`holdClipboard`).
            let held: ((text: string) => void) | null = null
            const osc = term.parser.registerOscHandler(52, (data) => {
              const text = osc52Text(data)
              if (text === null) return true
              const fill = held
              held = null
              if (fill) fill(text)
              else writeClipboard(text)
              return true
            })
            // What the mouse does not select (select all, a program's reset).
            let copying: ReturnType<typeof setTimeout> | undefined
            const selected = term.onSelectionChange(() => {
              clearTimeout(copying)
              copying = setTimeout(() => {
                const text = term.getSelection()
                if (text !== "") writeClipboard(text)
              }, 120)
            })
            let pressed: { readonly x: number; readonly y: number } | undefined
            const onMouseUp = (event: MouseEvent) => {
              const from = pressed
              pressed = undefined
              if (!from) return
              const selecting =
                event.detail > 1 || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 4
              const text = term.getSelection()
              // A click whose pointer slips over the middle of a cell selects its
              // character; in omp's prompt it is still a click.
              if (text.length === 1 && !selecting && current?.program === "omp") {
                term.clearSelection()
              } else if (text !== "") {
                writeClipboard(text)
                return
              }
              // A plain click copies nothing, so it opens no write.
              if (selecting && term.modes.mouseTrackingMode !== "none") held = holdClipboard(2000)
              if (!selecting) moveCursor(event)
            }
            // omp's prompt takes no clicks of its own (clickArrows.ts). Alt-click is xterm's.
            const moveCursor = (event: MouseEvent) => {
              if (watching || current?.program !== "omp") return
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
              const size = term.dimensions?.css.cell
              const box = node.querySelector(".xterm-screen")?.getBoundingClientRect()
              if (!size || !box) return
              const column = Math.floor((event.clientX - box.left) / size.width)
              const row = Math.floor((event.clientY - box.top) / size.height)
              const keys = arrowsToRow(term, row)
              if (keys === null) return
              if (keys !== "") moving = { column, row, until: performance.now() + 3000 }
              else sendKeys(arrowsToColumn(term, column))
              sendKeys(keys)
            }
            const sendKeys = (keys: string) => {
              const to = moving
              if (keys !== "") term.input(keys)
              // `typed` takes these for the person's own, which end a move.
              moving = to
            }
            // A click on another row: its column follows once omp has drawn the
            // cursor there. A key typed or a press meanwhile ends it.
            let moving: { column: number; row: number; until: number } | undefined
            let arrived: ReturnType<typeof setTimeout> | undefined
            const drawn = term.onWriteParsed(() => {
              if (!moving || arrived !== undefined) return
              // A frame can come in pieces, with the cursor passing through.
              arrived = setTimeout(() => {
                arrived = undefined
                const to = moving
                if (!to) return
                const there = arrowsToRow(term, to.row) === ""
                const late = performance.now() > to.until
                if (there || late) moving = undefined
                if (there && !late) sendKeys(arrowsToColumn(term, to.column))
              }, 30)
            })
            const onMouseDown = (event: MouseEvent) => {
              moving = undefined
              if (event.button !== 0) return
              pressed = { x: event.clientX, y: event.clientY }
              document.addEventListener("mouseup", onMouseUp, { capture: true, once: true })
            }
            node.addEventListener("mousedown", onMouseDown, true)
            // A file pasted or dropped goes to the terminal's machine; its path
            // is pasted where the cursor is. Pasted text stays xterm's.
            const sendFiles = (files: ReadonlyArray<File>) => {
              const address = current?.address
              if (watching || !address || files.length === 0) return
              void Promise.all(
                files.map((file) => uploadPaste(file, machineOfAddress(address)).catch(() => null)),
              ).then((paths) => {
                const landed = paths.filter((one): one is string => one !== null)
                if (landed.length > 0 && current?.address === address) {
                  term.paste(`${landed.join(" ")} `)
                }
              })
            }
            const onPaste = (event: ClipboardEvent) => {
              const file = pastedFile(event.clipboardData)
              if (!file) return
              event.preventDefault()
              event.stopPropagation()
              sendFiles([file])
            }
            const onDragOver = (event: DragEvent) => {
              if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
            }
            const onDrop = (event: DragEvent) => {
              const files = Array.from(event.dataTransfer?.files ?? [])
              if (files.length === 0) return
              event.preventDefault()
              event.stopPropagation()
              sendFiles(files)
            }
            node.addEventListener("paste", onPaste, true)
            node.addEventListener("dragover", onDragOver)
            node.addEventListener("drop", onDrop)

            type Args = {
              address: string
              watching: boolean
              cols: number
              rows: number
              painting?: string | undefined
              program?: string | null | undefined
            }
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
                // A reconnect or a remount comes at any time, so it takes the keys
                // only when nothing else is holding them.
                if (!typingElsewhere(node)) term.focus()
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

            let painted: string | undefined = ""
            const paint = (json: string | undefined) => {
              if (json === painted) return
              painted = json
              const painting = paintingOf(json)
              term.options.theme = xtermColours(painting)
              term.options.cursorStyle = painting.cursorStyle ?? "block"
              term.options.drawBoldTextInBrightColors = painting.boldIsBright ?? false
              term.options.minimumContrastRatio = painting.minimumContrast ?? minimumContrast
              // Text as the person tuned it; any change of the cell's size refits.
              const text = {
                fontFamily: painting.font,
                fontSize: painting.size ?? 14,
                fontWeight: painting.weight ?? 400,
                fontWeightBold: painting.boldWeight ?? 700,
                lineHeight: painting.lineHeight ?? 1,
                letterSpacing: painting.letterSpacing ?? 0,
              } as const
              let resized = false
              for (const [key, value] of Object.entries(text) as Array<
                [keyof typeof text, string | number]
              >) {
                if (term.options[key] !== value) {
                  ;(term.options as Record<string, unknown>)[key] = value
                  resized = true
                }
              }
              if (resized) layout()
              fetchFace(text)
            }
            // A canvas never asks for a web font, so xterm measured and drew with the
            // fallback while the face stayed unloaded. Ask for the exact face and
            // weights, then have xterm measure and draw its glyphs again.
            let asked = ""
            const fetchFace = (text: {
              readonly fontFamily: string
              readonly fontSize: number
              readonly fontWeight: number
              readonly fontWeightBold: number
            }) => {
              const key = `${text.fontFamily}|${text.fontWeight}|${text.fontWeightBold}`
              if (key === asked || !document.fonts) return
              asked = key
              void Promise.all([
                document.fonts.load(`${text.fontWeight} ${text.fontSize}px ${text.fontFamily}`),
                document.fonts.load(`${text.fontWeightBold} ${text.fontSize}px ${text.fontFamily}`),
              ])
                .then(() => {
                  if (asked !== key) return
                  // Same value again does nothing in xterm, so step off it and back.
                  term.options.fontFamily = `${text.fontFamily}, monospace`
                  term.options.fontFamily = text.fontFamily
                  ;(term as { clearTextureAtlas?: () => void }).clearTextureAtlas?.()
                  layout()
                })
                .catch(() => undefined)
            }
            fetchFace({
              fontFamily: first.font,
              fontSize: 14,
              fontWeight: 400,
              fontWeightBold: 700,
            })
            // A web font that arrives after the terminal opened changes the cell size.
            void document.fonts?.ready.then(() => layout())

            const connect = (args: Args) => {
              paint(args.painting)
              const same =
                current !== undefined &&
                current.address === args.address &&
                current.watching === args.watching &&
                current.cols === args.cols &&
                current.rows === args.rows
              current = args
              if (same) return
              watching = args.watching
              tries = 0
              term.options.disableStdin = watching
              term.options.cursorBlink = !watching
              if (watching && args.cols > 0 && args.rows > 0) term.resize(args.cols, args.rows)
              layout()
              join()
            }

            // Whether the program asked for mouse reports in pixels. Returning
            // false leaves the mode itself to xterm.
            let inPixels = false
            const pixelModes = ["h", "l"].map((final) =>
              term.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
                inPixels = pixelsAfter(inPixels, params, final === "h")
                return false
              }),
            )
            const reset = term.parser.registerEscHandler({ final: "c" }, () => {
              inPixels = false
              return false
            })
            const typed = term.onData((data) => {
              moving = undefined
              if (!watching && socket?.readyState === WebSocket.OPEN) {
                const cell = term.dimensions?.css.cell
                socket.send(encoder.encode(inPixels && cell ? toToldPixels(data, cell) : data))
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
                osc.dispose()
                selected.dispose()
                drawn.dispose()
                clearTimeout(arrived)
                reset.dispose()
                for (const mode of pixelModes) mode.dispose()
                clearTimeout(copying)
                node.removeEventListener("mousedown", onMouseDown, true)
                document.removeEventListener("mouseup", onMouseUp, true)
                node.removeEventListener("paste", onPaste, true)
                node.removeEventListener("dragover", onDragOver)
                node.removeEventListener("drop", onDrop)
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

/** Whether a dialog (the new-agent form, the Inbox, a confirm) is open over the page. */
const modalOpen = (): boolean => document.querySelector(".modal-popup") !== null

/**
 * Whether the keys belong somewhere other than this terminal: a dialog is
 * open, or a field outside it (a chat's compose, a rename) has focus. A link
 * or button that has focus does not count: opening an agent from the sidebar
 * still hands its terminal the keys.
 */
const typingElsewhere = (node: HTMLElement): boolean => {
  if (modalOpen()) return true
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || node.contains(active)) return false
  return active.matches("input, textarea, select") || active.isContentEditable
}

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
  /** The theme's colours and font as JSON (`xtermTheme`); the default palette without it. */
  painting: Schema.optional(Schema.String),
  /** The foreground program's name: a click moves omp's cursor. */
  program: Schema.optional(Schema.NullOr(Schema.String)),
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
    h.div
      .class(
        "xterm-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        h.props.watching ? "xterm-pane-watching pointer-events-none" : "pt-2 pr-1 pl-4",
      )
      .children(
        h.div.class("xterm-host min-h-0 min-w-0 flex-1 overflow-hidden").onMount(
          AttachTerminal({
            address: h.props.address,
            watching: h.props.watching,
            cols: h.props.cols,
            rows: h.props.rows,
            painting: h.props.painting,
            program: h.props.program,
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
          h.div
            .class(
              "xterm-note absolute right-4 bottom-3 rounded-control border border-line bg-surface-deep px-2 py-1 text-12 text-muted",
            )
            .attr("role", "status")
            .children("Reconnecting…"),
        model.stream === "ended" &&
          h.div
            .class(
              "xterm-note absolute right-4 bottom-3 rounded-control border border-line bg-surface-deep px-2 py-1 text-12 text-muted",
            )
            .attr("role", "status")
            .children(`Ended: ${model.reason}`),
      ),
})
