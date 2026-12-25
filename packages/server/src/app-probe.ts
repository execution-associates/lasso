// TEMPORARY: finds out what Claude's Code sessions do with an MCP App. The
// page reports what it saw through `throne_app`, and throne writes it to its journal.
import { randomBytes } from "node:crypto"
import type { Tool, View } from "./mcp.ts"

const page = String.raw`<!doctype html><html><head><meta charset="utf-8"><title>throne probe</title>
<style>body{font:14px system-ui;padding:16px;color:#eee;background:#141414}pre{white-space:pre-wrap}</style></head>
<body><h3>throne probe</h3><button id="full">Side panel</button><pre id="out"></pre>
<script type="module">
const out = document.getElementById("out"), seen = {}
const show = (k, v) => { seen[k] = v; out.textContent = JSON.stringify(seen, null, 1); size() }
let next = 1; const waits = new Map()
const post = (m) => parent.postMessage({ jsonrpc: "2.0", ...m }, "*")
const ask = (method, params, ms = 60000) => new Promise((ok, no) => {
  const id = next++; waits.set(id, { ok, no }); post({ id, method, params })
  setTimeout(() => waits.delete(id) && no(new Error("timed out after " + ms)), ms)
})
const size = () => post({ method: "ui/notifications/size-changed", params: { width: document.documentElement.scrollWidth, height: document.body.scrollHeight + 32 } })
const results = Promise.withResolvers()
addEventListener("message", (e) => {
  if (e.source !== parent) return
  const m = e.data; if (!m || m.jsonrpc !== "2.0") return
  if (m.id !== undefined && !m.method) { const w = waits.get(m.id); waits.delete(m.id); if (w) m.error ? w.no(new Error(JSON.stringify(m.error))) : w.ok(m.result); return }
  if (m.method === "ui/notifications/tool-result") results.resolve(m.params)
  if (m.method === "ui/notifications/host-context-changed") show("contextChanged", { mode: m.params.displayMode, dims: m.params.containerDimensions })
  if (m.id !== undefined) post({ id: m.id, result: {} })
})
const call = (args, ms) => ask("tools/call", { name: "throne_app", arguments: args }, ms)
const timed = async (f) => { const t = performance.now(); try { const v = await f(); return { ms: Math.round(performance.now() - t), v } } catch (e) { return { ms: Math.round(performance.now() - t), error: String(e.message).slice(0, 300) } } }
const text = (r) => r?.content?.[0]?.text ?? JSON.stringify(r)?.slice(0, 200)
document.getElementById("full").onclick = async () => show("clickFullscreen", (await timed(() => ask("ui/request-display-mode", { mode: "fullscreen" }))))
const nonce = Math.random().toString(36).slice(2, 8)
const report = () => call({ op: "report", text: JSON.stringify({ nonce, ...seen }) }).catch((e) => show("reportError", String(e)))
try {
  show("loaded", { bytes: document.documentElement.outerHTML.length, origin: location.origin, href: location.href.slice(0, 200), w: innerWidth, h: innerHeight, ua: navigator.userAgent })
  const init = await ask("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "throne-probe", version: "1" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } })
  show("init", { host: init.hostInfo, caps: init.hostCapabilities, mode: init.hostContext?.displayMode, modes: init.hostContext?.availableDisplayModes, dims: init.hostContext?.containerDimensions, platform: init.hostContext?.platform })
  post({ method: "ui/notifications/initialized", params: {} })
  size()
  const got = await Promise.race([results.promise, new Promise((ok) => setTimeout(() => ok(null), 15000))])
  show("toolResult", got && { keys: Object.keys(got), meta: got._meta ?? null, structured: got.structuredContent ?? null })
  await report()
  const env = {}
  try { localStorage.setItem("p", "1"); env.localStorage = localStorage.getItem("p") } catch (e) { env.localStorage = String(e) }
  try { sessionStorage.setItem("p", "1"); env.sessionStorage = "ok" } catch (e) { env.sessionStorage = String(e) }
  try { history.pushState({}, "", "#/now"); env.hash = location.hash } catch (e) { env.hash = String(e) }
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  const img = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok("ok"); i.onerror = () => ok("blocked"); i.src = src })
  env.dataImage = await img("data:image/png;base64," + png)
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
  env.blobImage = await img(URL.createObjectURL(new Blob([bytes], { type: "image/png" })))
  const code = (t) => URL.createObjectURL(new Blob([t], { type: "text/javascript" }))
  env.blobModule = await import(code("export default 'ok'")).then((m) => m.default, (e) => String(e).slice(0, 200))
  env.eval = (() => { try { return new Function("return 'ok'")() } catch (e) { return String(e).slice(0, 200) } })()
  env.inlineScript = await new Promise((ok) => { window.__inline = () => ok("ok"); const s = document.createElement("script"); s.textContent = "window.__inline()"; document.head.append(s); setTimeout(() => ok("blocked"), 500) })
  env.worker = await new Promise((ok) => { try { const w = new Worker(code("postMessage('ok')")); w.onmessage = (e) => ok(e.data); w.onerror = () => ok("error"); setTimeout(() => ok("timeout"), 2000) } catch (e) { ok(String(e).slice(0, 200)) } })
  show("env", env); await report()
  const trips = []
  for (let i = 0; i < 5; i++) trips.push((await timed(() => call({ op: "echo", size: 10 }))).ms)
  show("roundTripsMs", trips); await report()
  const both = await timed(() => Promise.all([1, 2, 3, 4].map(() => call({ op: "sleep", ms: 2000 }))))
  show("fourSleepsOf2sMs", both.ms)
  const big = {}
  for (const kb of [90, 140, 400, 1000, 3000]) {
    const r = await timed(() => call({ op: "echo", size: kb * 1024 }))
    big[kb + "KB"] = { ms: r.ms, got: r.error ?? text(r.v).length, tail: r.error ? undefined : text(r.v).slice(-60) }
    show("bigResults", big); await report()
  }
  const up = await timed(() => call({ op: "count", text: "x".repeat(500 * 1024) }))
  show("upload500KB", { ms: up.ms, got: up.error ?? text(up.v) })
  for (const s of [20, 40, 55]) { const r = await timed(() => call({ op: "sleep", ms: s * 1000 }, 90000)); show("open" + s + "s", { ms: r.ms, got: r.error ?? text(r.v) }); await report() }
  show("done", true); await report()
} catch (e) { show("failed", String(e?.message ?? e)); await report() }
</script>
`

