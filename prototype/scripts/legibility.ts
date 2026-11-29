// The legibility pass: for every piece of text on the main views, the
// contrast of its colour against the worst pixel it can land on, with the
// texture and the backdrop composited exactly as the page paints them.
//
// Each text element's background is built bottom up: the backdrop's pixels
// under it (or .app's colour), the scrim, every ancestor's background colour,
// and, at the ground that carries the texture (its ::before), each pixel of
// the drawn light pools under the element and the strongest grain speck,
// light and dark. The lowest ratio over all those pixels is the element's.
//
// Prints one JSON line per theme into the page for the shell to read.
import { readFileSync, writeFileSync } from "node:fs"

const root = new URL("..", import.meta.url).pathname
const content = readFileSync(`${root}dist/lasso-prototype.html`, "utf8")
const probe = String.raw`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const $ = (s) => document.querySelector(s)
const $$ = (s) => [...document.querySelectorAll(s)]
const parse = (c) => {
  const m = c.match(/rgba?\(([^)]+)\)/)
  if (m) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] }
  const s = c.match(/color\(srgb ([^)]+)\)/)
  if (s) { const p = s[1].split(/[ \/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1] }
  return [0, 0, 0, 0]
}
const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1] }
const lum = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const pixels = async (url) => {
  const img = new Image(); img.src = url
  try { await img.decode() } catch { return null }
  const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight
  const x = c.getContext("2d"); x.drawImage(img, 0, 0)
  try { return { w: c.width, h: c.height, d: x.getImageData(0, 0, c.width, c.height).data } } catch { return null }
}
const urlOf = (v) => (v.match(/url\("?([^")]+)"?\)/) || [])[1]
const resolved = (v) => { const p = document.createElement("span"); p.style.color = "var(" + v + ")"; $(".app").append(p); const c = parse(getComputedStyle(p).color); p.remove(); return c }
const same = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 4

async function measure(label) {
  const app = $(".app")
  // A texture redrawn a moment ago has let its old images go: read the new ones.
  let glow = null, grain = null
  for (let tries = 0; tries < 8; tries++) {
    const glowImg = urlOf(getComputedStyle(app).getPropertyValue("--fx-glow"))
    const grainImg = urlOf(getComputedStyle(app).getPropertyValue("--fx-grain"))
    glow = glowImg ? await pixels(glowImg) : null
    grain = grainImg ? await pixels(grainImg) : null
    if ((!glowImg || glow) && (!grainImg || grain)) break
    await wait(300)
  }
  // The strongest specks of the grain, light and dark.
  const specks = [null]
  if (grain) {
    let light = [255, 255, 255, 0], dark = [0, 0, 0, 0]
    for (let i = 0; i < grain.d.length; i += 4) {
      const a = grain.d[i + 3] / 255
      if (grain.d[i] > 127 && a > light[3]) light = [grain.d[i], grain.d[i + 1], grain.d[i + 2], a]
      if (grain.d[i] <= 127 && a > dark[3]) dark = [grain.d[i], grain.d[i + 1], grain.d[i + 2], a]
    }
    if (light[3] > 0) specks.push(light)
    if (dark[3] > 0) specks.push(dark)
  }
  // The backdrop: the picture's own pixels under the element (cover, centred, fixed), then the scrim.
  const bgImages = getComputedStyle(app).backgroundImage
  const wallUrl = [...bgImages.matchAll(/url\("?([^")]+)"?\)/g)].map((m) => m[1]).find((u) => !u.startsWith("blob:"))
  let wall = null, scrim = null
  if (wallUrl) {
    wall = await pixels(wallUrl)
    scrim = parse((bgImages.match(/linear-gradient\((rgba?\([^)]+\)|color\([^)]+\))/) || [])[1] || "rgba(0,0,0,0)")
  }
  const body = [resolved("--text"), resolved("--white"), resolved("--fg")]
  const muted = resolved("--muted")
  const result = { label, body: 99, muted: 99, worst: [] }
  const seen = new Set()
  for (const el of $$(".app *")) {
    if (el.closest(".theme-preview, .preview, .thumb, svg, .menu, dialog, .visually-hidden")) continue
    const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0)
    if (!text) continue
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue
    const cs = getComputedStyle(el)
    if (cs.visibility !== "visible" || Number(cs.opacity) === 0) continue
    const fg = parse(cs.color)
    const kind = body.some((c) => same(c, fg)) ? "body" : same(muted, fg) ? "muted" : null
    if (!kind) continue
    // The stack under the element, bottom up, and where in it the texture sits.
    const chain = []
    for (let a = el; a && a !== app; a = a.parentElement) chain.unshift(a)
    let hidden = false
    for (const a of chain) { const s = getComputedStyle(a); if (s.display === "none" || Number(s.opacity) === 0) hidden = true }
    if (hidden) continue
    const layers = []
    for (const a of chain) {
      const s = getComputedStyle(a)
      layers.push({ color: parse(s.backgroundColor), opaqueImage: s.backgroundImage !== "none" && !s.backgroundImage.includes("blob:") && a !== app })
      const before = getComputedStyle(a, "::before")
      if (before.content !== "none" && before.backgroundImage.includes("blob:")) layers.push({ texture: Number(before.opacity) })
    }
    // Only what is above the last fully opaque layer matters.
    let start = -1
    layers.forEach((l, i) => { if (l.color && l.color[3] >= 0.999) start = i })
    const bases = []
    if (start === -1) {
      const appBg = parse(getComputedStyle(app).backgroundColor)
      if (wall && scrim) {
        // Sample the picture under the element's rect, as background-size cover paints it.
        const scale = Math.max(innerWidth / wall.w, innerHeight / wall.h)
        const ox = (innerWidth - wall.w * scale) / 2, oy = (innerHeight - wall.h * scale) / 2
        let lo = null, hi = null
        for (let y = Math.max(0, r.top); y < Math.min(innerHeight, r.bottom); y += 3)
          for (let x = Math.max(0, r.left); x < Math.min(innerWidth, r.right); x += 3) {
            const px = Math.min(wall.w - 1, Math.max(0, Math.floor((x - ox) / scale))), py = Math.min(wall.h - 1, Math.max(0, Math.floor((y - oy) / scale)))
            const i = (py * wall.w + px) * 4
            const c = over(scrim, [wall.d[i], wall.d[i + 1], wall.d[i + 2], 1])
            const l = lum(c)
            if (!lo || l < lum(lo)) lo = c
            if (!hi || l > lum(hi)) hi = c
          }
        if (lo) bases.push(lo, hi)
      }
      if (bases.length === 0) bases.push(appBg)
    }
    const above = start === -1 ? layers : layers.slice(start)
    // The pool pixels under the element, at the glow image's half resolution.
    const pools = [null]
    if (glow && above.some((l) => l.texture !== undefined)) {
      const sx = glow.w / innerWidth, sy = glow.h / innerHeight
      for (let y = Math.floor(Math.max(0, r.top) * sy); y < Math.ceil(Math.min(innerHeight, r.bottom) * sy); y++)
        for (let x = Math.floor(Math.max(0, r.left) * sx); x < Math.ceil(Math.min(innerWidth, r.right) * sx); x++) {
          const i = (Math.min(glow.h - 1, y) * glow.w + Math.min(glow.w - 1, x)) * 4
          if (glow.d[i + 3] > 0) pools.push([glow.d[i], glow.d[i + 1], glow.d[i + 2], glow.d[i + 3] / 255])
        }
    }
    let low = 99
    for (const base of bases.length ? bases : [[0, 0, 0, 1]]) {
      for (const pool of pools) for (const speck of specks) {
        let c = start === -1 ? base : [0, 0, 0, 1]
        for (const l of above) {
          if (l.texture !== undefined) {
            if (pool) c = over([pool[0], pool[1], pool[2], pool[3] * l.texture], c)
            if (speck) c = over([speck[0], speck[1], speck[2], speck[3] * l.texture], c)
          } else c = over(l.color, c)
        }
        low = Math.min(low, ratio(over(fg, c), c))
      }
    }
    result[kind] = Math.min(result[kind], low)
    if (low < 4.5) {
      const name = el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "")
      const key = kind + name
      if (!seen.has(key)) { seen.add(key); result.worst.push(kind + " " + low.toFixed(2) + " " + name + " '" + el.textContent.trim().slice(0, 24) + "'") }
    }
  }
  result.body = Math.round(result.body * 100) / 100
  result.muted = Math.round(result.muted * 100) / 100
  
  return result
}

async function run() {
  const out = []
  await wait(900)
  const routes = ["#/now", "#/agent/lasso-7", "#/agent/lasso-7/terminal", "#/agent/lasso-5", "#/bot/jessica/threads", "#/agents", "#/settings/models"]
  for (const texture of ["Off", "Subtle", "Full"]) {
    location.hash = "#/settings/appearance"; await wait(300)
    // The settings act on the card that is open: open the theme on screen.
    const name = $(".app").getAttribute("data-theme") === "ocai" ? "Orange County AI" : "Execution Associates"
    $$(".theme-card").find((c) => c.textContent.includes(name)).click(); await wait(200)
    $$(".seg button").find((b) => b.textContent === texture).click(); await wait(600)
    const walls = $$(".backdrop").length
    for (let w = 0; w < walls; w++) {
      for (const dim of [null, 0]) {
        location.hash = "#/settings/appearance"; await wait(250)
        $$(".backdrop")[w].click(); await wait(250)
        const range = $("#dim")
        if (dim !== null && range && !range.disabled) { range.value = String(dim); range.dispatchEvent(new InputEvent("input", { bubbles: true })); await wait(150) }
        const wall = w === 0 ? "none" : $$(".backdrop")[w].getAttribute("aria-label")
        if (w === 0 && dim !== null) continue
        const dimNow = $("#dim")?.value
        const row = { theme: $(".app").getAttribute("data-theme"), texture, backdrop: wall, dim: w === 0 ? "-" : dimNow, body: 99, muted: 99, worst: [] }
        for (const route of routes) {
          location.hash = route; await wait(350)
          const m = await measure(route)
          row.body = Math.min(row.body, m.body); row.muted = Math.min(row.muted, m.muted)
          row.worst.push(...m.worst.map((one) => route + " " + one))
        }
        row.worst = row.worst.slice(0, Number(new URLSearchParams(location.search).get("n") || 14))
        out.push(row)
        if (dim === 0) {
          location.hash = "#/settings/appearance"; await wait(250)
          const r2 = $("#dim"); if (r2) { r2.value = "70"; r2.dispatchEvent(new InputEvent("input", { bubbles: true })); await wait(150) }
        }
      }
    }
  }
  document.body.insertAdjacentHTML("beforeend", "<pre id=legibility>" + out.map((o) => JSON.stringify(o)).join("\n").replace(/</g, "&lt;") + "</pre>")
}
run().catch((e) => document.body.insertAdjacentHTML("beforeend", "<pre id=legibility>THREW " + e + "</pre>"))
`
writeFileSync(
  `${root}build/legibility.html`,
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0}[hidden]{display:none!important}</style></head><body>${content}<script>${probe}</script></body></html>`,
)
