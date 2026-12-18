// Figures the terminal shows in an agent's answer, drawn in Chat too: the
// chart omp's auto-graph plans under a numeric Markdown table, and an SVG
// fenced block drawn inline as an image. The chart planner and renderer are
// vendored from omp (chart/vendor, MIT).
import { Component, Mount } from "@effect/ui"
import type { Html, Markdown } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { buildChart, planChart } from "./chart/vendor/chart-plan.ts"
import { renderChartSvg } from "./chart/vendor/chart-svg.ts"
import { analyzeTable } from "./chart/vendor/table-data.ts"
import { cx } from "./cx.ts"

/** The SVG's namespace. */
const SVG_NS = "http://www.w3.org/2000/svg"

/** Elements a figure may carry; anything else (scripts, foreignObject, animation, image fetches) is dropped. */
const svgElements = new Map<string, string>([
  ["svg", "svg"],
  ["g", "g"],
  ["defs", "defs"],
  ["symbol", "symbol"],
  ["use", "use"],
  ["title", "title"],
  ["desc", "desc"],
  ["path", "path"],
  ["circle", "circle"],
  ["ellipse", "ellipse"],
  ["line", "line"],
  ["polyline", "polyline"],
  ["polygon", "polygon"],
  ["rect", "rect"],
  ["text", "text"],
  ["tspan", "tspan"],
  ["textpath", "textPath"],
  ["clippath", "clipPath"],
  ["mask", "mask"],
  ["pattern", "pattern"],
  ["marker", "marker"],
  ["lineargradient", "linearGradient"],
  ["radialgradient", "radialGradient"],
  ["stop", "stop"],
])

/** Attributes a figure may carry, lowercased: geometry, presentation, paint servers and accessibility. */
const svgAttributes = new Set([
  "x",
  "y",
  "width",
  "height",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "d",
  "points",
  "pathlength",
  "viewbox",
  "preserveaspectratio",
  "transform",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-miterlimit",
  "opacity",
  "color",
  "color-interpolation",
  "color-rendering",
  "shape-rendering",
  "text-rendering",
  "image-rendering",
  "font-family",
  "font-size",
  "font-size-adjust",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-weight",
  "letter-spacing",
  "word-spacing",
  "text-anchor",
  "text-decoration",
  "direction",
  "dominant-baseline",
  "alignment-baseline",
  "baseline-shift",
  "dx",
  "dy",
  "rotate",
  "textlength",
  "lengthadjust",
  "startoffset",
  "method",
  "spacing",
  "side",
  "paint-order",
  "vector-effect",
  "pointer-events",
  "visibility",
  "display",
  "overflow",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "spreadmethod",
  "clippathunits",
  "clip-path",
  "clip-rule",
  "mask",
  "maskunits",
  "maskcontentunits",
  "patternunits",
  "patterncontentunits",
  "patterntransform",
  "marker-start",
  "marker-mid",
  "marker-end",
  "markerwidth",
  "markerheight",
  "refx",
  "refy",
  "orient",
  "markerunits",
  "role",
  "aria-label",
  "aria-hidden",
  "focusable",
  "id",
  "href",
  "xlink:href",
])

const XLINK_NS = "http://www.w3.org/1999/xlink"
const MAX_SVG_CHARS = 1024 * 1024
const MAX_SVG_NODES = 5000