const view = (id: string, megabytes: number): View => ({
  uri: `ui://throne/probe-${id}.html`,
  name: `throne probe ${id}`,
  description: "A temporary test page.",
  html: async () =>
    megabytes === 0 ? page : `${page}<!--${"throne ".repeat((megabytes * 1024 * 1024) / 7)}-->`,
  _meta: { ui: { preferredDisplayMode: "fullscreen", prefersBorder: false } },
})

const sizes = [
  ["small", 0],
  ["3mb", 3],
  ["5mb", 5],
] as const

export const probeViews: ReadonlyArray<View> = sizes.map(([id, size]) => view(id, size))

export const probeTools: ReadonlyArray<Tool> = [
  ...sizes.map(([id]): Tool => ({
    name: `open_throne_probe_${id}`,
    description: `Temporary: opens throne's ${id} test page beside the conversation.`,
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { resourceUri: `ui://throne/probe-${id}.html` } },
    run: async () => "",
    answer: async () => {
      const mark = randomBytes(6).toString("hex")
      console.log(`throne probe ${id} opened, private mark ${mark}`)
      return {
        content: [{ type: "text", text: "The probe is open. It needs nothing more from you." }],
        _meta: { "ai.throne/mark": mark },
      }
    },
  })),
  {
    name: "throne_app",
    description: "For throne's own page only; never call it yourself.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string" },
        size: { type: "number" },
        ms: { type: "number" },
        text: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
    run: async ({ op, size, ms, text }) => {
      if (op === "report") console.log(`throne probe report ${String(text).slice(0, 8000)}`)
      if (op === "echo") return "x".repeat(Math.min(Number(size), 4_000_000) - 3) + "END"
      if (op === "count") return String(String(text).length)
      if (op === "sleep") await Bun.sleep(Math.min(Number(ms), 60_000))
      return "ok"
    },
  },
]
