// One surface of liquid glass: a canvas, the first child of its host (a
// dialog, a menu, a toast), that the shared WebGL2 engine draws the host's
// glass into. It is the library's GlassLayer (github.com/bilalgursen/liquid-glass,
// MIT) without React, for glass that holds still: clear glass that frosts,
// tints and bends the page behind it, as the library's card does. The engine
// and the page's picture (vendor/) are the library's own files, unchanged.
//
// The host keeps throne's look until the first frame is drawn; then it carries
// `data-glass-ready` and app.css drops its fill. Without WebGL2 nothing here
// runs and the look stays.
import { drawAround, drawDom } from "./vendor/dom-snapshot.ts"
import {
  DESIGN_HEIGHT,
  clamp,
  getGlassEngine,
  rgbCss,
  surfaceColorOf,
  type GlassView,
  type Rgb,
} from "./vendor/engine.ts"

/** What a surface's glass is made of: how much its tint covers, and how far it frosts (px). */
export interface GlassLook {
  /** The tint's cover over what is behind, 0 to 1. The tint's colour is the host's `--glass-tint`. */
  readonly tint: number
  /** The frost: a blur of what is behind, in px. */
  readonly blur: number
}

/** A panel holds text over a page of text, so it frosts deep; a chip is small and may stay clearer. */
export const looks = {
  panel: { tint: 0.66, blur: 14 },
  chip: { tint: 0.58, blur: 8 },
} as const satisfies Record<string, GlassLook>

export type GlassKind = keyof typeof looks

// The library's card: the rim pulls what is behind towards the centre by 6.5%
// of the viewport, fading as (1 − d / (0.7 × half))^12; the frost lies over the
// bent picture, half again as saturated. No colour split, no light of its own;
// the drop shadow stays the host's CSS. A dark tint has a white line at 45%
// just inside its rim and a faint black outline on its very edge.
const optics = {
  borderWidth: 0.95,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
} as const
const darkLine = { color: "#ffffff", alpha: 0.45 }
const darkOutline = { color: "#000000", alpha: 0.17 }

/** The room the canvas keeps around the glass, in px: beside it, and above and below. */
const padX = 8
const padY = 10

// The page changing behind the glass: one watch for every surface. A surface
// that is on screen is painted again (at most every 120 ms, see `paint`); a
// change inside a surface is that surface's own and nothing to it.
const watching = new Map<HTMLElement, () => void>()
let behind: MutationObserver | undefined
const watchPage = (host: HTMLElement, repaint: () => void) => {
  watching.set(host, repaint)
  behind ??= new MutationObserver((records) => {
    for (const [surface, again] of watching)
      if (records.some((one) => !surface.contains(one.target))) again()
  })
  if (watching.size === 1)
    behind.observe(document.body, { childList: true, subtree: true, characterData: true })
  return () => {
    watching.delete(host)
    if (watching.size === 0) behind?.disconnect()
  }
}

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

/**
 * Makes `canvas`'s parent liquid glass. Null where there is no WebGL2, or the
 * canvas has no parent or no 2D context; else what takes the glass off again.
 */