/** Whether a value could reach outside the figure or run script: only local `url(#id)` and `#id` links pass. */
const unsafeSvgValue = (name: string, value: string): boolean => {
  const lower = value.toLowerCase()
  if (lower.includes("javascript:") || lower.includes("vbscript:") || lower.includes("data:"))
    return true
  if (name === "href" || name === "xlink:href") return !value.trim().startsWith("#")
  if (!lower.includes("url(")) return false
  return /url\s*\(/i.test(value.replace(/url\s*\(\s*['"]?#[^)]*\)/gi, ""))
}

/** The parsed root element of an SVG document, or undefined when it is not one. */
const parseSvgRoot = (source: string): Element | undefined => {
  if (typeof DOMParser === "undefined" || source.length > MAX_SVG_CHARS) return undefined
  const trimmed = source.trim()
  if (!/^<svg[\s>]/i.test(trimmed.replace(/^<\?xml[^>]*\?>\s*/i, ""))) return undefined
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(trimmed, "image/svg+xml")
  } catch {
    return undefined
  }
  if (doc.getElementsByTagName("parsererror").length > 0) return undefined
  const root = doc.documentElement
  if (!root || String(root.localName).toLowerCase() !== "svg") return undefined
  return root
}

/** Rebuilds `node` with only the safe figure elements and attributes. */
const safeSvgNode = (node: Element, depth: number, count: { n: number }): Element | undefined => {
  if (++count.n > MAX_SVG_NODES || depth > 64) return undefined
  const name = String(node.localName).toLowerCase()
  const canonical = svgElements.get(name)
  if (canonical === undefined) return undefined
  const copy = document.createElementNS(SVG_NS, canonical)
  for (const attribute of Array.from(node.attributes)) {
    const attrName = attribute.name
    const lower = attrName.toLowerCase()
    if (lower.startsWith("on") || lower === "class" || lower === "style") continue
    if (lower === "xmlns" || lower === "xmlns:xlink") continue
    if (!svgAttributes.has(lower) && !lower.startsWith("aria-") && !lower.startsWith("data-"))
      continue
    if (unsafeSvgValue(lower, attribute.value)) continue
    if (lower === "xlink:href") copy.setAttributeNS(XLINK_NS, "xlink:href", attribute.value)
    else copy.setAttribute(attrName, attribute.value)
  }
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) copy.appendChild(document.createTextNode(child.nodeValue ?? ""))
    else if (child.nodeType === 4) copy.appendChild(document.createTextNode(child.nodeValue ?? ""))
    else if (child.nodeType === 1) {
      const kept = safeSvgNode(child as Element, depth + 1, count)
      if (kept) copy.appendChild(kept)
    }
  }
  return copy
}

/** The SVG in `source` as a safe element, or undefined when it is not a valid SVG document. */
export const sanitizeSvg = (source: string): Element | undefined => {
  const root = parseSvgRoot(source)
  return root === undefined ? undefined : safeSvgNode(root, 0, { n: 0 })
}

/** SVG fence sources already checked, so a live reply's re-renders don't parse them again. */
const svgSources = new Map<string, boolean>()
const SVG_SOURCE_CACHE_LIMIT = 256

/**
 * Whether `source` is a complete SVG document with something safe left to
 * draw: a fence whose elements are all dropped stays a code block, so the
 * person never loses its text.
 */
export const isSvgSource = (source: string): boolean => {
  const cached = svgSources.get(source)
  if (cached !== undefined) {
    svgSources.delete(source)
    svgSources.set(source, cached)
    return cached
  }
  const svg = sanitizeSvg(source)
  const ok = svg !== undefined && svg.childNodes.length > 0
  if (svgSources.size >= SVG_SOURCE_CACHE_LIMIT) svgSources.delete(svgSources.keys().next().value!)
  svgSources.set(source, ok)
  return ok
}

/** Mounts a sanitized SVG into the host node. */
export const SvgFigureMount = Mount.make(
  "ProseSvgFigure",
  { args: { source: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ source }) =>
      Effect.sync(() => {
        const svg = sanitizeSvg(source)
        if (svg) {
          svg.setAttribute("class", "prose-figure-svg")
          node.replaceChildren(svg)
        } else node.replaceChildren()
      }),
    ).pipe(Effect.as(Component.noop)),
)

/** One inline SVG figure under a prose block (a chart or an SVG fence). */
export const Figure = <M>(h: Html.H<M>, source: string, className?: string) =>
  h.div.class(cx("prose-figure", className)).onMount(SvgFigureMount({ source }))

/** A table cell's inline Markdown as the text the chart planner reads (it strips the emphasis marks itself). */
const inlineMarkdown = (inline: ReadonlyArray<Markdown.Inline>): string =>
  inline
    .map((part): string => {
      switch (part._tag) {
        case "Text":
          return part.value
        case "InlineCode":
          return `\`${part.value}\``
        case "HardBreak":
          return " "
        case "Emphasis":
          return `*${inlineMarkdown(part.content)}*`
        case "Strong":
          return `**${inlineMarkdown(part.content)}**`
        case "Strikethrough":
          return `~~${inlineMarkdown(part.content)}~~`
        case "Link":
          return `[${inlineMarkdown(part.content)}](${part.url})`
        case "Image":
          return `![${part.alt}](${part.url})`
      }
    })
    .join("")

/** The chart SVG planned for a Markdown table, or undefined when the table has no chart worth drawing. */
export const chartSvgFor = (
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string | undefined => {
  try {
    const analysis = analyzeTable(header, rows)
    const plan = planChart(analysis)
    const spec = plan ? buildChart(analysis, plan) : undefined
    return spec ? renderChartSvg(spec) : undefined
  } catch {
    return undefined
  }
}

/** Tables already planned; a long chat keeps the recent ones without growing forever. */
const charts = new Map<string, string | undefined>()
const CHART_CACHE_LIMIT = 256

/** The chart SVG for a Markdown table AST, cached by its cell text. */
export const tableChartSvg = (table: Markdown.Table): string | undefined => {
  const header = table.headerRow.cells.map((cell) => inlineMarkdown(cell.content))
  const rows = table.bodyRows.map((row) => row.cells.map((cell) => inlineMarkdown(cell.content)))
  const key = JSON.stringify([header, rows])
  if (charts.has(key)) {
    const found = charts.get(key)
    charts.delete(key)
    charts.set(key, found)
    return found
  }
  const svg = chartSvgFor(header, rows)
  if (charts.size >= CHART_CACHE_LIMIT) charts.delete(charts.keys().next().value!)
  charts.set(key, svg)
  return svg
}
