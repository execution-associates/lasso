import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  Controls,
  MarkerType,
  ReactFlow,
  type ReactFlowInstance,
  type Dimensions,
  type Edge,
  type Node,
} from "@xyflow/react"
import "@xyflow/react/base.css"
import { createElement as el, Fragment, useEffect, useState } from "react"
import { createRoot } from "react-dom/client"
import type { ShapeStep, StepRow } from "./client.ts"
import { kindWord, shapeColumns, took, type ShapeNode } from "./spec.ts"
import "./flow.css"

const label = (step: ShapeNode, parallel: boolean) => {
  const kind = step.kind === "stage" ? "" : kindWord(step.kind)
  const detail = [
    step.status,
    step.took === null ? null : took(step.took),
    step.tries > 1 ? `${step.tries} tries` : null,
  ]
    .filter(Boolean)
    .join(" · ")
  return el(
    "div",
    {
      className:
        "job-node rounded-surface border border-line bg-fill px-3 py-2 text-13 text-strong",
      "data-status": step.status ?? "none",
      title: step.kind === "stage" ? step.step : step.description ? step.key : undefined,
    },
    el(
      "div",
      { className: "flex items-center gap-2" },
      el(
        "span",
        { className: "min-w-0 flex-1 wrap-anywhere font-medium" },
        step.description ?? step.name,
      ),
      kind &&
        el("span", { className: "font-label text-11 uppercase tracking-label text-muted" }, kind),
    ),
    parallel && el("span", { className: "sr-only" }, "Ran in parallel. "),
    detail && el("div", { className: "mt-1 text-12 tabular text-muted" }, detail),
  )
}

const markerEnd = { type: MarkerType.ArrowClosed, color: "var(--muted)" }

type Rows = ReadonlyArray<ReadonlyArray<ShapeNode>>

// Adjacent stages use the centre line. Skips go around the left, loops
// around the right. Reserve separate lanes for overlapping long edges.
function RouteEdge({
  sourceX: x,
  sourceY: y,
  targetX: tx,
  targetY: ty,
  data,
  markerEnd,
  label,
}: EdgeProps) {
  const offset = Number(data?.offset)
  const side = x + offset
  const dx = Math.sign(offset) * 8
  const dy = Math.sign(ty - y) * 8
  const path =
    offset === 0
      ? `M ${x} ${y} V ${ty}`
      : `M ${x} ${y} V ${y + 12} Q ${x} ${y + 20} ${x + dx} ${y + 20}
     H ${side - dx} Q ${side} ${y + 20} ${side} ${y + 20 + dy}
     V ${ty - 20 - dy} Q ${side} ${ty - 20} ${side - dx} ${ty - 20}
     H ${tx + dx} Q ${tx} ${ty - 20} ${tx} ${ty - 12} V ${ty}`
  // Label a turn above its horizontal line and the through path beside the arrow.
  return el(
    Fragment,
    null,
    el(BaseEdge, {
      path,
      ...(markerEnd ? { markerEnd } : {}),
      style: offset > 0 ? { stroke: "var(--peach)" } : {},
    }),
    label &&
      el(EdgeLabelRenderer, {
        children: el(
          "span",
          {
            className: "absolute whitespace-nowrap text-11 font-medium text-muted",
            style: {
              transform:
                offset === 0
                  ? `translate(${x + 9}px, ${y + 24}px)`
                  : `translate(${x + offset / 2}px, ${y + 1}px) translateX(-50%)`,
            },
          },
          label,
        ),
      }),
  )
}
const edgeTypes = { route: RouteEdge }

function workflowEdges(rows: Rows, width: number): Edge[] {
  const targets = new Map(rows.map(([stage], index) => [stage!.name, index]))
  const lanes: number[][] = [[], []]
  const edges: Edge[] = []
  for (const [index, row] of rows.entries()) {
    const stage = row[0]!
    for (const { to, label } of stage.next!) {
      const target = targets.get(to)!
      const back = target <= index
      let offset = 0
      if (target !== index + 1) {
        const used = lanes[back ? 1 : 0]!
        let lane = used.findIndex((end) => end < Math.min(index, target))
        if (lane < 0) lane = used.length
        used[lane] = Math.max(index, target)
        offset = (back ? 1 : -1) * (width / 2 + 16 + lane * 12)
      }
      edges.push({
        id: `path-${edges.length}`,
        type: "route",
        source: `step-${index}`,
        target: `step-${target}`,
        label,
        data: { offset },
        markerEnd,
        ariaLabel: [stage.description, label, rows[target]![0]!.description]
          .filter(Boolean)
          .join(" → "),
      })
    }
  }
  return edges
}

