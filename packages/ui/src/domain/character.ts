// Film grain and light in the theme's colours, drawn once per change. The
// 2D fallback uses ordered dithering when WebGL2 is unavailable.
import { renderGlow } from "./texture.ts"
import type { Texture } from "./themes.ts"

/** How strong each texture setting draws: Subtle is quiet, Full is throne's own. */
export const STRENGTH: Record<Texture, number> = { off: 0, subtle: 0.3, full: 0.8 }

/** How opaque a reading surface's plate is over the texture and the backdrop. */
export const PLATE = 0.95

/**
 * How opaque the surfaces (rail, bars, panels, the chat) are by default with
 * the backdrop across the whole window; Appearance's Surface opacity moves it.
 * Terminals and other work areas have none: their text sits on the dimmed picture.
 */
export const SURFACE = 0.4

const rgb = (hex: string): [number, number, number] | null => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** The 8x8 ordered-dither matrix, built by the usual recursion. */
const BAYER = (() => {
  let m = [[0]]
  for (let n = 1; n < 8; n *= 2) {
    const next: Array<Array<number>> = []
    for (let y = 0; y < n * 2; y++) {
      next.push([])
      for (let x = 0; x < n * 2; x++) {
        const q = [
          [0, 2],
          [3, 1],
        ][Math.floor(y / n)]![Math.floor(x / n)]!
        next[y]!.push(m[y % n]![x % n]! * 4 + q)
      }
    }
    m = next
  }
  return m.map((row) => row.map((v) => (v + 0.5) / 64))
})()

const toURL = (canvas: HTMLCanvasElement): Promise<string> =>
  new Promise((resolve) =>
    canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : ""), "image/png"),
  )

/** The two pools: one from beyond the top-right corner, one from the bottom-left, each a ramp between two accents. */
export const drawGlow = async (
  a: string,
  b: string,
  c: string,
  light: boolean,
  k: number,
): Promise<string> => {
  const A = rgb(a)
  const B = rgb(b)
  const C = rgb(c)
  if (!A || !B || !C || k === 0) return ""
  // Half resolution, bounded even on an external display. The grain tile stays sharp.
  const scale = Math.min(0.5, 1024 / Math.max(window.innerWidth, window.innerHeight))
  const w = Math.max(1, Math.ceil(window.innerWidth * scale))
  const h = Math.max(1, Math.ceil(window.innerHeight * scale))
  const glow = (light ? 0.22 : 0.3) * k
  const field = await renderGlow(w, h, [A, B, C], glow)
  if (field) return URL.createObjectURL(field)
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")
  if (!ctx) return ""
  const img = ctx.createImageData(w, h)
  const step = glow / 5
  const asp = w / h
  for (let y = 0; y < h; y++) {
    const v = y / h
    for (let x = 0; x < w; x++) {
      const u = x / w
      const d1 = Math.hypot((u - 0.95) * asp, v + 0.05)
      const d2 = Math.hypot((u - 0.02) * asp, v - 1.05)
      const g1 = Math.max(0, 1 - d1 / 1.05) ** 1.7
      const g2 = Math.max(0, 1 - d2 / 0.8) ** 1.9 * 0.75
      const th = BAYER[y & 7]![x & 7]!
      const q1 = Math.min(glow, Math.max(0, Math.floor((g1 * glow) / step + th) * step))
      const q2 = Math.min(glow, Math.max(0, Math.floor((g2 * glow) / step + th) * step))
      const alpha = Math.min(1, q1 + q2)
      if (alpha <= 0) continue
      const t1 = Math.min(1, d1)
      const t2 = Math.min(1, d2 * 1.4)
      const i = (y * w + x) * 4
      for (let ch = 0; ch < 3; ch++) {
        const c1 = B[ch]! + (A[ch]! - B[ch]!) * t1
        const c2 = C[ch]! + (B[ch]! - C[ch]!) * t2
        img.data[i + ch] = (c1 * q1 + c2 * q2) / alpha
      }
      img.data[i + 3] = alpha * 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return toURL(canvas)
}

/** A 256px tile of single-pixel specks: light and dark on a dark ground, dark only on paper. */
export const drawGrain = async (light: boolean, k: number): Promise<string> => {
  if (k === 0) return ""
  const size = 256
  const canvas = document.createElement("canvas")
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext("2d")
  if (!ctx) return ""
  const img = ctx.createImageData(size, size)
  const amount = (light ? 0.05 : 0.075) * Math.max(k, 0.4)
  for (let i = 0; i < size * size; i++) {
    const g = (Math.random() - 0.5) * amount
    const v = light ? 0 : g > 0 ? 255 : 0
    img.data[i * 4] = v
    img.data[i * 4 + 1] = v
    img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = Math.abs(g) * 255
  }
  ctx.putImageData(img, 0, 0)
  return toURL(canvas)
}
