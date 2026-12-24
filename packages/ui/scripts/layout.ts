// The layout check, against a running throne, in the sandbox's headless
// Chrome over CDP: on every view at each width, header controls are one
// family (28px, 40px on a phone, none taller than their header), controls in
// a row keep 8px apart, a row's ⋯ keeps 8px from its time or badge, no text
// sits within 12px of its panel's or card's edge, nothing scrolls sideways,
// and a terminal never runs past the viewport.
//
//   bun scripts/layout.ts [--base http://127.0.0.1:8290] [--sizes 1440x900,1000x800,400x860] /path …
// Exits 1 with the problems when there are any.
import { readdirSync } from "node:fs"
import { homedir } from "node:os"

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)
  if (at === -1) return fallback
  const [value] = args.splice(at, 2).slice(1)
  return value ?? fallback
}
const base = option("base", "http://127.0.0.1:8290")
const sizes = option("sizes", "1440x900,1000x800,400x860")
  .split(",")
  .map((one) => one.split("x").map(Number) as [number, number])
const wait = Number(option("wait", "2500"))
const paths =
  args.length > 0
    ? args
    : [
        "/now",
        "/agents",
        "/bots",
        "/settings/appearance",
        "/settings/agents/naming",
        "/settings/models/providers",
        "/settings/notifications/devices",
        "/settings/connections",
        "/settings/server/advanced",
      ]

/** Runs in the page: the problems on the view on screen. */
const check = String.raw`(() => {
  const $$ = (s, root = document) => [...root.querySelectorAll(s)]
  const shownEl = (el) => {
    if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false
    const s = getComputedStyle(el)
    if (s.display === "none" || s.visibility === "hidden") return false
    for (let a = el; a; a = a.parentElement) if (getComputedStyle(a).opacity === "0") return false
    return true
  }
  const problems = []
  const counted = { controls: 0, rows: 0, panels: 0, texts: 0 }
  const gapCheck = (where, els, min) => {
    const rects = els.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.left - b.left)
    for (let i = 1; i < rects.length; i++) {
      const a = rects[i - 1], b = rects[i]
      if (b.top >= a.bottom - 0.5 || a.top >= b.bottom - 0.5) continue
      const gap = b.left - a.right
      if (gap < min - 0.5) problems.push(where + ": " + Math.round(gap) + "px between controls")
    }
  }
  const textBoxes = (panel) => {
    const boxes = []
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue
      const el = node.parentElement
      if (!el || el.closest(".visually-hidden, .sr-only, .tip, [aria-hidden=true], .xterm")) continue
      if (!shownEl(el)) continue
      const range = document.createRange(); range.selectNodeContents(node)
      for (const r of range.getClientRects()) {
        let left = r.left, right = r.right, top = r.top, bottom = r.bottom
        for (let a = el; a && a !== panel; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (s.overflowX !== "visible" || s.overflowY !== "visible") {
            const c = a.getBoundingClientRect()
            left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom)
          }
        }
        if (right - left > 1 && bottom - top > 1) boxes.push({ left, right, text: node.textContent.trim().slice(0, 24) })
      }
    }
    return boxes
  }
  for (const bar of $$(".bar").filter(shownEl)) {
    const controls = $$(".bar-controls > *, .bar > .new-agent", bar).filter(shownEl)
    counted.controls += controls.length
    const size = innerWidth < 860 ? 40 : 28
    for (const c of controls) {
      const r = c.getBoundingClientRect()
      if (Math.abs(r.height - size) > 0.5) problems.push("header control " + (c.className.split(" ")[0] || c.tagName) + " is " + Math.round(r.height) + "px")
      if (r.height > bar.clientHeight) problems.push("a header control is taller than its header")
    }
    gapCheck("header", controls, 8)
  }
  for (const row of $$(".card-choices, .section-actions, .row-actions, .list-actions, .device-actions").filter(shownEl)) {
    counted.rows++
    gapCheck(row.className.split(" ")[0], $$(":scope > *", row).filter(shownEl), 8)
  }
  for (const more of $$(".row .more, .row-more").filter(shownEl)) {
    const row = more.closest(".row")
    const r = more.getBoundingClientRect()
    for (const end of $$(".row-end, .row-time, .row-count", row).filter(shownEl)) {
      const e = end.getBoundingClientRect()
      if (e.width > 0 && !(e.bottom <= r.top || e.top >= r.bottom) && r.left - e.right < 8 - 0.5 && e.left < r.right) problems.push("a row's ⋯ is within 8px of its time or badge")
    }
  }
  for (const panel of $$("[data-panel], .card").filter(shownEl)) {
    const p = panel.getBoundingClientRect()
    const cs = getComputedStyle(panel)
    const inL = p.left + parseFloat(cs.borderLeftWidth), inR = p.right - parseFloat(cs.borderRightWidth)
    counted.panels++
    const boxes = textBoxes(panel)
    counted.texts += boxes.length
    for (const box of boxes) {
      if (box.left < inL + 12 - 0.5 || box.right > inR - 12 + 0.5) {
        problems.push("'" + box.text + "' is " + Math.round(Math.min(box.left - inL, inR - box.right)) + "px from its panel's edge")
        break
      }
    }
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push("sideways scroll: " + document.documentElement.scrollWidth + "px")
  for (const term of $$(".xterm-host").filter(shownEl)) {
    const r = term.getBoundingClientRect()
    if (r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5) problems.push("a terminal runs past the viewport")
  }
  return JSON.stringify({ problems: [...new Set(problems)], counted })
})()`

