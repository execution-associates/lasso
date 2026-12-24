// Other Claude Code mods' panes, in an agent's Chat: what the throne mod mirrors
// to throne (mod/hooks/panes.ts, the server's mod-panes.ts), drawn read only.
// A pane is a mod's render tree, plain data in Claude Code's element table
// (Box, Text, Markdown, Code, Progress, Link, Button, Input, Select, …); every
// string in it is the mod's data, drawn as text, never markup. Its controls are
// shown but not pressable: only the terminal can press a mod's Button.
// What a mod draws at the prompt (a companion, a meter) stands above the Chat's
// composer the same way (`PromptSlots`), without a card.
import { Mount } from "@effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import type { SessionCommand } from "../model.ts"

interface Pane {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
  readonly slot?: "pane" | "prompt"
  readonly tree: unknown
}

interface RenderElement {
  readonly type?: unknown
  readonly props?: Record<string, unknown>
  readonly children?: ReadonlyArray<unknown>
}

interface Frame {
  readonly plugin: string
  readonly requestId: string
  readonly key: string
  readonly png: string
}

const PNG = /^iVBORw0KGgo[\w+/]+=*$/
const drawingOf = (one: { readonly plugin: string; readonly requestId: string }) =>
  `${one.plugin} ${one.requestId}`

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

const text = (value: unknown): string => (typeof value === "string" ? value : "")

/** A cell of the terminal, in px: what a picture's columns and rows are counted in. */
const CELL = { width: 8, height: 17 }
const MAX_CELLS = 60

const flexAlign: Record<string, string> = {
  "flex-start": "items-start",
  center: "items-center",
  "flex-end": "items-end",
}
const flexJustify: Record<string, string> = {
  center: "justify-center",
  "flex-end": "justify-end",
  "space-between": "justify-between",
}

/** A picture's own PNG bytes, the one source a browser can draw: never a URL or a file's name. */
function drawPicture(props: Record<string, unknown>): HTMLImageElement | undefined {
  const png = (props.source as { png?: unknown } | undefined)?.png
  if (typeof png !== "string" || !PNG.test(png)) return undefined
  const image = el("img", "mod-image flex-none object-contain")
  image.src = `data:image/png;base64,${png}`
  image.alt = text(props.alt)
  image.draggable = false
  // Drawn with its bytes at once, so a redraw between frames never blinks.
  image.decoding = "sync"
  if (typeof props.key === "string") image.dataset.key = props.key
  const cells = (value: unknown) =>
    typeof value === "number" && value > 0 ? Math.min(value, MAX_CELLS) : undefined
  const columns = cells(props.columns)
  const rows = cells(props.rows)
  if (columns) image.style.width = `${columns * CELL.width}px`
  if (rows) image.style.height = `${rows * CELL.height}px`
  return image
}

