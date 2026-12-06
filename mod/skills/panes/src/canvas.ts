// The canvas: draws whatever an agent describes in <pane>/spec.json, and redraws when the file
// changes. A form appends the person's answers to <pane>/answers.jsonl, where the agent that wrote
// the spec reads them back.
import { appendFileSync, readFileSync } from "node:fs"
import {
  CheckboxGroup,
  createChart,
  createMarkdown,
  drawBox,
  drawLines,
  drawMeter,
  drawShader,
  drawSparkline,
  type Frame,
  Input,
  Listbox,
  type Rect,
  Table,
  text,
} from "../vendor/tui/dist/index.js"
import { files, paneName } from "./paths.ts"
import { compile, prepare, presets } from "./shaders.ts"

type Hex = `#${string}`
// oxlint-disable-next-line no-explicit-any -- a widget is whatever JSON the agent wrote
export type Widget = Record<string, any> & { type: string }
export interface Spec {
  title?: string
  widgets?: Widget[]
}
export interface Answer {
  form: string
  values: Record<string, unknown>
  at: string
}

const PALETTE: Hex[] = ["#5fafff", "#ff87d7", "#5fd75f", "#ffaf00", "#af87ff", "#ff5f5f"]
const TONE: Record<string, Hex> = {
  ok: "#5fd75f",
  warn: "#ffaf00",
  error: "#ff5f5f",
  info: "#5fafff",
  muted: "#808080",
}
const FOCUS = { fg: "#5fafff" as Hex, bold: true }
const SPIN = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"
/** The column a progress bar, a sparkline and their labels share. */
const LABEL = 16

const color = (value: unknown, fallback: Hex): Hex =>
  typeof value === "string"
    ? (TONE[value] ?? (value.startsWith("#") ? (value as Hex) : fallback))
    : fallback

const optionsOf = (field: Widget) =>
  ((field.options ?? []) as unknown[]).map((one) =>
    typeof one === "object" && one !== null
      ? {
          value: String((one as Widget).value),
          label: String((one as Widget).label ?? (one as Widget).value),
        }
      : { value: String(one), label: String(one) },
  )

const keyOf = (widget: Widget, index: number) => String(widget.id ?? `${widget.type}-${index}`)

/** The rows a form takes laid out loosely: a blank row between fields, a text box under its label. */
export function formHeight(widget: Widget) {
  let rows = 2
  for (const field of widget.fields ?? []) {
    rows += (field.type === "text" ? 2 : 1 + optionsOf(field).length) + 1
  }
  return rows + 1
}

/** The rows a compact form takes: no blank rows, a text box beside its label. */
export function formMin(widget: Widget) {
  let rows = 2
  for (const field of widget.fields ?? []) {
    rows += field.type === "text" ? 1 : 1 + optionsOf(field).length
  }
  return rows
}

export interface CanvasOptions {
  /** The pane's folder. */
  dir: string
  /** The clock answers are stamped with; tests pass a fixed one. */
  now?: () => Date
}

/**
 * A canvas for one pane: tui app options (`view`) and `load`, which rereads the spec. The caller
 * runs it (`runApp`, or `createTestApp` in tests) and calls `load` when spec.json changes.
 */