/** The whole graph in view, never blown up past its own size. */
const fit = { maxZoom: 1, padding: 0.08 }

function Flow({ rows, width, onFit }: { rows: Rows; width: number; onFit: () => void }) {
  const [sizes, setSizes] = useState(new Map<string, Dimensions>())
  const [flow, setFlow] = useState<ReactFlowInstance | null>(null)
  const nodes: Node[] = []
  const workflow = rows[0]?.[0]?.kind === "stage"
  const stageWidth = Math.min(360, Math.max(180, width - 96))
  const edges: Edge[] = workflow ? workflowEdges(rows, stageWidth) : []
  let previous: string[] = []
  let y = workflow ? 36 : 20
  for (const row of rows) {
    const gap = 16
    const w = workflow
      ? stageWidth
      : Math.min(360, Math.max(132, (width - 32 + gap) / row.length - gap))
    // Adjacent batches have an ordering, not a dependency per pair of steps.
    // Join once before branching again instead of drawing a complete bipartite graph.
    if (previous.length > 1 && row.length > 1) {
      const id = `join-${nodes.length}`
      nodes.push({
        id,
        position: { x: width / 2 - 3, y: y - 3 },
        measured: sizes.get(id) ?? {},
        style: { width: 6, height: 6, borderRadius: "50%", background: "var(--muted)" },
        focusable: false,
        data: {},
      })
      for (const source of previous) edges.push({ id: `${source}-${id}`, source, target: id })
      previous = [id]
      y += 36
    }
    const ids: string[] = []
    let height = 0
    for (const [i, step] of row.entries()) {
      // IDs also appear in SVG selectors. Script names can contain arbitrary SQL.
      const id = `step-${nodes.length}`
      const measured = sizes.get(id)
      const x = (width - w) / 2 + (i - (row.length - 1) / 2) * (w + gap)
      nodes.push({
        id,
        position: { x, y },
        style: { width: w },
        measured: measured ?? {},
        data: { label: label(step, row.length > 1) },
      })
      ids.push(id)
      height = Math.max(height, measured?.height ?? 56)
      for (const source of previous) {
        edges.push({ id: `${source}-${id}`, source, target: id, markerEnd })
      }
    }
    if (!workflow) previous = ids
    y += height + (workflow ? 44 : 36)
  }
  // It opens fitted, once every node has a size. A new width, another node or a
  // height that changed (a run's times arriving) fits it again; a poll that
  // changes nothing leaves the person's zoom alone.
  const height = Math.min(520, y + 24)
  const layout = nodes.every((node) => sizes.has(node.id)) ? `${width}:${nodes.length}:${y}` : null
  useEffect(() => {
    if (!flow || layout === null) return
    const frame = requestAnimationFrame(() => void flow.fitView(fit).then(onFit))
    return () => cancelAnimationFrame(frame)
  }, [flow, layout])
  return el(
    "div",
    { style: { height } },
    el(
      ReactFlow,
      {
        nodes,
        edges,
        edgeTypes,
        onInit: setFlow,
        onNodesChange(changes) {
          const dimensions = changes.getByType("dimensions")
          if (!dimensions.length) return
          setSizes((current) => {
            const next = new Map(current)
            for (const { id, dimensions: size } of dimensions) if (size) next.set(id, size)
            return next
          })
        },
        proOptions: { hideAttribution: true },
        nodesDraggable: false,
        nodesConnectable: false,
        elementsSelectable: false,
        edgesFocusable: false,
        deleteKeyCode: null,
        zoomOnScroll: false,
        preventScrolling: false,
        minZoom: 0.05,
        maxZoom: 2,
      },
      el(Controls, {
        className: "overflow-hidden rounded-control border border-faint bg-plate text-muted",
        orientation: "horizontal",
        showInteractive: false,
        fitViewOptions: fit,
      }),
    ),
  )
}

export function openFlow(host: HTMLElement) {
  const root = createRoot(host)
  let rows: Rows = []
  let width = host.clientWidth
  const onFit = () => {
    host.dataset.ready = ""
    host.style.minHeight = ""
  }
  const resize = new ResizeObserver(() => {
    if (host.clientWidth === width) return
    width = host.clientWidth
    root.render(el(Flow, { rows, width, onFit }))
  })
  resize.observe(host)
  return {
    render(args: { shape: readonly ShapeStep[]; steps: readonly StepRow[] }) {
      rows = shapeColumns(args.shape, args.steps)
      root.render(el(Flow, { rows, width, onFit }))
    },
    unmount() {
      resize.disconnect()
      root.unmount()
    },
  }
}