/** One node of a mod's tree as DOM; unknown elements draw their children. */
export function drawNode(node: unknown): Node {
  if (typeof node === "string") return document.createTextNode(node)
  if (typeof node === "number") return document.createTextNode(String(node))
  if (!node || typeof node !== "object") return document.createTextNode("")
  const element = node as RenderElement
  const props = element.props ?? {}
  const kids = () => (element.children ?? []).map(drawNode)
  switch (element.type) {
    case "Box": {
      const box = el(
        "div",
        // A row unless it says otherwise, as Claude Code lays a Box out.
        text(props.flexDirection).startsWith("column")
          ? "mod-box flex min-w-0 flex-col gap-1"
          : "mod-box flex min-w-0 flex-wrap gap-2",
      )
      if (props.borderStyle) box.classList.add("border", "border-line", "p-2")
      for (const name of [
        flexAlign[text(props.alignItems)],
        flexJustify[text(props.justifyContent)],
      ])
        if (name) box.classList.add(name)
      // Floating above the prompt (a speech bubble): over the chat, taking no room.
      if (props.position === "absolute" && props.anchor === "above")
        box.classList.add(
          ..."absolute right-0 bottom-full z-10 w-max max-w-full rounded-surface bg-surface-deep shadow-float".split(
            " ",
          ),
        )
      box.append(...kids())
      return box
    }
    case "Text": {
      const span = el("span", "mod-text min-w-0 whitespace-pre-wrap break-words")
      if (props.bold) span.classList.add("font-bold")
      if (props.dimColor) span.classList.add("text-muted")
      if (props.italic) span.classList.add("italic")
      span.append(...kids())
      return span
    }
    case "Markdown": {
      const block = el("div", "mod-markdown min-w-0 whitespace-pre-wrap break-words")
      block.textContent = text(props.text)
      return block
    }
    case "Code": {
      const pre = el(
        "pre",
        "mod-code overflow-x-auto rounded-control bg-fill p-2 font-mono text-12",
      )
      pre.textContent = text(props.source)
      return pre
    }
    case "Progress": {
      const row = el("div", "mod-progress flex items-center gap-2")
      const label = el("span", "text-13")
      label.textContent = text(props.label)
      const bar = el("progress", "h-2 w-24")
      const value = typeof props.value === "number" ? props.value : undefined
      if (value !== undefined) {
        bar.max = typeof props.max === "number" ? props.max : 1
        bar.value = value
      }
      row.append(label, bar)
      return row
    }
    case "Link": {
      const href = text(props.url ?? props.href)
      const children = kids()
      if (!/^https?:\/\//.test(href)) {
        const span = el("span")
        span.append(...(children.length > 0 ? children : [document.createTextNode(href)]))
        return span
      }
      const a = el("a", "mod-link underline")
      a.href = href
      a.target = "_blank"
      a.rel = "noopener noreferrer"
      a.append(...(children.length > 0 ? children : [document.createTextNode(href)]))
      return a
    }
    case "Button": {
      const button = el(
        "button",
        "mod-button rounded-control border border-faint px-2 py-1 text-13 text-muted",
      )
      button.type = "button"
      button.disabled = true
      button.title = "Press it in the terminal"
      const children = kids()
      button.append(
        ...(children.length > 0 ? children : [document.createTextNode(text(props.label))]),
      )
      return button
    }
    case "Input": {
      const input = el(
        "input",
        "mod-input rounded-input border border-faint bg-fill px-2 py-1 text-13",
      )
      input.disabled = true
      input.value = text(props.value)
      input.placeholder = text(props.placeholder)
      return input
    }
    case "Select": {
      const span = el("span", "mod-select rounded-input border border-faint px-2 py-1 text-13")
      const options = Array.isArray(props.options)
        ? (props.options as ReadonlyArray<{ value?: unknown; label?: unknown }>)
        : []
      const picked = options.find((one) => one.value === props.value)
      span.textContent = text(picked?.label) || text(props.value) || "—"
      return span
    }
    case "Image":
    case "Svg":
    case "Raster": {
      const picture = element.type === "Image" ? drawPicture(props) : undefined
      if (picture) return picture
      const span = el("span", "mod-image text-muted italic")
      span.textContent = text(props.alt) || "(a picture, shown in the terminal)"
      return span
    }
    case "Client": {
      const span = el("span", "mod-client text-muted italic")
      span.textContent = "(drawn by the mod in the terminal)"
      return span
    }
    default: {
      const span = el("span", "min-w-0")
      span.append(...kids())
      return span
    }
  }
}

/** The panes as cards, each folded open under its title and plugin. */
export function drawPanes(node: HTMLElement, panes: ReadonlyArray<Pane>): void {
  node.replaceChildren()
  node.hidden = panes.length === 0
  for (const pane of panes) {
    const card = el("details", "mod-pane min-w-0 border-b border-line")
    card.open = true
    card.dataset.drawing = drawingOf(pane)
    const head = el("summary", "flex cursor-pointer items-baseline gap-2 px-4 py-2 text-13")
    const title = el("span", "font-medium text-strong")
    title.textContent = pane.title
    const by = el("span", "text-12 text-muted")
    by.textContent = pane.plugin
    head.append(title, by)
    const body = el("div", "mod-pane-body max-h-80 min-w-0 overflow-auto px-4 pb-3 text-13")
    body.append(drawNode(pane.tree))
    card.append(head, body)
    node.append(card)
  }
}

/** What mods drew at the prompt, side by side at its right end, as in the terminal. */
export function drawPrompt(node: HTMLElement, panes: ReadonlyArray<Pane>): void {
  node.replaceChildren(
    ...panes
      .toSorted((a, b) => a.plugin.localeCompare(b.plugin))
      .map((pane) => {
        const slot = el("div", "mod-prompt min-w-0 text-13")
        slot.dataset.drawing = drawingOf(pane)
        slot.append(drawNode(pane.tree))
        return slot
      }),
  )
  node.hidden = panes.length === 0
}