export function createCanvas({ dir, now = () => new Date() }: CanvasOptions) {
  const name = paneName(dir)
  const paths = files(dir)
  let spec: Spec = {
    title: name,
    widgets: [{ type: "text", text: `waiting for ${paths.spec}`, tone: "muted" }],
  }
  let problem = ""

  // Per-widget state that outlives a frame: charts keep their layout, bars ease toward their
  // value, forms keep what the person has entered.
  const charts = new Map<string, ReturnType<typeof createChart>>()
  const eased = new Map<string, number>()
  const forms = new Map<string, { values: Record<string, unknown>; sent: string }>()
  const shaders = new Map<string, { expr: string; shade: ReturnType<typeof compile> } | Error>()
  let markdown: ReturnType<typeof createMarkdown> | undefined

  /** Rereads spec.json. A bad or half-written file keeps the last good spec and shows why. */
  function load() {
    let raw: string
    try {
      raw = readFileSync(paths.spec, "utf8")
    } catch {
      return false
    }
    try {
      const parsed = JSON.parse(raw) as Spec
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("the spec is a JSON object: {title, widgets}")
      }
      spec = parsed
      problem = ""
      return true
    } catch (error) {
      problem = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error)
      return false
    }
  }

  /** The rows a widget wants at this width. */
  function heightOf(widget: Widget, columns: number): number {
    switch (widget.type) {
      case "stats":
        return 4
      case "chart":
        return (widget.height ?? 8) + 1
      case "table":
        return Math.min(widget.maxRows ?? 12, (widget.rows?.length ?? 0) + 3)
      case "log":
        return (widget.height ?? 6) + 1
      case "shader":
        // Without a height a shader takes the rest of the pane.
        return widget.height ? widget.height + 1 : 9999
      case "markdown":
        return markdown ? markdown.lines(String(widget.text ?? ""), columns).length : 1
      case "form":
        return formHeight(widget)
      default:
        return 1
    }
  }

  function view(frame: Frame) {
    markdown ??= createMarkdown(frame.styles, frame.theme)
    const { columns, rows } = frame.rect
    const inner: Rect = drawBox(frame.cells, frame.rect, {
      title: ` ${spec.title ?? name} `,
      style: frame.styles.style({ fg: "#6b6b6b" }),
    })
    const x = inner.x + 1
    const width = inner.columns - 2
    const bottom = inner.y + inner.rows

    // tui shows agents only what is drawn, so in a short pane the widgets above a form go, first
    // to last, until the form fits, rather than the form being cut off.
    let widgets = (spec.widgets ?? []).map((widget, index) => ({ widget, index }))
    const hasForm = widgets.some(({ widget }) => widget.type === "form")
    const total = () =>
      widgets.reduce(
        (sum, { widget }) =>
          sum + (widget.type === "form" ? formMin(widget) : heightOf(widget, width)) + 1,
        0,
      )
    if (hasForm) {
      while (total() > inner.rows && widgets.length > 1 && widgets[0]?.widget.type !== "form") {
        widgets = widgets.slice(1)
      }
    }

    let y = inner.y
    for (const { widget, index } of widgets) {
      const room = bottom - y
      if (room <= 0) {
        break
      }
      const rect: Rect = { x, y, columns: width, rows: Math.min(heightOf(widget, width), room) }
      drawWidget(frame, widget, keyOf(widget, index), rect)
      y += rect.rows + (widget.type === "rule" ? 0 : 1)
    }

    if (problem) {
      text(frame, 1, rows - 1, ` spec error: ${problem} `.slice(0, columns - 2), { fg: "#ff5f5f" })
    }
  }

  function drawWidget(frame: Frame, widget: Widget, key: string, rect: Rect) {
    const muted = frame.theme.muted
    const accent = color(widget.color, PALETTE[0] ?? "#5fafff")
    switch (widget.type) {
      case "heading":
        text(frame, rect.x, rect.y, String(widget.text ?? ""), { fg: accent, bold: true })
        return
      case "text":
        text(
          frame,
          rect.x,
          rect.y,
          String(widget.text ?? ""),
          widget.tone ? { fg: color(widget.tone, "#ffffff") } : {},
        )
        return
      case "rule":
        text(frame, rect.x, rect.y, "─".repeat(rect.columns), muted)
        return
      case "progress":
        drawProgress(frame, widget, key, rect, accent)
        return
      case "sparkline": {
        const values: number[] = widget.values ?? []
        const last = values.at(-1)
        const tail = last === undefined ? "" : `${last}${widget.unit ?? ""}`
        text(frame, rect.x, rect.y, String(widget.label ?? "").slice(0, LABEL - 1), {})
        const w = Math.max(1, rect.columns - LABEL - tail.length - 1)
        drawSparkline(
          frame,
          { x: rect.x + LABEL, y: rect.y, columns: w, rows: 1 },
          values.slice(-w),
          {
            style: { fg: accent },
            min: widget.min,
            max: widget.max,
          },
        )
        text(frame, rect.x + LABEL + w + 1, rect.y, tail, { fg: accent, bold: true })
        return
      }
      case "stats": {
        const items: Widget[] = widget.items ?? []
        const each = Math.floor((rect.columns - (items.length - 1)) / Math.max(1, items.length))
        items.forEach((item, at) => {
          const box: Rect = {
            x: rect.x + at * (each + 1),
            y: rect.y,
            columns: each,
            rows: rect.rows,
          }
          const inside = drawBox(frame.cells, box, {
            title: ` ${item.label ?? ""} `,
            style: frame.styles.style(muted),
          })
          text(frame, inside.x + 1, inside.y, String(item.value ?? ""), {
            fg: color(item.tone, "#ffffff"),
            bold: true,
          })
          if (item.delta) {
            const up = String(item.delta).startsWith("+")
            text(frame, inside.x + 1, inside.y + 1, String(item.delta), {
              fg: color(item.deltaTone ?? (up ? "ok" : "error"), "#808080"),
            })
          }
        })
        return
      }
      case "chart": {
        let chart = charts.get(key)
        if (!chart) {
          chart = createChart()
          charts.set(key, chart)
        }
        const series: Widget[] = widget.series ?? []
        const tint = (one: Widget, at: number) =>
          color(one.color, PALETTE[at % PALETTE.length] ?? "#5fafff")
        // The title and the legend share the first row.
        const label = String(widget.label ?? "")
        let lx = rect.x
        text(frame, lx, rect.y, label, { bold: true })
        lx += label.length + 2
        series.forEach((one, at) => {
          const tag = `● ${one.name ?? `series ${at + 1}`}`
          text(frame, lx, rect.y, tag, { fg: tint(one, at) })
          lx += tag.length + 2
        })
        chart.draw(
          frame,
          { ...rect, y: rect.y + 1, rows: rect.rows - 1 },
          {
            series: series.map((one, at) => ({
              values: one.values ?? [],
              style: { fg: tint(one, at) },
            })),
            min: widget.min,
            max: widget.max,
          },
        )
        return
      }
      case "table": {
        text(frame, rect.x, rect.y, String(widget.label ?? ""), { bold: true })
        const columns = ((widget.columns ?? []) as unknown[]).map((one) =>
          typeof one === "string" ? { label: one } : (one as { label: string }),
        )
        const rows = ((widget.rows ?? []) as unknown[][]).map((cells, at) => ({
          value: String(at),
          cells: cells.map(String),
        }))
        Table.Root(frame, { id: key, label: String(widget.label ?? key), columns, rows }, (root) =>
          Table.Content(root, { ...rect, y: rect.y + 1, rows: rect.rows - 1 }),
        )
        return
      }
      case "log": {
        text(frame, rect.x, rect.y, String(widget.label ?? "log"), { bold: true })
        const lines: string[] = (widget.lines ?? []).map(String)
        lines.slice(-(rect.rows - 1)).forEach((line, at) => {
          const tone = /error|fail/i.test(line)
            ? "#ff5f5f"
            : /warn/i.test(line)
              ? "#ffaf00"
              : "#bcbcbc"
          text(frame, rect.x, rect.y + 1 + at, line.slice(0, rect.columns), { fg: tone })
        })
        return
      }
      case "markdown":
        if (markdown) {
          drawLines(frame, rect, markdown.lines(String(widget.text ?? ""), rect.columns))
        }
        return
      case "form":
        drawForm(frame, widget, key, rect)
        return
      case "shader":
        drawShaderWidget(frame, widget, key, rect)
        return
      default:
        text(frame, rect.x, rect.y, `unknown widget: ${widget.type}`, { fg: "#ff5f5f" })
    }
  }

  function drawProgress(frame: Frame, widget: Widget, key: string, rect: Rect, accent: Hex) {
    const muted = frame.theme.muted
    // value 0..1, or null for work with no known end.
    const target = typeof widget.value === "number" ? Math.max(0, Math.min(1, widget.value)) : null
    const done = target !== null && target >= 1
    const mark = done
      ? "✓"
      : target === 0
        ? "·"
        : (SPIN[Math.floor(frame.time / 80) % SPIN.length] ?? "")
    const tone = color(widget.tone ?? (done ? "ok" : undefined), accent)
    text(frame, rect.x, rect.y, mark, { fg: tone })
    text(frame, rect.x + 2, rect.y, String(widget.label ?? "").slice(0, LABEL - 3), {})
    const detail = widget.detail ? String(widget.detail) : ""
    const right =
      target === null ? detail : `${Math.round(target * 100)}%${detail ? ` ${detail}` : ""}`
    const bar: Rect = {
      x: rect.x + LABEL,
      y: rect.y,
      columns: Math.max(4, rect.columns - LABEL - right.length - 1),
      rows: 1,
    }
    if (target === null) {
      // A block sliding to and fro.
      const t = (frame.time / 1200) % 2
      const at = Math.floor((t < 1 ? t : 2 - t) * (bar.columns - 4))
      drawMeter(frame, bar, 0, { track: muted })
      text(frame, bar.x + at, rect.y, "████", { fg: tone })
    } else {
      const last = eased.get(key) ?? 0
      const shown = last + (target - last) * Math.min(1, frame.delta / 180)
      eased.set(key, shown)
      drawMeter(frame, bar, shown, { style: { fg: tone }, track: muted })
    }
    text(frame, bar.x + bar.columns + 1, rect.y, right, muted)
  }

  function drawShaderWidget(frame: Frame, widget: Widget, key: string, rect: Rect) {
    const stage: Rect = { ...rect, y: rect.y + 1, rows: rect.rows - 1 }
    const preset = String(widget.preset ?? "plasma")
    let shade = presets[preset] ?? presets.plasma
    let label = presets[preset] ? preset : "plasma"
    if (typeof widget.expr === "string") {
      let entry = shaders.get(key)
      if (!entry || (!(entry instanceof Error) && entry.expr !== widget.expr)) {
        try {
          entry = { expr: widget.expr, shade: compile(widget.expr) }
        } catch (error) {
          entry = error instanceof Error ? error : new Error(String(error))
        }
        shaders.set(key, entry)
      }
      if (entry instanceof Error) {
        text(frame, rect.x, rect.y, `shader error: ${entry.message}`.slice(0, rect.columns), {
          fg: "#ff5f5f",
        })
        return
      }
      shade = entry.shade
      label = "custom"
    }
    if (!shade) {
      return
    }
    prepare(stage.columns, stage.rows * 2, (frame.time / 1000) * (widget.speed ?? 1))
    drawShader(frame, stage, shade)
    const caption = `${widget.label ?? label} · ${stage.columns}×${stage.rows * 2} px · ${frame.fps} fps`
    text(frame, rect.x, rect.y, caption.slice(0, rect.columns), frame.theme.muted)
  }

  function drawForm(frame: Frame, widget: Widget, key: string, rect: Rect) {
    const muted = frame.theme.muted
    const fields: Widget[] = widget.fields ?? []
    let form = forms.get(key)
    if (!form) {
      const values: Record<string, unknown> = {}
      for (const field of fields) {
        values[field.id] =
          field.value ??
          (field.type === "multi"
            ? []
            : field.type === "select"
              ? (optionsOf(field)[0]?.value ?? "")
              : "")
      }
      form = { values, sent: "" }
      forms.set(key, form)
    }
    const state = form
    const tight = rect.rows < formHeight(widget)
    const gap = tight ? 0 : 1
    text(frame, rect.x, rect.y, String(widget.label ?? "Form"), { bold: true, fg: "#ffaf00" })
    const hint = "tab: next field · enter: pick"
    text(frame, rect.x + rect.columns - hint.length, rect.y, hint, muted)
    let y = rect.y + 1 + gap
    const bottom = rect.y + rect.rows
    for (const field of fields) {
      if (y >= bottom) {
        break
      }
      const items = optionsOf(field)
      const label = String(field.label ?? field.id)
      const id = `${key}.${field.id}`
      const heading = (focused: boolean, suffix = "") =>
        text(frame, rect.x, y, `${focused ? "▸ " : ""}${label}${suffix}`, focused ? FOCUS : {})
      if (field.type === "text") {
        Input.Root(
          frame,
          {
            id,
            label,
            value: String(state.values[field.id] ?? ""),
            placeholder: field.placeholder,
            onValueChange: (value) => {
              state.values[field.id] = value
            },
          },
          (root) => {
            heading(root.focusWithin)
            const fx = tight ? rect.x + label.length + 3 : rect.x
            const fy = tight ? y : y + 1
            text(frame, fx, fy, "›", muted)
            Input.Field(root, {
              x: fx + 2,
              y: fy,
              columns: Math.min(48, rect.columns - (fx - rect.x) - 2),
              rows: 1,
            })
          },
        )
        y += (tight ? 1 : 2) + gap
      } else if (field.type === "select") {
        Listbox.Root(
          frame,
          {
            id,
            label,
            items,
            value: String(state.values[field.id] ?? ""),
            activation: "automatic",
            onValueChange: (value) => {
              state.values[field.id] = value
            },
          },
          (root) => {
            heading(root.focusWithin)
            Listbox.Content(root, {
              x: rect.x + 4,
              y: y + 1,
              columns: Math.min(40, rect.columns - 4),
              rows: items.length,
            })
            // Radio marks: the list highlights the pick in color, which a plain-text read loses.
            items.forEach((item, at) => {
              const on = item.value === state.values[field.id]
              text(frame, rect.x + 2, y + 1 + at, on ? "●" : "○", on ? { fg: "#5fafff" } : muted)
            })
          },
        )
        y += 1 + gap + items.length
      } else if (field.type === "multi") {
        CheckboxGroup.Root(
          frame,
          {
            id,
            label,
            items,
            value: (state.values[field.id] as string[] | undefined) ?? [],
            onValueChange: (value) => {
              state.values[field.id] = [...value]
            },
          },
          (root) => {
            heading(root.focusWithin, "  (space toggles)")
            CheckboxGroup.Content(root, {
              x: rect.x + 2,
              y: y + 1,
              columns: Math.min(40, rect.columns - 2),
              rows: items.length,
            })
          },
        )
        y += 1 + gap + items.length
      }
    }
    if (y >= bottom) {
      return
    }
    // A one-item list is the submit button: Enter (or a click) on it sends the form.
    Listbox.Root(
      frame,
      {
        id: `${key}.submit`,
        label: "Submit",
        items: [
          {
            value: "submit",
            label: state.sent ? "Submit again" : String(widget.submit ?? "Submit"),
          },
        ],
        value: "",
        onValueChange: () => {
          const at = now()
          const answer: Answer = { form: key, values: state.values, at: at.toISOString() }
          appendFileSync(paths.answers, `${JSON.stringify(answer)}\n`)
          state.sent = at.toLocaleTimeString()
        },
      },
      (root) => {
        Listbox.Content(root, { x: rect.x + 2, y, columns: 20, rows: 1 })
        if (root.focusWithin) {
          text(frame, rect.x, y, "▸", FOCUS)
        }
      },
    )
    if (state.sent) {
      text(frame, rect.x + 22, y, `✓ sent ${state.sent}`, { fg: "#5fd75f" })
    }
  }

  load()
  return {
    name,
    view,
    load,
    /** Shaders want smooth motion; everything else is fine at 15 frames a second. */
    fps: () => ((spec.widgets ?? []).some((widget) => widget.type === "shader") ? 30 : 15),
  }
}
