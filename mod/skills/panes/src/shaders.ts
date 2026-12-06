// Shader presets for the canvas's `shader` widget: plasma, tunnel and torus are adapted from tui's
// examples/shader.ts (Apache-2.0). `prepare` sets the picture size and the torus's turn for the
// frame about to be drawn, since the shaders read them per pixel.
import { rgb } from "../vendor/tui/dist/index.js"

let width = 1
let height = 1
let sinA = 0
let cosA = 1
let sinB = 0
let cosB = 1

export function prepare(pixelsAcross: number, pixelsDown: number, time: number) {
  width = pixelsAcross
  height = Math.max(1, pixelsDown)
  sinA = Math.sin(time * 0.7)
  cosA = Math.cos(time * 0.7)
  sinB = Math.sin(time * 1.1)
  cosB = Math.cos(time * 1.1)
}

/** A custom shader from a widget's `expr`: a JS expression over x, y, t, w, h that returns rgb(...). */
export function compile(expr: string) {
  // From a spec the agent wrote; that agent can run code anyway, so this is no new power.
  const shade = new Function(
    "x",
    "y",
    "t",
    "w",
    "h",
    "rgb",
    "sin",
    "cos",
    "hypot",
    "PI",
    `return (${expr})`,
  )
  return (x: number, y: number, t: number) =>
    shade(x, y, t, width, height, rgb, Math.sin, Math.cos, Math.hypot, Math.PI) as number
}

function plasma(x: number, y: number, time: number) {
  const u = x / height
  const v = y / height
  const value =
    Math.sin(u * 6 + time) +
    Math.sin((v * 5 - time) * 1.3) +
    Math.sin((u + v) * 4 + time * 0.7) +
    Math.sin(Math.hypot(u - 0.9 - Math.sin(time * 0.5), v - 0.5) * 9 - time * 2)
  return rgb(
    0.5 + 0.5 * Math.sin(value * Math.PI),
    0.5 + 0.5 * Math.sin(value * Math.PI + 2.1),
    0.5 + 0.5 * Math.sin(value * Math.PI + 4.2),
  )
}

function tunnel(x: number, y: number, time: number) {
  const u = (x - width / 2) / height
  const v = (y - height / 2) / height
  const distance = Math.max(0.0001, Math.hypot(u, v))
  const depth = 0.3 / distance + time * 1.5
  const angle = Math.atan2(v, u) / Math.PI + time * 0.1
  // A checkerboard on the tunnel's wall, darker with depth.
  const check = (Math.floor(depth * 4) + Math.floor(angle * 8)) & 1
  const light = Math.min(1, distance * 2.2)
  const stripe = 0.5 + 0.5 * Math.sin(depth * 2)
  return check
    ? rgb(light * 0.2, light * (0.5 + stripe * 0.4), light)
    : rgb(light * 0.9, light * 0.25 * stripe, light * 0.6)
}

/** The distance from a point to the scene: a torus turning above a floor. */
function distanceTo(x: number, y: number, z: number) {
  // Turned about x, then about y.
  const y1 = y * cosA - z * sinA
  const z1 = y * sinA + z * cosA
  const x2 = x * cosB + z1 * sinB
  const z2 = -x * sinB + z1 * cosB
  const ring = Math.hypot(x2, z2) - 1
  const tube = Math.hypot(ring, y1) - 0.38
  return Math.min(tube, y + 1.3)
}

function torus(x: number, y: number, time: number) {
  const u = (x - width / 2) / height
  const v = (height / 2 - y) / height - 0.18
  // A ray from the camera through the pixel.
  const length = Math.hypot(u, v, 1.4)
  const dx = u / length
  const dy = v / length
  const dz = 1.4 / length
  let travelled = 0
  let hit = false
  let px = 0
  let py = 0
  let pz = 0
  for (let step = 0; step < 64 && travelled < 12; step++) {
    px = dx * travelled
    py = dy * travelled + 0.9
    pz = dz * travelled - 4.2
    const near = distanceTo(px, py, pz)
    if (near < 0.002) {
      hit = true
      break
    }
    travelled += near
  }
  // The sky: a gradient.
  if (!hit) {
    return rgb(0.05 + v * 0.1, 0.06 + v * 0.15, 0.12 + v * 0.3)
  }
  // The surface's normal, from the distance around the hit.
  const e = 0.002
  const nx = distanceTo(px + e, py, pz) - distanceTo(px - e, py, pz)
  const ny = distanceTo(px, py + e, pz) - distanceTo(px, py - e, pz)
  const nz = distanceTo(px, py, pz + e) - distanceTo(px, py, pz - e)
  const n = Math.max(0.000001, Math.hypot(nx, ny, nz))
  const lx = 0.6
  const ly = 0.7
  const lz = -0.4
  const diffuse = Math.max(0, (nx * lx + ny * ly + nz * lz) / n)
  const fog = Math.exp(-travelled * 0.12)
  if (py < -1.29) {
    // The floor: checks, lit and fading into the distance.
    const check = (Math.floor(px * 1.5) + Math.floor(pz * 1.5 + time)) & 1
    const shade = (check ? 0.55 : 0.2) * (0.4 + diffuse * 0.6) * fog
    return rgb(shade * 0.9, shade * 0.85, shade)
  }
  // The torus: its color turns with the angle around it, and a highlight.
  const hue = Math.atan2(pz, px) + time
  const specular = diffuse ** 24
  return rgb(
    ((0.5 + 0.5 * Math.sin(hue)) * diffuse + 0.08 + specular) * fog,
    ((0.5 + 0.5 * Math.sin(hue + 2.1)) * diffuse + 0.08 + specular) * fog,
    ((0.5 + 0.5 * Math.sin(hue + 4.2)) * diffuse + 0.12 + specular) * fog,
  )
}

export const presets: Record<string, (x: number, y: number, time: number) => number> = {
  plasma,
  tunnel,
  torus,
}