/** An animation's next picture, in the image it was drawn as; one not on screen is let go. */
export function swapPicture(node: HTMLElement, frame: Frame): void {
  const drawing = [...node.querySelectorAll<HTMLElement>("[data-drawing]")].find(
    (one) => one.dataset.drawing === drawingOf(frame),
  )
  const image = [...(drawing?.querySelectorAll<HTMLImageElement>("img[data-key]") ?? [])].find(
    (one) => one.dataset.key === frame.key,
  )
  if (image && PNG.test(frame.png)) image.src = `data:image/png;base64,${frame.png}`
}

type News =
  | { readonly type: "panes"; readonly panes: ReadonlyArray<Pane> }
  | ({ readonly type: "frame" } & Frame)
  | { readonly type: "commands"; readonly commands: ReadonlyArray<SessionCommand> }

interface Feed {
  readonly listeners: Set<(news: News) => void>
  panes?: News
  commands?: News
  close: () => void
}

const RETRY_MS = 2000
const feeds = new Map<string, Feed>()

/** Follows what mods draw in a terminal's session: one socket, however many places show it. */
function follow(address: string, listener: (news: News) => void): () => void {
  let feed = feeds.get(address)
  if (!feed) {
    const listeners = new Set<(news: News) => void>()
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let closed = false
    const made: Feed = {
      listeners,
      close: () => {
        closed = true
        clearTimeout(retry)
        socket?.close()
      },
    }
    const connect = () => {
      const scheme = location.protocol === "https:" ? "wss" : "ws"
      socket = new WebSocket(
        `${scheme}://${location.host}/ws/mods?t=${encodeURIComponent(address)}`,
      )
      socket.onmessage = ({ data }) => {
        const news = JSON.parse(String(data)) as News
        if (news.type === "panes") made.panes = news
        if (news.type === "commands") made.commands = news
        for (const one of listeners) one(news)
      }
      socket.onclose = () => {
        if (!closed) retry = setTimeout(connect, RETRY_MS)
      }
    }
    connect()
    feeds.set(address, made)
    feed = made
  }
  const held = feed
  held.listeners.add(listener)
  if (held.panes) listener(held.panes)
  if (held.commands) listener(held.commands)
  return () => {
    held.listeners.delete(listener)
    if (held.listeners.size > 0) return
    held.close()
    if (feeds.get(address) === held) feeds.delete(address)
  }
}

/** Keeps a node drawn with what mods draw in one place; hidden while there is none. Emits the session's commands. */
const followed =
  (slot: "pane" | "prompt", draw: (node: HTMLElement, panes: ReadonlyArray<Pane>) => void) =>
  (
    node: HTMLElement,
    _args: { readonly address: string },
    changes: Stream.Stream<{ readonly address: string }>,
  ) =>
    Stream.callback<ReadonlyArray<SessionCommand>>(
      Effect.fnUntraced(function* (commands) {
        node.hidden = true
        const still = window.matchMedia("(prefers-reduced-motion: reduce)")
        let leave: () => void = () => undefined
        yield* Effect.addFinalizer(() => Effect.sync(() => leave()))
        // `changes` starts with the current args, so this is also the first follow.
        yield* Stream.runForEach(changes, ({ address }) =>
          Effect.sync(() => {
            leave()
            let last = "[]"
            draw(node, [])
            if (!address) {
              leave = () => undefined
              return
            }
            leave = follow(address, (news) => {
              if (news.type === "commands") Queue.offerUnsafe(commands, news.commands)
              else if (news.type === "frame") {
                if (!still.matches) swapPicture(node, news)
              } else {
                const panes = news.panes.filter((pane) => (pane.slot ?? "pane") === slot)
                const json = JSON.stringify(panes)
                if (json === last) return
                last = json
                draw(node, panes)
              }
            })
          }),
        ).pipe(Effect.forkScoped)
      }),
    )

export const ModPanes = Mount.makeStream(
  "ModPanes",
  { args: { address: Schema.String } },
  (node: HTMLElement, args, changes) =>
    followed("pane", drawPanes)(node, args, changes).pipe(Stream.drain),
)

export const PromptSlots = Mount.makeStream(
  "PromptSlots",
  { args: { address: Schema.String } },
  followed("prompt", drawPrompt),
)
