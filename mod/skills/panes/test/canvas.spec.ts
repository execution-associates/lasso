import { expect, test } from "bun:test"
import { mkdtempSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAgent } from "../vendor/tui/dist/agent/index.js"
import { createTestApp } from "../vendor/tui/dist/index.js"
import { createCanvas, type Spec } from "../src/canvas.ts"
import { demoSpec } from "../src/demo.ts"

function pane(spec?: Spec | string) {
  const dir = mkdtempSync(join(tmpdir(), "pane-test-"))
  if (spec !== undefined) {
    put(dir, spec)
  }
  return dir
}

function put(dir: string, spec: Spec | string) {
  const path = join(dir, "spec.json")
  writeFileSync(`${path}.tmp`, typeof spec === "string" ? spec : JSON.stringify(spec))
  renameSync(`${path}.tmp`, path)
}

function run(dir: string, columns = 80, rows = 30) {
  const canvas = createCanvas({ dir })
  const app = createTestApp({ columns, rows, mouse: true, view: canvas.view })
  // What main.ts does when spec.json changes: reread it, then draw.
  const reload = () => {
    const loaded = canvas.load()
    app.frame.redraw()
    return loaded
  }
  return { canvas, app, reload, screen: () => app.screen().join("\n") }
}

test("a canvas with no spec yet says where it waits", () => {
  const dir = pane()
  const { screen } = run(dir)
  expect(screen()).toContain("waiting for")
  expect(screen()).toContain(join(dir, "spec.json").slice(0, 20))
})

test("it draws each widget the spec names, top to bottom, under the title", () => {
  const dir = pane({
    title: "build",
    widgets: [
      { type: "heading", text: "deploying" },
      { type: "text", text: "two steps left", tone: "muted" },
      { type: "progress", label: "Typecheck", value: 1 },
      { type: "progress", label: "Tests", value: 0.5, detail: "612/1204" },
      { type: "progress", label: "Caches", value: null, detail: "waiting" },
      { type: "rule" },
      { type: "sparkline", label: "cpu", values: [10, 40, 20, 80], unit: "%" },
      { type: "stats", items: [{ label: "req/s", value: "1204", delta: "+8%" }] },
      { type: "table", label: "routes", columns: ["route", "p95"], rows: [["/cart", "98ms"]] },
      { type: "log", label: "output", height: 3, lines: ["one", "error: two", "three"] },
    ],
  })
  const { screen } = run(dir, 80, 40)
  const shown = screen()
  for (const part of [
    "build",
    "deploying",
    "two steps left",
    "✓ Typecheck",
    "100%",
    "50% 612/1204",
  ]) {
    expect(shown).toContain(part)
  }
  for (const part of [
    "waiting",
    "cpu",
    "80%",
    "req/s",
    "1204",
    "+8%",
    "/cart",
    "98ms",
    "error: two",
  ]) {
    expect(shown).toContain(part)
  }
  expect(shown.indexOf("deploying")).toBeLessThan(shown.indexOf("Typecheck"))
})

test("it redraws on load, and a broken spec keeps the last good one and says why", () => {
  const dir = pane({ widgets: [{ type: "heading", text: "first" }] })
  const { reload, screen } = run(dir)
  expect(screen()).toContain("first")
  put(dir, { widgets: [{ type: "heading", text: "second" }] })
  expect(reload()).toBe(true)
  expect(screen()).toContain("second")
  put(dir, '{"widgets": [')
  expect(reload()).toBe(false)
  expect(screen()).toContain("second")
  expect(screen()).toContain("spec error")
  put(dir, { widgets: [{ type: "sparkle" }] })
  reload()
  expect(screen()).toContain("unknown widget: sparkle")
  expect(screen()).not.toContain("spec error")
})

test("a shader draws a preset with its caption, and a broken expression says so", () => {
  const dir = pane({ widgets: [{ type: "shader", preset: "torus", height: 6 }] })
  const { canvas, reload, screen } = run(dir)
  expect(canvas.fps()).toBe(30)
  expect(screen()).toContain("torus ·")
  put(dir, { widgets: [{ type: "shader", expr: "rgb(x / w, y / h, 0.5)", height: 4 }] })
  reload()
  expect(screen()).toContain("custom ·")
  put(dir, { widgets: [{ type: "shader", expr: "rgb(", height: 4 }] })
  reload()
  expect(screen()).toContain("shader error")
})

test("a canvas without a shader draws at 15 frames a second", () => {
  const { canvas } = run(pane({ widgets: [{ type: "heading", text: "x" }] }))
  expect(canvas.fps()).toBe(15)
})

test("the demo spec draws whole at any moment of its cycle", () => {
  for (const t of [0, 7.5, 20, 31.9]) {
    const dir = pane(demoSpec(t))
    const shown = run(dir, 100, 60).screen()
    expect(shown).not.toContain("unknown widget")
    expect(shown).toContain("plasma")
  }
})

test("an agent reads a running canvas through tui's agent protocol", () => {
  const dir = pane({ widgets: [{ type: "heading", text: "deploy storefront" }] })
  const { app } = run(dir)
  const snapshot = createAgent(app).snapshot()
  expect(snapshot.screen.join("\n")).toContain("deploy storefront")
})