const root = `${homedir()}/browsers/chrome-headless-shell`
const chrome = `${root}/${readdirSync(root).filter((one) => !one.startsWith("."))[0]}/chrome-headless-shell-linux64/chrome-headless-shell`
const port = 9335
const proc = Bun.spawn(
  [
    chrome,
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    `--remote-debugging-port=${port}`,
    "about:blank",
  ],
  { stderr: "ignore", stdout: "ignore" },
)
let targets: Array<{ type: string; webSocketDebuggerUrl: string }> = []
for (let i = 0; i < 50 && targets.length === 0; i++) {
  await Bun.sleep(100)
  targets = await fetch(`http://127.0.0.1:${port}/json`)
    .then((r) => r.json())
    .catch(() => [])
}
const ws = new WebSocket(targets.find((one) => one.type === "page")!.webSocketDebuggerUrl)
await new Promise((resolve) => (ws.onopen = resolve))
let id = 0
const waiting = new Map<number, (result: any) => void>()
const errors: Array<string> = []
ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)!(msg.result)
    waiting.delete(msg.id)
  } else if (msg.method === "Runtime.exceptionThrown") {
    errors.push(
      msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text,
    )
  }
}
const send = (method: string, params: object = {}) =>
  new Promise<any>((resolve) => {
    waiting.set(++id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
await send("Runtime.enable")

const all: Array<string> = []
const totals = { views: 0, controls: 0, rows: 0, panels: 0, texts: 0 }
for (const [width, height] of sizes) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  })
  for (const path of paths) {
    await send("Page.navigate", { url: `${base}${path}` })
    await Bun.sleep(wait)
    const result = await send("Runtime.evaluate", { expression: check, returnByValue: true })
    const read = JSON.parse(result.result.value as string) as {
      problems: Array<string>
      counted: { controls: number; rows: number; panels: number; texts: number }
    }
    totals.views += 1
    totals.controls += read.counted.controls
    totals.rows += read.counted.rows
    totals.panels += read.counted.panels
    totals.texts += read.counted.texts
    for (const problem of read.problems) all.push(`${path} at ${width}px: ${problem}`)
  }
}
proc.kill()
for (const error of new Set(errors)) all.push(`page error: ${error}`)
console.log(
  `layout check over ${totals.views} views: ${totals.controls} header controls, ${totals.rows} action rows, ${totals.texts} text boxes in ${totals.panels} panels and cards`,
)
if (all.length > 0) {
  console.log(`${all.length} problems:\n${all.join("\n")}`)
  process.exit(1)
}
console.log("layout: no problems")
process.exit(0)
