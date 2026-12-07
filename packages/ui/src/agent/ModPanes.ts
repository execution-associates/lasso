// Other Claude Code mods' panes, in an agent's Chat: what the lasso mod mirrors
// to lasso (mod/hooks/panes.ts, the server's mod-panes.ts), drawn read only.
// A pane is a mod's render tree, plain data in Claude Code's element table
// (Box, Text, Markdown, Code, Progress, Link, Button, Input, Select, …); every
// string in it is the mod's data, drawn as text, never markup. Its controls are
// shown but not pressable: only the terminal can press a mod's Button.
import { Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"

interface Pane {
  readonly plugin: string
  readonly requestId: string
  readonly title: string
  readonly tree: unknown
}

interface RenderElement {
  readonly type?: unknown
  readonly props?: Record<string, unknown>
  readonly children?: ReadonlyArray<unknown>
}

const POLL_MS = 2000

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

const text = (value: unknown): string => (typeof value === "string" ? value : "")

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
        props.flexDirection === "row"
          ? "mod-box flex min-w-0 flex-wrap gap-2"
          : "mod-box flex min-w-0 flex-col gap-1",
      )
      if (props.borderStyle) box.classList.add("border", "border-line", "p-2")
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

/** Polls an agent's mirrored panes and keeps its node drawn; hidden while there are none. */
export const ModPanes = Mount.makeStream(
  "ModPanes",
  { args: { address: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.callback<never>(
      Effect.fnUntraced(function* () {
        let address = ""
        let last = ""
        const load = () => {
          if (!address) return
          void fetch(`/api/terminals/${encodeURIComponent(address)}/panes`)
            .then(async (answer) =>
              answer.ok ? ((await answer.json()) as { panes?: ReadonlyArray<Pane> }) : undefined,
            )
            .then((body) => {
              const panes = body?.panes ?? []
              const json = JSON.stringify(panes)
              if (json === last) return
              last = json
              drawPanes(node, panes)
            })
            .catch(() => undefined)
        }
        node.hidden = true
        yield* Effect.acquireRelease(
          Effect.sync(() => setInterval(load, POLL_MS)),
          (timer) => Effect.sync(() => clearInterval(timer)),
        )
        // `changes` starts with the current args, so this is also the first load.
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => {
            address = args.address
            last = ""
            load()
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)