export const attachGlass = (canvas: HTMLCanvasElement, look: GlassLook): (() => void) | null => {
  const host = canvas.parentElement
  const ctx = canvas.getContext("2d")
  const engine = getGlassEngine()
  if (!host || !ctx || !engine) return null

  let w = 0
  let h = 0
  /** The host's corner radius in px; null is a pill. */
  let corner: number | null = null
  let corners: [number, number, number, number] | null = null
  let surface: Rgb = [1, 1, 1]
  let color: Rgb = [1, 1, 1]
  let dark = false
  let border: Rgb | null = null
  let borderAlpha = 1
  let outline: { color: Rgb; alpha: number } | null = null
  let ready = false
  // The picture of the page behind the glass, and where the glass was when it was taken.
  const page = {
    canvas: document.createElement("canvas"),
    ctx: null as CanvasRenderingContext2D | null,
    key: "",
    at: 0,
    stale: true,
    fill: "",
    size: "",
    lx: 0,
    ly: 0,
    sx: 0,
    sy: 0,
    pinned: [] as Element[],
    painted: [] as Element[],
    pins: [] as { left: number; top: number; right: number; bottom: number }[],
    rigid: false,
    read: "",
    scrolled: false,
    timer: 0,
  }
  const skip = (el: Element) => el === host || el.hasAttribute("data-glass-skip")
  const dirty = () => {
    view.dirty = true
    engine.wake()
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: false,
    button: false,
    pull: false,
    grow: 1,
    // Nothing here moves by itself: the glass is drawn when it or the page behind it changes.
    step: () => false,
    lens: (refresh: boolean) => {
      if (refresh) {
        w = host.offsetWidth
        h = host.offsetHeight
        const style = getComputedStyle(host)
        const pxOf = (rounding: string) =>
          rounding.endsWith("%")
            ? (Math.min(w, h) * parseFloat(rounding)) / 100
            : parseFloat(rounding) || 0
        const px = pxOf(style.borderTopLeftRadius)
        corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px
        const four: [number, number, number, number] = [
          px,
          pxOf(style.borderTopRightRadius),
          pxOf(style.borderBottomRightRadius),
          pxOf(style.borderBottomLeftRadius),
        ]
        corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null
        const s = engine.resolveColor(surfaceColorOf(host.parentElement))
        surface = [s[0], s[1], s[2]]
        // The tint is the theme's own (app.css sets --glass-tint); without one, white on a light page and black on a dark one.
        const custom = style.getPropertyValue("--glass-tint").trim()
        const t = custom ? engine.resolveColor(custom) : null
        color = t ? [t[0], t[1], t[2]] : luminance(surface) > 0.5 ? [1, 1, 1] : [0, 0, 0]
        dark = luminance(color) <= 0.5
        const tone = dark ? "dark" : "light"
        if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone
        const line = dark ? engine.resolveColor(darkLine.color) : null
        border = line ? [line[0], line[1], line[2]] : null
        borderAlpha = line ? clamp(darkLine.alpha * line[3]) : 1
        const edge = dark ? engine.resolveColor(darkOutline.color) : null
        outline = edge
          ? { color: [edge[0], edge[1], edge[2]], alpha: clamp(darkOutline.alpha * edge[3]) }
          : null
      }
      if (w < 2 || h < 2) return null
      const rect = host.getBoundingClientRect()
      const unit = h / DESIGN_HEIGHT
      const bevel = DESIGN_HEIGHT * 0.42
      const radius = corner === null ? 999 : corner
      return {
        // The canvas is placed against the padding box; the glass is measured on the border box.
        left: -padX - host.clientLeft,
        top: -padY - host.clientTop,
        width: w + 2 * padX,
        height: h + 2 * padY,
        unit,
        cx: padX + w / 2,
        cy: padY + h / 2,
        hx: w / 2,
        hy: h / 2,
        radius,
        ...(corners ? { corners } : {}),
        bodyX: 0,
        // Shading bands deeper than a square corner would meet in seams: the bevel stays within the corner.
        bevel: corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2),
        ...(corner === null ? {} : { band: bevel * 0.35 * optics.bendDepth }),
        // No light and no shadow of the glass's own (the engine divides the shadow by the light).
        shadow: 0,
        shadowSoftness: 34 * 0.6,
        shadowOffset: 22 * 0.5,
        strength: 1e-4,
        tune: {
          bendCurve: optics.bendCurve,
          bendDepth: optics.bendDepth,
          saturation: optics.saturation,
          frostEdge: optics.frostEdge,
        },
        color,
        ...(border ? { border } : {}),
        borderAlpha,
        borderWidth: optics.borderWidth,
        ...(outline ? { outline: { ...outline, width: optics.outlineWidth } } : {}),
        surface,
        edgeClear: 0.2,
        cursorLight: false,
        pointerLight: true,
        // What the rim mirrors: the page around the glass.
        reflection: {
          height: h,
          live: false,
          paint: (around: CanvasRenderingContext2D, reach: number) => {
            const r = host.getBoundingClientRect()
            const box = {
              left: r.left + (r.width - w) / 2 - padX,
              top: r.top + (r.height - h) / 2 - padY,
              width: w + 2 * padX,
              height: h + 2 * padY,
            }
            drawAround(around, document.body, box, reach, { skip, onStale: dirty })
          },
        },
        refraction: {
          // The page behind the glass, painted into `back`. False when it came out as the last time.
          paint: (back: CanvasRenderingContext2D) => {
            back.translate(padX, padY)
            const fill = rgbCss(surface)
            const recoloured = fill !== page.fill
            page.fill = fill
            back.fillStyle = fill
            back.fillRect(-padX, -padY, w + 2 * padX, h + 2 * padY)
            const r = host.getBoundingClientRect()
            const lx = r.left + (r.width - w) / 2
            const ly = r.top + (r.height - h) / 2
            const target = back.canvas
            const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`
            const now = performance.now()
            page.ctx ??= page.canvas.getContext("2d")
            const region = {
              left: lx - padX,
              top: ly - padY,
              right: lx + w + padX,
              bottom: ly + h + padY,
            }
            // How far the glass has gone over the page since the picture was taken.
            const dx = lx - page.lx + scrollX - page.sx
            const dy = ly - page.ly + scrollY - page.sy
            // Scrolling with the page, the glass keeps the same page behind it, unless something
            // in what it reads is pinned to the viewport or moves by itself.
            const touching = page.pinned.filter((el) => {
              const b = el.getBoundingClientRect()
              return (
                b.width > 0 &&
                b.height > 0 &&
                b.right > region.left &&
                b.left < region.right &&
                b.bottom > region.top &&
                b.top < region.bottom
              )
            })
            const still =
              scrollX === page.sx && scrollY === page.sy
                ? touching.every((el) => page.painted.includes(el))
                : page.rigid &&
                  !touching.length &&
                  !page.pins.some(
                    (b) =>
                      b.right > dx - padX &&
                      b.left < dx + w + padX &&
                      b.bottom > dy - padY &&
                      b.top < dy + h + padY,
                  )
            const rides =
              still &&
              page.size === `${target.width}:${target.height}` &&
              Math.abs(dx) < 0.05 &&
              Math.abs(dy) < 0.05
            const at = back.getTransform()
            const moved = key !== page.key
            const byScroll = page.scrolled
            page.scrolled = false
            // The page is painted again when the glass moves over it, and at most every 120 ms
            // otherwise; not while the page scrolls and the glass rides along.
            const aged = now - page.at > 120
            const carried = rides && byScroll
            const again = !!page.ctx && (page.stale || (moved && !rides) || (aged && !carried))
            clearTimeout(page.timer)
            page.timer = 0
            if (page.ctx && again) {
              page.stale = false
              page.key = key
              page.at = now
              page.size = `${target.width}:${target.height}`
              page.lx = lx
              page.ly = ly
              page.sx = scrollX
              page.sy = scrollY
              if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
                page.canvas.width = target.width
                page.canvas.height = target.height
              }
              const picture = page.ctx
              picture.setTransform(1, 0, 0, 1, 0, 0)
              picture.clearRect(0, 0, page.canvas.width, page.canvas.height)
              picture.setTransform(at.a, at.b, at.c, at.d, at.e, at.f)
              const found = { pinned: [] as Element[], touched: false, loose: false }
              drawDom(picture, document.body, {
                origin: { left: lx, top: ly },
                region,
                pinnedIn: region,
                skip,
                onStale: () => {
                  page.stale = true
                  dirty()
                },
                found,
              })
              page.pinned = found.pinned
              page.rigid = !found.loose
              page.painted = []
              page.pins = []
              for (const el of found.touched ? found.pinned : []) {
                const b = el.getBoundingClientRect()
                if (
                  !(
                    b.width > 0 &&
                    b.height > 0 &&
                    b.right > region.left &&
                    b.left < region.right &&
                    b.bottom > region.top &&
                    b.top < region.bottom
                  )
                )
                  continue
                page.painted.push(el)
                page.pins.push({
                  left: b.left - lx,
                  top: b.top - ly,
                  right: b.right - lx,
                  bottom: b.bottom - ly,
                })
              }
            }
            back.save()
            back.setTransform(1, 0, 0, 1, 0, 0)
            back.drawImage(page.canvas, 0, 0)
            back.restore()
            // Carried along by a scroll with a picture that has aged: one more once the scroll has ended.
            if (carried && aged && !again) {
              page.timer = window.setTimeout(() => {
                page.timer = 0
                page.stale = true
                view.repaint = true
                engine.wake()
              }, 120)
            }
            const read = `${target.width}:${target.height}`
            const shifted = read !== page.read
            page.read = read
            return again || recoloured || shifted
          },
          refract: 44 * optics.refraction,
          magnify: 0,
          dispersion: 0,
          blurCenter: 0.35,
          blurEdge: 2.2,
          frost: clamp(look.tint),
          blur: look.blur,
          blurMix: optics.frostMix,
          radial: 0.065 * optics.refraction,
        },
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
        scale: rect.width / Math.max(w, 1e-3),
      }
    },
    drawn: () => {
      if (ready) return
      ready = true
      host.dataset.glassReady = ""
    },
    lost: () => {
      ready = false
      delete host.dataset.glassReady
    },
  }

  host.dataset.glassHost = ""
  const seen = new IntersectionObserver(([entry]) => {
    view.visible = entry?.isIntersecting ?? false
    dirty()
  })
  seen.observe(host)
  const sized = new ResizeObserver(dirty)
  sized.observe(host)
  // What the host holds or how it is drawn has changed: its corners and colours are read again.
  const changed = new MutationObserver(dirty)
  changed.observe(host, { attributes: true, attributeFilter: ["class", "style", "data-state"] })
  // The page behind the glass has changed under it, while the glass is on screen.
  const unwatch = watchPage(host, () => {
    if (!view.visible) return
    view.repaint = true
    engine.wake()
  })
  // A scroll never changes the glass, only what lies behind it; a box scrolling elsewhere is nothing to it.
  const onScroll = (event: Event) => {
    const box = event.target instanceof Element ? event.target : null
    if (!box) page.scrolled = true
    else if (box.contains(host)) page.stale = true
    else {
      const a = box.getBoundingClientRect()
      const b = canvas.getBoundingClientRect()
      if (!(a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom)) return
    }
    view.repaint = true
    engine.wake()
  }
  addEventListener("scroll", onScroll, { passive: true, capture: true })
  engine.add(view)

  return () => {
    engine.remove(view)
    clearTimeout(page.timer)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    seen.disconnect()
    sized.disconnect()
    changed.disconnect()
    unwatch()
    removeEventListener("scroll", onScroll, { capture: true })
    delete host.dataset.glassHost
    delete host.dataset.glassReady
    delete host.dataset.glassTone
    canvas.style.cssText = ""
    canvas.width = canvas.height = 0
  }
}
