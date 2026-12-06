// `pane demo`: a spec that changes with time, so one command shows what a canvas draws. It is also
// a worked example of every widget but markdown.
import type { Spec, Widget } from "./canvas.ts"

const STEPS: [string, number][] = [
  ["Install deps", 4],
  ["Typecheck", 6],
  ["Unit tests", 10],
]
const LOG = [
  "resolving 412 packages",
  "linking node_modules",
  "tsc --noEmit",
  "warn: unused import in src/cart.ts",
  "1,204 tests passed",
  "esbuild: 38 files → dist/",
  "uploading 2.1 MB",
  "error: retrying region iad1 (timeout)",
  "iad1 ok",
]

/** A wave sampled backwards from time t, newest last: what a live series would hold. */
function series(t: number, count: number, wave: (at: number) => number) {
  return Array.from({ length: count }, (_, index) => {
    const at = t - (count - 1 - index) * 0.25
    return Math.round(wave(at) * 10) / 10
  })
}

/** The demo's spec at t seconds: a build that repeats every 26 seconds, metrics, and a form. */
export function demoSpec(t: number): Spec {
  const cycle = t % 26
  const widgets: Widget[] = [{ type: "heading", text: "deploy storefront@a41c9e2 → production" }]
  let start = 0
  for (const [label, seconds] of STEPS) {
    const value = Math.max(0, Math.min(1, (cycle - start) / seconds))
    widgets.push({
      type: "progress",
      label,
      value,
      detail: value >= 1 ? `${seconds}s` : value > 0 ? "" : "queued",
    })
    start += seconds
  }
  widgets.push({
    type: "progress",
    label: "Warm caches",
    value: cycle > start ? null : 0,
    detail: cycle > start ? "waiting on CDN" : "queued",
  })
  const p50 = series(t, 120, (at) => 40 + 10 * Math.sin(at / 3) + 3 * Math.sin(at * 7.1))
  const p95 = series(t, 120, (at) => 110 + 35 * Math.sin(at / 5) + 12 * Math.sin(at * 5.3))
  const rps = series(t, 120, (at) => 1200 + 400 * Math.sin(at / 7) + 60 * Math.sin(at * 3.7))
  const slow = (p95.at(-1) ?? 0) > 140
  widgets.push(
    {
      type: "stats",
      items: [
        { label: "req/s", value: String(Math.round(rps.at(-1) ?? 0)) },
        { label: "p95", value: `${p95.at(-1)}ms`, tone: slow ? "warn" : "ok" },
        { label: "errors", value: "0.12%", tone: "ok", delta: "-0.03%", deltaTone: "ok" },
      ],
    },
    {
      type: "chart",
      label: "latency ms",
      height: 5,
      min: 0,
      series: [
        { name: "p50", values: p50 },
        { name: "p95", values: p95, color: "#ff87d7" },
      ],
    },
    { type: "sparkline", label: "requests/s", values: rps, color: "ok" },
    {
      type: "table",
      label: "slowest routes",
      columns: [
        { label: "route", width: 18 },
        { label: "p95", align: "right", width: 8 },
        "status",
      ],
      rows: [
        ["/api/checkout", "212ms", "degraded"],
        ["/api/search", "164ms", "ok"],
      ],
    },
    {
      type: "log",
      label: "output",
      height: 3,
      lines: LOG.slice(0, Math.min(LOG.length, Math.floor(cycle / 3) + 1)),
    },
    {
      type: "form",
      id: "promote",
      label: "Promote this build?",
      submit: "Send",
      fields: [
        { id: "strategy", type: "select", label: "Strategy", options: ["Canary", "Blue/green"] },
        { id: "note", type: "text", label: "Note", placeholder: "optional" },
      ],
    },
    { type: "shader", preset: "plasma", height: 3, label: "plasma" },
  )
  return { title: "pane demo", widgets }
}
